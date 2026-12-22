import type { IncomingMessage, ServerResponse } from "http";
import { verifySupabaseUser } from "./_lib/auth";
import { aiFailure, generate, isAiConfigured } from "./_lib/ai";
import { beginAiTurn, sendAiTurnRefusal } from "./_lib/aiLimits";
import { PASSPORT_SCAN_PROMPT, passportFields } from "./_lib/passportPrompt";

const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];
/** About 7 MB of image once decoded. */
const MAX_IMAGE_BASE64 = 9_500_000;

interface VercelRequest extends IncomingMessage {
  method: string;
  body: any;
  headers: Record<string, string | string[] | undefined>;
}

interface VercelResponse extends ServerResponse {
  status(code: number): VercelResponse;
  json(data: any): VercelResponse;
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  // Signed-in users only (docs/plans/public-visa-advisor-trial.md, VA.0): this endpoint used to be
  // open to anyone on the internet, unlimited, at our Gemini cost.
  const auth = await verifySupabaseUser(req.headers);
  if (!auth) {
    return res.status(401).json({ error: "You must be signed in to scan a passport" });
  }

  const { imageBase64, mimeType } = req.body || {};

  if (!imageBase64 || !mimeType) {
    return res.status(400).json({ error: "Missing image data" });
  }

  if (typeof imageBase64 !== "string" || !IMAGE_TYPES.includes(mimeType)) {
    return res.status(400).json({ error: "Upload the passport as a JPG, PNG or WebP image." });
  }
  if (imageBase64.length > MAX_IMAGE_BASE64) {
    return res.status(413).json({ error: "That image is too large. Use one under 7 MB." });
  }

  if (!isAiConfigured("passport_scan")) {
    return res.status(500).json({ error: "API key not configured" });
  }

  const prompt = PASSPORT_SCAN_PROMPT;

  // Kill switch and limits (E2, api/_lib/aiLimits.ts). Unlike this endpoint's other failures
  // (200 + success:false), these keep their real status (503 / 429 + Retry-After) with `error` in
  // the body, which ocrService already shows as-is for a non-OK response.
  // `turn.finish()` writes the `ai_call` ledger event (U.3) and completes the `ai_turns` row, before
  // the response is sent: see api/_lib/logAiCall.ts for why. Token counts and ids only: never the
  // image or what was read from it. `ok` means the model gave a parseable answer (a photo with no
  // passport in it still is). The AI layer records the call on `turn.tracker`.
  const begun = await beginAiTurn(auth, "passport_scan", { feature: "passport_scan" });
  if (!begun.ok) return sendAiTurnRefusal(res, begun);
  const turn = begun.turn;

  try {
    const reply = await generate({
      feature: "passport_scan",
      messages: [{ role: "user", parts: [{ type: "text", text: prompt }] }],
      images: [{ mimeType, data: imageBase64 }],
      log: turn.tracker,
    });

    if (!reply.ok) {
      // This endpoint reports failures as 200 + success:false (ocrService reads `error`), so keep
      // that shape and only swap in the plain-words "busy" message when the AI was overloaded.
      const failure = aiFailure(reply.status);
      await turn.finish(false);
      return res.status(200).json({
        success: false,
        error: failure.body.code === "ai_busy" ? failure.body.error : "Failed to process image. Please try again.",
      });
    }

    const responseText = reply.text || "{}";

    // Parse JSON response
    let extractedData;
    try {
      extractedData = JSON.parse(responseText);
    } catch (parseErr) {
      const jsonMatch = responseText.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        try {
          extractedData = JSON.parse(jsonMatch[0]);
        } catch {
          await turn.finish(false);
          return res.status(200).json({
            success: false,
            error: "Could not extract passport information.",
          });
        }
      } else {
        await turn.finish(false);
        return res.status(200).json({
          success: false,
          error: "Could not parse response.",
        });
      }
    }

    const fields = passportFields(extractedData);
    await turn.finish(true);

    const hasData =
      fields.firstName || fields.lastName || fields.passportNumber;

    if (!hasData) {
      return res.status(200).json({
        success: false,
        error: "Could not detect passport data in image.",
      });
    }

    return res.status(200).json({
      success: true,
      fields,
    });
  } catch (error) {
    console.error("Passport scan error:", error);
    await turn.finish(false);
    return res.status(200).json({
      success: false,
      error: "An error occurred while processing the image.",
    });
  }
}
