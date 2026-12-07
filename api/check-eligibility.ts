import type { IncomingMessage, ServerResponse } from "http";
import { estimateCostUsd } from "./_lib/aiPricing";
import { verifySupabaseUser } from "./_lib/auth";
import { validateEligibilityInput } from "./_lib/eligibilityInput";
import { ELIGIBILITY_RESPONSE_SCHEMA, buildEligibilityPrompt } from "./_lib/eligibilityPrompt";
import { aiFailure, generate, isAiConfigured } from "./_lib/ai";
import { beginAiTurn, sendAiTurnRefusal } from "./_lib/aiLimits";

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
    return res.status(401).json({ error: "You must be signed in to check eligibility" });
  }

  const input = validateEligibilityInput(req.body);
  if (!input.ok) {
    return res.status(400).json({ error: input.error });
  }

  if (!isAiConfigured("eligibility")) {
    return res.status(500).json({ error: "API key not configured" });
  }

  // The answers go in as data inside a marked block (api/_lib/eligibilityPrompt.ts).
  const prompt = buildEligibilityPrompt(input.value);

  // Kill switch and limits (E2, api/_lib/aiLimits.ts): 503 when AI is switched off, 429 with a
  // plain message when this user's eligibility-check limit or the firm's budget is used up.
  // `turn.finish()` writes the `ai_call` ledger event (U.3) and completes the `ai_turns` row, before
  // the response is sent: see api/_lib/logAiCall.ts for why. The AI layer records the call and its
  // usage on `turn.tracker`; `ok` means "a usable report". No caseId in the request.
  const begun = await beginAiTurn(auth, "eligibility", { feature: "eligibility" });
  if (!begun.ok) return sendAiTurnRefusal(res, begun);
  const turn = begun.turn;

  try {
    const reply = await generate({
      feature: "eligibility",
      messages: [{ role: "user", parts: [{ type: "text", text: prompt }] }],
      jsonSchema: ELIGIBILITY_RESPONSE_SCHEMA,
      log: turn.tracker,
    });

    // A real error status (not a 200 with an empty report) so the Visa Advisor shows its
    // "try again" toast instead of rendering and saving an empty assessment.
    if (!reply.ok) {
      const failure = aiFailure(reply.status);
      await turn.finish(false);
      return res.status(failure.status).json(failure.body);
    }

    const responseText = reply.text;
    const tokens = reply.usage;
    const promptTokens = tokens?.inputTokens ?? 0;
    const candidatesTokens = tokens?.outputTokens ?? 0;
    // Priced against the model that actually answered (primary or fallback). The client's usage
    // shape still wants a number, so an unpriced model reads as 0 here; the ledger (U.3) stores null.
    const { costUsd } = estimateCostUsd(reply.model, tokens);
    const usage = tokens
      ? {
          promptTokens,
          candidatesTokens,
          totalTokens: tokens.totalTokens ?? promptTokens + candidatesTokens,
          estimatedCostUsd: costUsd ?? 0,
        }
      : null;

    const result: any = reply.json;
    // Malformed or empty: the same "try again" error as a failed call, never an empty report.
    if (!result || !Array.isArray(result.visaOptions) || result.visaOptions.length === 0) {
      console.error("check-eligibility: unusable AI response:", responseText.slice(0, 500));
      await turn.finish(false);
      return res.status(502).json({ error: "The AI returned an unusable answer. Please try again.", code: "ai_error" });
    }

    await turn.finish(true);
    return res.status(200).json({ result, usage });
  } catch (error) {
    console.error("Error:", error);
    await turn.finish(false);
    return res.status(500).json({ error: "Failed to check eligibility" });
  }
}
