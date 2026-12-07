import type { IncomingMessage, ServerResponse } from "http";
import { verifySupabaseUser } from "./_lib/auth";
import { callGemini, geminiFailure } from "./_lib/gemini";
import { trackAiCall } from "./_lib/logAiCall";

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

  const { imageBase64, mimeType } = req.body;

  if (!imageBase64 || !mimeType) {
    return res.status(400).json({ error: "Missing image data" });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: "API key not configured" });
  }

  const prompt = `Analyze this passport image and extract the following information. Return your response as a JSON object with these exact fields:

{
  "firstName": "first name or given names from the passport",
  "lastName": "surname or family name from the passport",
  "dateOfBirth": "date of birth in YYYY-MM-DD format",
  "nationality": "country name",
  "passportNumber": "passport number",
  "expiryDate": "expiration date in YYYY-MM-DD format",
  "gender": "Male/Female/Other"
}

Use empty string for fields you cannot read. Return ONLY the JSON object.`;

  // One `ai_call` ledger event per request (U.3), written before the response is sent: see
  // api/_lib/logAiCall.ts for why. Token counts and ids only: never the image or what was read
  // from it. `ok` means Gemini gave a parseable answer (a photo with no passport in it still is).
  const aiCall = trackAiCall(auth.userId, "passport_scan");

  try {
    const requestBody = {
      contents: [
        {
          role: "user",
          parts: [
            { text: prompt },
            {
              inlineData: {
                mimeType: mimeType,
                data: imageBase64,
              },
            },
          ],
        },
      ],
    };

    const response = await callGemini(apiKey, requestBody);
    aiCall.addCall(response);

    if (!response.ok) {
      // This endpoint reports failures as 200 + success:false (ocrService reads `error`), so keep
      // that shape and only swap in the plain-words "busy" message when Gemini was overloaded.
      const failure = geminiFailure(response.status);
      await aiCall.finish(false);
      return res.status(200).json({
        success: false,
        error: failure.body.code === "ai_busy" ? failure.body.error : "Failed to process image. Please try again.",
      });
    }

    const data = await response.json();
    aiCall.setUsage(data.usageMetadata);
    const responseText =
      data.candidates?.[0]?.content?.parts?.[0]?.text || "{}";

    console.log("Gemini response:", responseText);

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
          await aiCall.finish(false);
          return res.status(200).json({
            success: false,
            error: "Could not extract passport information.",
          });
        }
      } else {
        await aiCall.finish(false);
        return res.status(200).json({
          success: false,
          error: "Could not parse response.",
        });
      }
    }

    const fields = {
      firstName: String(extractedData.firstName || "").trim(),
      lastName: String(extractedData.lastName || "").trim(),
      dateOfBirth: String(extractedData.dateOfBirth || "").trim(),
      nationality: String(extractedData.nationality || "").trim(),
      passportNumber: String(extractedData.passportNumber || "").trim(),
      expiryDate: String(extractedData.expiryDate || "").trim(),
      gender: String(extractedData.gender || "").trim(),
    };
    await aiCall.finish(true);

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
    await aiCall.finish(false);
    return res.status(200).json({
      success: false,
      error: "An error occurred while processing the image.",
    });
  }
}
