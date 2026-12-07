import type { IncomingMessage, ServerResponse } from "http";
import { verifySupabaseUser } from "./_lib/auth";
import { aiFailure, generate, isAiConfigured } from "./_lib/ai";
import { beginAiTurn, sendAiTurnRefusal, type AiTurn } from "./_lib/aiLimits";
import {
  TASK_ADDITIONS_SCHEMA, TASK_ADDITIONS_SYSTEM, TASK_PLAN_SCHEMA, TASK_PLAN_SYSTEM,
  buildTaskAdditionsPrompt, buildTaskPlanPrompt, type TaskAdditionsParams, type TaskPlanParams,
} from "./_lib/taskPrompts";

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
    return res.status(401).json({ error: "You must be signed in to generate tasks" });
  }

  const {
    caseDescription, workflowDescription, startDate, visaSubclass, workflowTitle, steps, excludeItems,
    // Step 1 · 1E "AI suggestions instead of whole plans" (see docs/plans/step-1-foundations.md's
    // "Generation flow"): mode: 'additions' asks for extra tasks the template's own scheduled
    // steps don't cover, instead of a whole plan. Legacy (no mode) behaviour is unchanged below.
    mode, scheduledSteps,
  } = req.body;

  if (!caseDescription || !startDate) {
    return res.status(400).json({ error: "Missing required fields" });
  }

  const feature = mode === "additions" ? "task_additions" : "task_plan";
  if (!isAiConfigured(feature)) {
    return res.status(500).json({ error: "API key not configured" });
  }

  // Kill switch and limits (E2, api/_lib/aiLimits.ts): both modes count against the `task_plan`
  // limit ("Suggest extra tasks" is task planning too), while the ledger keeps them apart by feature.
  // 503 when AI is switched off, 429 + Retry-After when a limit is used up.
  // `turn.finish()` writes the `ai_call` ledger event (U.3) and completes the `ai_turns` row, before
  // the response is sent: see api/_lib/logAiCall.ts for why. Neither mode's request carries a
  // caseId, so none is logged.
  const begun = await beginAiTurn(auth, "task_plan", { feature });
  if (!begun.ok) return sendAiTurnRefusal(res, begun);

  if (mode === "additions") {
    return handleAdditions(res, begun.turn, { caseDescription, startDate, visaSubclass, workflowTitle, scheduledSteps, excludeItems });
  }
  return handleLegacyPlan(res, begun.turn, { caseDescription, workflowDescription, startDate, visaSubclass, workflowTitle, steps, excludeItems });
}

// ---------------------------------------------------------------------------
// Legacy mode — a whole plan, one task per generated item (unchanged).
// ---------------------------------------------------------------------------

async function handleLegacyPlan(res: VercelResponse, turn: AiTurn, params: TaskPlanParams) {
  const prompt = buildTaskPlanPrompt(params);

  try {
    const reply = await generate({
      feature: "task_plan",
      system: TASK_PLAN_SYSTEM,
      messages: [{ role: "user", parts: [{ type: "text", text: prompt }] }],
      jsonSchema: TASK_PLAN_SCHEMA,
      log: turn.tracker,
    });

    if (!reply.ok) {
      const failure = aiFailure(reply.status);
      await turn.finish(false);
      return res.status(failure.status).json(failure.body);
    }

    const responseText = reply.text || "[]";

    let generatedData;
    try {
      generatedData = JSON.parse(responseText);
    } catch {
      const jsonMatch = responseText.match(/\[[\s\S]*\]/);
      generatedData = jsonMatch ? JSON.parse(jsonMatch[0]) : [];
    }

    await turn.finish(true);
    return res.status(200).json(generatedData);
  } catch (error) {
    console.error("AI error:", error);
    await turn.finish(false);
    return res.status(500).json({ error: "Failed to generate tasks" });
  }
}

// ---------------------------------------------------------------------------
// mode: 'additions' — extra tasks only, tailored to the case, that the
// template's own deterministically-scheduled steps don't already cover.
// ---------------------------------------------------------------------------

async function handleAdditions(res: VercelResponse, turn: AiTurn, params: TaskAdditionsParams) {
  const prompt = buildTaskAdditionsPrompt(params);

  try {
    const reply = await generate({
      feature: "task_additions",
      system: TASK_ADDITIONS_SYSTEM,
      messages: [{ role: "user", parts: [{ type: "text", text: prompt }] }],
      jsonSchema: TASK_ADDITIONS_SCHEMA,
      log: turn.tracker,
    });

    if (!reply.ok) {
      const failure = aiFailure(reply.status);
      await turn.finish(false);
      return res.status(failure.status).json(failure.body);
    }

    const responseText = reply.text || '{"additions":[]}';

    let parsed: { additions?: unknown[] };
    try {
      parsed = JSON.parse(responseText);
    } catch {
      const jsonMatch = responseText.match(/\{[\s\S]*\}/);
      parsed = jsonMatch ? JSON.parse(jsonMatch[0]) : { additions: [] };
    }

    await turn.finish(true);
    return res.status(200).json({ additions: Array.isArray(parsed.additions) ? parsed.additions : [] });
  } catch (error) {
    console.error("AI error:", error);
    await turn.finish(false);
    return res.status(500).json({ error: "Failed to generate task suggestions" });
  }
}
