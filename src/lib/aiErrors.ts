// The api/ functions answer with a plain-words message the UI should show as-is when an AI request
// couldn't go ahead for a reason that isn't the person's fault:
//   - `503 { code: "ai_busy" }`: Gemini is overloaded, slow, or unreachable (api/_lib/gemini.ts's
//     geminiFailure()). "Busy, try again in a minute."
//   - `429 { code: "ai_limit" }` (+ Retry-After): an AI limit was reached (Edie guardrails E2,
//     api/_lib/aiLimits.ts). "You've reached Edie's hourly limit. Try again in 12 minutes."
//   - `503 { code: "ai_disabled" }`: AI (or just Edie) is switched off for now (AI_ENABLED /
//     EDIE_ENABLED). "Temporarily unavailable."
// These helpers let the UI show that message instead of a generic failure, so people can tell a
// temporary outage or a limit from something they did wrong.

export const AI_BUSY_FALLBACK_MESSAGE = 'The AI service is busy right now. Please try again in a minute.';
export const AI_LIMIT_FALLBACK_MESSAGE = "You've reached an AI usage limit. Please try again later.";
export const AI_DISABLED_FALLBACK_MESSAGE = 'AI features are temporarily unavailable. Please try again later.';

export type AiNoticeCode = 'ai_busy' | 'ai_limit' | 'ai_disabled';

const FALLBACKS: Record<AiNoticeCode, string> = {
  ai_busy: AI_BUSY_FALLBACK_MESSAGE,
  ai_limit: AI_LIMIT_FALLBACK_MESSAGE,
  ai_disabled: AI_DISABLED_FALLBACK_MESSAGE,
};

const isNoticeCode = (code: unknown): code is AiNoticeCode =>
  code === 'ai_busy' || code === 'ai_limit' || code === 'ai_disabled';

/**
 * Thrown by services when the server sent a show-as-is AI notice (busy, limit reached, switched
 * off). `message` is safe to show as-is; `code` says which.
 */
export class AiBusyError extends Error {
  readonly code: AiNoticeCode;
  constructor(message: string = AI_BUSY_FALLBACK_MESSAGE, code: AiNoticeCode = 'ai_busy') {
    super(message);
    this.name = 'AiBusyError';
    this.code = code;
  }
}

export function isAiBusyError(error: unknown): error is AiBusyError {
  return error instanceof AiBusyError;
}

/** Reads a failed response's body: the show-as-is notice (code + message) if it was one, else null. */
export async function readAiNotice(response: Response): Promise<{ code: AiNoticeCode; message: string } | null> {
  try {
    const body = await response.json();
    if (isNoticeCode(body?.code)) {
      return { code: body.code, message: typeof body.error === 'string' && body.error ? body.error : FALLBACKS[body.code as AiNoticeCode] };
    }
  } catch {
    // Not JSON (e.g. Vercel's own timeout page): fall through.
  }
  // A gateway timeout from Vercel itself means the AI took too long, which is the same story.
  if (response.status === 504) return { code: 'ai_busy', message: AI_BUSY_FALLBACK_MESSAGE };
  // A 429 without our body (shouldn't happen, but a proxy could send one) is still a limit.
  if (response.status === 429) return { code: 'ai_limit', message: AI_LIMIT_FALLBACK_MESSAGE };
  return null;
}

/** Reads a failed response's body: the server's show-as-is message (busy, limit, off), else null. */
export async function readAiBusyMessage(response: Response): Promise<string | null> {
  return (await readAiNotice(response))?.message ?? null;
}

/** For a failed response: throws AiBusyError for a show-as-is notice, otherwise Error(fallback). */
export async function throwForAiResponse(response: Response, fallback: string): Promise<never> {
  const notice = await readAiNotice(response);
  throw notice ? new AiBusyError(notice.message, notice.code) : new Error(fallback);
}

/** The message to show for an error from an AI call: the server's notice, or `fallback`. */
export function aiErrorMessage(error: unknown, fallback: string): string {
  return isAiBusyError(error) ? error.message : fallback;
}
