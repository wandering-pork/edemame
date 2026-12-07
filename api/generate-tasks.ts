import type { IncomingMessage, ServerResponse } from "http";
import { verifySupabaseUser } from "./_lib/auth";
import { callGemini, geminiFailure } from "./_lib/gemini";
import { trackAiCall, type AiCallTracker } from "./_lib/logAiCall";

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

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: "API key not configured" });
  }

  // One `ai_call` ledger event per request (U.3), written before the response is sent: see
  // api/_lib/logAiCall.ts for why. Neither mode's request carries a caseId, so none is logged.
  if (mode === "additions") {
    return handleAdditions(res, apiKey, trackAiCall(auth.userId, "task_additions"), { caseDescription, startDate, visaSubclass, workflowTitle, scheduledSteps, excludeItems });
  }
  return handleLegacyPlan(res, apiKey, trackAiCall(auth.userId, "task_plan"), { caseDescription, workflowDescription, startDate, visaSubclass, workflowTitle, steps, excludeItems });
}

// ---------------------------------------------------------------------------
// Legacy mode — a whole plan, one task per generated item (unchanged).
// ---------------------------------------------------------------------------

async function handleLegacyPlan(res: VercelResponse, apiKey: string, aiCall: AiCallTracker, params: {
  caseDescription: string; workflowDescription?: string; startDate: string; visaSubclass?: string;
  workflowTitle?: string; steps?: Array<{ title: string; description: string }>; excludeItems?: string[];
}) {
  const { caseDescription, workflowDescription, startDate, visaSubclass, workflowTitle, steps, excludeItems } = params;

  // Build the structured steps section if steps array is provided
  const stepsSection = Array.isArray(steps) && steps.length > 0
    ? steps.map((s, i) => `${i + 1}. ${s.title}${s.description ? `: ${s.description}` : ''}`).join('\n')
    : workflowDescription || 'Follow standard immigration workflow procedures';

  const visaLabel = visaSubclass
    ? `Australian Subclass ${visaSubclass}${workflowTitle ? ` — ${workflowTitle}` : ''}`
    : workflowTitle || 'Immigration';

  const excludeSection = Array.isArray(excludeItems) && excludeItems.length > 0
    ? `\nThese gaps are already tracked as tasks — don't create duplicate tasks for them:\n${excludeItems.map((g: string) => `- ${g}`).join('\n')}\n`
    : '';

  const prompt = `You are a senior Australian immigration case manager at a registered migration agency.

VISA APPLICATION TYPE: ${visaLabel}

CLIENT PROFILE & CASE NOTES:
${caseDescription}

WORKFLOW STEPS TO FOLLOW:
${stepsSection}
${excludeSection}
Application Start Date: ${startDate}

TASK:
Generate a precise, chronological task list for this ${visaLabel} application.

Each task must:
- Be a specific, actionable step (not vague)
- Map clearly to one or more of the workflow steps above
- Reference relevant Australian immigration systems where applicable:
  • ImmiAccount (visa lodgement portal)
  • SkillSelect / EOI (for points-tested visas)
  • VEVO (Visa Entitlement Verification Online)
  • TRA / ACS / Engineers Australia / AHPRA (skills assessment bodies, where relevant)
  • Department of Home Affairs correspondence
  • State nomination portals (for 190/491 state-sponsored visas)
- Include realistic daysOffset based on Australian processing timeframes:
  • Skills assessments: 28–84 days
  • State nomination: 14–60 days
  • Police clearances (AFP + overseas): 30–45 days
  • Medical examinations: 1–3 days (schedule 30–60 days before lodgement)
  • Document translation (NAATI): 7–14 days
  • Employer sponsorship approval (TSS/482): 14–28 days
  • Visa grant after lodgement: 60–360 days depending on subclass

Generate 10–15 specific tasks that realistically schedule this case from start date.
Tailor the tasks to the client's specific background and circumstances noted above.`;

  try {
    const response = await callGemini(apiKey, {
      systemInstruction: {
        parts: [{ text: "You are a precise Australian immigration case manager. Generate task lists that are specific, actionable, and correctly timed for Australian visa processing. Output only valid JSON." }],
      },
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: {
          type: "array",
          items: {
            type: "object",
            properties: {
              title: { type: "string", description: "The title of the task" },
              description: { type: "string", description: "A brief description of what needs to be done" },
              daysOffset: { type: "integer", description: "Number of days from the start date this task should be scheduled" },
            },
            required: ["title", "description", "daysOffset"],
          },
        },
      },
    });
    aiCall.addCall(response);

    if (!response.ok) {
      const failure = geminiFailure(response.status);
      await aiCall.finish(false);
      return res.status(failure.status).json(failure.body);
    }

    const data = await response.json();
    aiCall.setUsage(data.usageMetadata);
    const responseText = data.candidates?.[0]?.content?.parts?.[0]?.text || "[]";

    let generatedData;
    try {
      generatedData = JSON.parse(responseText);
    } catch {
      const jsonMatch = responseText.match(/\[[\s\S]*\]/);
      generatedData = jsonMatch ? JSON.parse(jsonMatch[0]) : [];
    }

    await aiCall.finish(true);
    return res.status(200).json(generatedData);
  } catch (error) {
    console.error("Gemini API Error:", error);
    await aiCall.finish(false);
    return res.status(500).json({ error: "Failed to generate tasks" });
  }
}

// ---------------------------------------------------------------------------
// mode: 'additions' — extra tasks only, tailored to the case, that the
// template's own deterministically-scheduled steps don't already cover.
// ---------------------------------------------------------------------------

async function handleAdditions(res: VercelResponse, apiKey: string, aiCall: AiCallTracker, params: {
  caseDescription: string; startDate: string; visaSubclass?: string; workflowTitle?: string;
  scheduledSteps?: Array<{ title: string; date: string; stepKey?: string }>; excludeItems?: string[];
}) {
  const { caseDescription, startDate, visaSubclass, workflowTitle, scheduledSteps, excludeItems } = params;

  const visaLabel = visaSubclass
    ? `Australian Subclass ${visaSubclass}${workflowTitle ? ` — ${workflowTitle}` : ''}`
    : workflowTitle || 'Immigration';

  const scheduledSection = Array.isArray(scheduledSteps) && scheduledSteps.length > 0
    ? scheduledSteps.map((s, i) => `${i + 1}. ${s.title} — due ${s.date}${s.stepKey ? ` (key: ${s.stepKey})` : ''}`).join('\n')
    : '(no steps scheduled yet)';

  const excludeSection = Array.isArray(excludeItems) && excludeItems.length > 0
    ? `\nAlso already tracked as separate tasks — don't duplicate:\n${excludeItems.map((g: string) => `- ${g}`).join('\n')}\n`
    : '';

  const prompt = `You are a senior Australian immigration case manager at a registered migration agency.

VISA APPLICATION TYPE: ${visaLabel}

CLIENT PROFILE & CASE NOTES:
${caseDescription}

The case's task plan already has these steps scheduled from its work plan — do NOT propose a task that duplicates or restates any of them:
${scheduledSection}
${excludeSection}
Case Start Date: ${startDate}

TASK:
Suggest a small number (0–5) of ADDITIONAL tasks this specific case needs that the scheduled steps above don't already cover — things tailored to this client's particular circumstances (e.g. an unusual document, a follow-up on a specific fact mentioned in the case notes, a risk worth flagging). Do not restate or re-time the scheduled steps themselves. If nothing case-specific needs adding, return an empty list — do not pad with generic tasks.

For each suggestion, give:
- title: a short, specific, actionable task title
- description: what needs to be done and why
- reason: one sentence on why this case in particular needs it (not on the work plan)
- anchorStepKey: the "key" of the scheduled step above this should be timed relative to, if any (omit if it should be timed from the case start date instead)
- offsetDays: days after the anchor step's due date (or after the case start date, if no anchorStepKey) this task should be due`;

  try {
    const response = await callGemini(apiKey, {
      systemInstruction: {
        parts: [{ text: "You are a precise Australian immigration case manager. You only suggest additional, non-duplicate tasks tailored to this specific case. Output only valid JSON." }],
      },
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: {
          type: "object",
          properties: {
            additions: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  title: { type: "string" },
                  description: { type: "string" },
                  reason: { type: "string" },
                  anchorStepKey: { type: "string" },
                  offsetDays: { type: "integer" },
                },
                required: ["title", "description", "reason", "offsetDays"],
              },
            },
          },
          required: ["additions"],
        },
      },
    });
    aiCall.addCall(response);

    if (!response.ok) {
      const failure = geminiFailure(response.status);
      await aiCall.finish(false);
      return res.status(failure.status).json(failure.body);
    }

    const data = await response.json();
    aiCall.setUsage(data.usageMetadata);
    const responseText = data.candidates?.[0]?.content?.parts?.[0]?.text || '{"additions":[]}';

    let parsed: { additions?: unknown[] };
    try {
      parsed = JSON.parse(responseText);
    } catch {
      const jsonMatch = responseText.match(/\{[\s\S]*\}/);
      parsed = jsonMatch ? JSON.parse(jsonMatch[0]) : { additions: [] };
    }

    await aiCall.finish(true);
    return res.status(200).json({ additions: Array.isArray(parsed.additions) ? parsed.additions : [] });
  } catch (error) {
    console.error("Gemini API Error:", error);
    await aiCall.finish(false);
    return res.status(500).json({ error: "Failed to generate task suggestions" });
  }
}
