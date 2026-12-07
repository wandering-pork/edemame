// Checks on what the browser sends to Edie (api/focus-chat.ts), kept pure so they can be unit
// tested. Edie guardrails E1 (docs/plans/edie-guardrails.md): the server enforces every limit;
// the browser's own checks only give faster feedback.

/** Only the newest messages are sent to the model. */
export const MAX_HISTORY_MESSAGES = 12;
/** Longest single message. The newest user message over this is refused; older ones are cut. */
export const MAX_MESSAGE_CHARS = 4_000;
/** Longest the whole history may be; the oldest messages are dropped until it fits. */
export const MAX_HISTORY_CHARS = 24_000;

export const MESSAGE_TOO_LONG_ERROR =
  "That message is too long for Edie. Please shorten it to 4,000 characters or fewer.";

export interface ChatHistoryMessage {
  role: "user" | "assistant";
  content: string;
}

export type HistoryResult =
  | { ok: true; messages: ChatHistoryMessage[] }
  | { ok: false; status: 400 | 413; error: string };

const TRUNCATED_MARK = "…";

/**
 * Validates and trims the chat history the browser sent:
 * - only the last MAX_HISTORY_MESSAGES are looked at (older ones are never sent to the model);
 * - every kept message must be `{ role: 'user' | 'assistant', content: string }`, else 400;
 * - the newest message must be the user's and not blank, else 400;
 * - the newest message over MAX_MESSAGE_CHARS is refused with 413; older ones are truncated;
 * - the oldest messages are dropped until the total is at most MAX_HISTORY_CHARS;
 * - the result always starts with a user message (leading assistant messages are dropped).
 */
export function prepareHistory(raw: unknown): HistoryResult {
  if (!Array.isArray(raw) || raw.length === 0) {
    return { ok: false, status: 400, error: "Missing messages array" };
  }
  const recent = raw.slice(-MAX_HISTORY_MESSAGES);
  const messages: ChatHistoryMessage[] = [];
  for (const m of recent) {
    if (
      !m || typeof m !== "object" || Array.isArray(m) ||
      ((m as any).role !== "user" && (m as any).role !== "assistant") ||
      typeof (m as any).content !== "string"
    ) {
      return { ok: false, status: 400, error: "Each message needs a role of 'user' or 'assistant' and text content" };
    }
    messages.push({ role: (m as any).role, content: (m as any).content });
  }

  const newest = messages[messages.length - 1];
  if (newest.role !== "user" || !newest.content.trim()) {
    return { ok: false, status: 400, error: "The last message must be the user's, and not empty" };
  }
  if (newest.content.length > MAX_MESSAGE_CHARS) {
    return { ok: false, status: 413, error: MESSAGE_TOO_LONG_ERROR };
  }

  const capped = messages.map((m) =>
    m.content.length > MAX_MESSAGE_CHARS
      ? { ...m, content: m.content.slice(0, MAX_MESSAGE_CHARS - TRUNCATED_MARK.length) + TRUNCATED_MARK }
      : m,
  );

  let total = capped.reduce((sum, m) => sum + m.content.length, 0);
  let start = 0;
  // The newest message alone is at most MAX_MESSAGE_CHARS, so this always keeps it.
  while (total > MAX_HISTORY_CHARS && start < capped.length - 1) {
    total -= capped[start].content.length;
    start++;
  }
  while (capped[start].role !== "user") start++;
  return { ok: true, messages: capped.slice(start) };
}

// ---------------------------------------------------------------------------
// Structured case context
// ---------------------------------------------------------------------------

/**
 * The facts about the open case Edie may see, and nothing else. Decision 1 of the plan: the
 * applicant's first name only, never a surname, date of birth, passport number or contact details.
 */
export interface CaseContext {
  caseTitle?: string;
  visaType?: string;
  stage?: string;
  onHold?: boolean;
  progress?: { done: number; total: number };
  nextTaskTitle?: string;
  documents?: { collected: number; total: number };
  applicantFirstName?: string;
}

export const TITLE_MAX_CHARS = 120;
export const FIELD_MAX_CHARS = 60;
/** Upper bound for task and document counts. */
export const COUNT_MAX = 10_000;

/**
 * Makes a user-entered string safe to show the model as data: control characters (including
 * newlines and the Unicode line/paragraph separators) become spaces, `<` and `>` are removed so it
 * can't open or close a tag like `</case_data>`, whitespace is collapsed, and it's cut to `max`.
 * Returns undefined for a non-string or anything left empty.
 */
export function cleanText(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = value
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F-\u009F\u2028\u2029]/g, " ")
    .replace(/[<>]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max)
    .trim();
  return cleaned || undefined;
}

function cleanCount(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return Math.min(COUNT_MAX, Math.max(0, Math.floor(value)));
}

/** `{ a, b }` counts with a <= b, or undefined if either is missing. */
function cleanPair<A extends string, B extends string>(value: unknown, a: A, b: B): Record<A | B, number> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const total = cleanCount((value as any)[b]);
  const part = cleanCount((value as any)[a]);
  if (total === undefined || part === undefined) return undefined;
  return { [a]: Math.min(part, total), [b]: total } as Record<A | B, number>;
}

/**
 * Validates the `caseContext` object the browser sent. Unknown keys are dropped, strings are
 * cleaned and capped (titles 120 characters, everything else 60), counts are bounded, and the
 * applicant name is cut to its first word. Anything that isn't a plain object (including the
 * free-text string older versions of the app sent) gives null, as does an object with no usable
 * fields: free text never reaches the model.
 */
export function validateCaseContext(raw: unknown): CaseContext | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const out: CaseContext = {};

  const caseTitle = cleanText(r.caseTitle, TITLE_MAX_CHARS);
  if (caseTitle) out.caseTitle = caseTitle;
  const visaType = cleanText(r.visaType, FIELD_MAX_CHARS);
  if (visaType) out.visaType = visaType;
  const stage = cleanText(r.stage, FIELD_MAX_CHARS);
  if (stage) out.stage = stage;
  if (typeof r.onHold === "boolean") out.onHold = r.onHold;
  const progress = cleanPair(r.progress, "done", "total");
  if (progress) out.progress = progress;
  const nextTaskTitle = cleanText(r.nextTaskTitle, TITLE_MAX_CHARS);
  if (nextTaskTitle) out.nextTaskTitle = nextTaskTitle;
  const documents = cleanPair(r.documents, "collected", "total");
  if (documents) out.documents = documents;
  const firstName = cleanText(r.applicantFirstName, FIELD_MAX_CHARS)?.split(" ")[0];
  if (firstName) out.applicantFirstName = firstName;

  return Object.keys(out).length > 0 ? out : null;
}

/** The validated case facts as plain lines for the `<case_data>` block. */
export function formatCaseContext(ctx: CaseContext): string {
  const lines: string[] = [];
  if (ctx.caseTitle) lines.push(`Case title: ${ctx.caseTitle}`);
  if (ctx.applicantFirstName) lines.push(`Applicant first name: ${ctx.applicantFirstName}`);
  if (ctx.visaType) lines.push(`Visa type: ${ctx.visaType}`);
  if (ctx.stage || ctx.onHold !== undefined) {
    lines.push(`Stage: ${ctx.stage ?? "unknown"}${ctx.onHold ? " (on hold)" : ""}`);
  }
  if (ctx.progress) {
    const pct = ctx.progress.total > 0 ? Math.round((ctx.progress.done / ctx.progress.total) * 100) : 0;
    lines.push(`Progress: ${ctx.progress.done}/${ctx.progress.total} tasks completed (${pct}%)`);
  }
  if (ctx.nextTaskTitle) lines.push(`Next task: ${ctx.nextTaskTitle}`);
  if (ctx.documents) lines.push(`Documents: ${ctx.documents.collected}/${ctx.documents.total} collected`);
  return lines.join("\n");
}
