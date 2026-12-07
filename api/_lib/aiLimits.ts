// AI limits (Edie guardrails E2, docs/plans/edie-guardrails.md): kill switches, per-user rate
// limits per endpoint and the firm's daily token budget, for every api/ endpoint that calls a model.
//
// Each endpoint makes ONE begin/finish pair per request:
//
//   const begun = await beginAiTurn(auth, "eligibility", { feature: "eligibility" });
//   if (!begun.ok) return sendAiTurnRefusal(res, begun);        // 503 switched off, 429 limit hit
//   const turn = begun.turn;                                    // turn.tracker -> AI layer's `log`
//   ...generate({ ..., log: turn.tracker })...
//   await turn.finish(true);                                    // before the response ends
//
// `finish()` completes both records of the request:
//   - the usage ledger (`platform_events`, api/_lib/logAiCall.ts): the source of truth for COST and
//     admin reporting. Unchanged by E2.
//   - the limiter (`ai_turns`, supabase/migrations/20261207000300_ai_turns.sql): what decides
//     whether the next request may go ahead, and the user-facing "AI usage" readout in Settings.
//
// Both RPCs are called with the USER'S OWN access token (anon key + their Bearer token), never the
// service role, so the database sees the real caller (auth.uid()) and a user can only ever spend
// their own allowance.
//
// The authoritative limit numbers live in the database (`ai_limits`), not here: the RPC can be
// called directly with a user's token, so it can't take its limits as arguments. AI_LIMITS below
// mirrors them for messages, docs and tests only. Change both together.
//
// Failure policy: FAIL OPEN. If the limiter itself can't run (the migration isn't applied yet, a
// Supabase blip, a timeout), the request goes ahead unlimited and the failure is console.error'd.
// Reasons: the limiter is a cost guard, not an access control (sign-in is already verified, and if
// Supabase were really down that check would have failed first); a missing migration or a bug in
// the RPC shouldn't take every AI feature down at once; the ledger still records the request; and
// the kill switches (AI_ENABLED / EDIE_ENABLED) cover a real emergency without a deploy.
//
// Scripts (scripts/ai-eval/) call the AI layer directly with `log: null` and never come through
// here, so limits don't apply to them.
import { trackAiCall, type AiCallLogDeps, type AiCallTracker } from './logAiCall';
import type { AiFeature } from './ledger';

const SUPABASE_URL = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
const SUPABASE_ANON_KEY = process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY;

/** Which limit a request counts against. Task additions ("Suggest extra tasks") count as `task_plan`. */
export type AiLimitEndpoint = 'edie' | 'eligibility' | 'task_plan' | 'passport_scan';

/**
 * How a turn ended, as stored in `ai_turns.outcome`. `refused_limit` rows are written by the RPC.
 * `refused_scope` (E3): Edie's topic check refused the message (counts toward the turn limits and
 * the refusal cooldown). `scope_check_failed`: the topic check itself couldn't run, so a keyword
 * list refused it or it got a limited answer (never counts toward the cooldown).
 */
export type AiTurnOutcome = 'answered' | 'refused_scope' | 'scope_check_failed' | 'error' | 'stopped';

/**
 * Why `ai_begin_turn` refused. `cooldown` is E3's refusal cooldown (Edie only: 5 `refused_scope`
 * turns in the last hour -> 15 minutes, supabase/migrations/20261207000400_edie_scope_cooldown.sql).
 */
export type AiLimitReason = 'hour_limit' | 'day_limit' | 'firm_budget' | 'cooldown';

/** Mirror of the `ai_limits` table (the database is authoritative). */
export const AI_LIMITS: Readonly<Record<AiLimitEndpoint, { perHour: number; perDay: number }>> = {
  edie: { perHour: 40, perDay: 200 },
  eligibility: { perHour: 20, perDay: 60 },
  task_plan: { perHour: 20, perDay: 100 },
  passport_scan: { perHour: 20, perDay: 100 },
};
/** Mirror of `ai_limits.firm.tokens_per_day`: all endpoints, all members, Cloud only. */
export const FIRM_DAILY_TOKEN_BUDGET = 2_000_000;

/** Longest the limiter may hold a request (begin) or a response (finish) for. */
export const LIMITER_TIMEOUT_MS = 2000;

export const AI_DISABLED_MESSAGE = 'AI features are temporarily unavailable. Please try again later.';
export const EDIE_DISABLED_MESSAGE = 'Edie is temporarily unavailable. Please try again later.';

/** "Edie's hourly limit", "the daily limit for eligibility checks", ... */
function limitName(endpoint: AiLimitEndpoint, period: 'hourly' | 'daily'): string {
  switch (endpoint) {
    case 'edie': return `Edie's ${period} limit`;
    case 'eligibility': return `the ${period} limit for eligibility checks`;
    case 'task_plan': return `the ${period} limit for AI task plans`;
    case 'passport_scan': return `the ${period} limit for passport scans`;
  }
}

/** "1 minute", "12 minutes", "about 3 hours". Never "0". */
export function formatRetryAfter(seconds: number): string {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  if (minutes <= 90) return `${minutes} minute${minutes === 1 ? '' : 's'}`;
  const hours = Math.ceil(minutes / 60);
  return `about ${hours} hours`;
}

/** The plain-words message for a refusal, shown as-is by the UI. */
export function limitMessage(endpoint: AiLimitEndpoint, reason: AiLimitReason, retryAfterSeconds: number): string {
  const when = `Try again in ${formatRetryAfter(retryAfterSeconds)}.`;
  switch (reason) {
    case 'hour_limit': return `You've reached ${limitName(endpoint, 'hourly')}. ${when}`;
    case 'day_limit': return `You've reached ${limitName(endpoint, 'daily')}. ${when}`;
    case 'firm_budget': return `Your firm has used its AI allowance for today. ${when}`;
    case 'cooldown': return `You've asked several questions Edie can't help with. ${when}`;
  }
}

const isOff = (value: string | undefined) => value?.trim().toLowerCase() === 'false';

/** The kill-switch refusal for an endpoint, or null if it's on. Both switches are on unless set to 'false'. */
export function aiKillSwitch(endpoint: AiLimitEndpoint): AiTurnRefusal | null {
  if (isOff(process.env.AI_ENABLED)) {
    return { ok: false, status: 503, body: { error: AI_DISABLED_MESSAGE, code: 'ai_disabled' } };
  }
  if (endpoint === 'edie' && isOff(process.env.EDIE_ENABLED)) {
    return { ok: false, status: 503, body: { error: EDIE_DISABLED_MESSAGE, code: 'ai_disabled' } };
  }
  return null;
}

export interface AiTurnRefusal {
  ok: false;
  /** 503: switched off. 429: a limit was hit. */
  status: 429 | 503;
  body: { error: string; code: 'ai_disabled' | 'ai_limit'; reason?: AiLimitReason; retryAfterSeconds?: number };
  /** For the `Retry-After` header (429 only). */
  retryAfterSeconds?: number;
}

export interface AiTurnFinishOptions {
  /** Overrides the default outcome (`answered` when ok, `error` otherwise; `stopped` when aborted). */
  outcome?: AiTurnOutcome;
  /** The person stopped the request (Edie's Stop button, closed chat). */
  aborted?: boolean;
}

export interface AiTurn {
  /** Pass as the AI layer's `log`: the ledger records each call and its usage on it. */
  tracker: AiCallTracker;
  /** The `ai_turns` row, or null when the limiter failed open. */
  turnId: string | null;
  /**
   * Writes the ledger event and completes the `ai_turns` row (tokens summed from the tracker), in
   * parallel. Once only: later calls return the first call's promise. Never throws; each write is
   * capped (the ledger at 1.5s, the limiter at LIMITER_TIMEOUT_MS). Await it before the response ends.
   */
  finish(ok: boolean, options?: AiTurnFinishOptions): Promise<void>;
}

export type BeginAiTurnResult = { ok: true; turn: AiTurn } | AiTurnRefusal;

/** What `ai_begin_turn` returns. */
interface BeginRow {
  allowed: boolean;
  reason: AiLimitReason | null;
  retry_after_seconds: number | null;
  turn_id: string | null;
  finish_key: string | null;
}

/** Injectable for tests. */
export interface AiLimitDeps {
  fetch?: typeof fetch;
  supabaseUrl?: string;
  anonKey?: string;
  timeoutMs?: number;
  /** Passed through to trackAiCall (the ledger). */
  ledger?: AiCallLogDeps;
}

/** POST /rest/v1/rpc/<fn> as the user (anon key + their own token), with a timeout. */
async function callRpc(fn: string, accessToken: string, args: Record<string, unknown>, deps: AiLimitDeps): Promise<unknown> {
  const url = deps.supabaseUrl ?? SUPABASE_URL;
  const anonKey = deps.anonKey ?? SUPABASE_ANON_KEY;
  if (!url || !anonKey) throw new Error('Supabase env vars are not configured on the server');
  const doFetch = deps.fetch ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? LIMITER_TIMEOUT_MS);
  try {
    const res = await doFetch(`${url}/rest/v1/rpc/${fn}`, {
      method: 'POST',
      headers: {
        apikey: anonKey,
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(args),
      signal: controller.signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`${fn} failed: ${res.status} ${text.slice(0, 300)}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function parseBeginRow(raw: unknown): BeginRow {
  // PostgREST returns a jsonb function result as the object itself.
  const row = (Array.isArray(raw) ? raw[0] : raw) as Partial<BeginRow> | null | undefined;
  if (!row || typeof row.allowed !== 'boolean') throw new Error('ai_begin_turn returned an unexpected shape');
  return {
    allowed: row.allowed,
    reason: row.reason ?? null,
    retry_after_seconds: typeof row.retry_after_seconds === 'number' ? row.retry_after_seconds : null,
    turn_id: typeof row.turn_id === 'string' ? row.turn_id : null,
    finish_key: typeof row.finish_key === 'string' ? row.finish_key : null,
  };
}

/**
 * Checks the kill switches and the caller's limits for `endpoint`, and starts tracking the request
 * for the ledger (`ledger.feature`, e.g. `task_additions` under the `task_plan` limit). Call it after
 * the request is validated (so a bad request doesn't use up a turn) and right before the model call.
 */
export async function beginAiTurn(
  auth: { userId: string; accessToken: string },
  endpoint: AiLimitEndpoint,
  ledger: { feature: AiFeature; caseId?: string; includeTurns?: boolean },
  deps: AiLimitDeps = {},
): Promise<BeginAiTurnResult> {
  const switchedOff = aiKillSwitch(endpoint);
  if (switchedOff) return switchedOff;

  let turnId: string | null = null;
  let finishKey: string | null = null;
  try {
    const row = parseBeginRow(await callRpc('ai_begin_turn', auth.accessToken, { endpoint }, deps));
    if (!row.allowed) {
      const reason: AiLimitReason = row.reason ?? 'hour_limit';
      const retryAfterSeconds = Math.max(1, Math.ceil(row.retry_after_seconds ?? 60));
      return {
        ok: false,
        status: 429,
        retryAfterSeconds,
        body: { error: limitMessage(endpoint, reason, retryAfterSeconds), code: 'ai_limit', reason, retryAfterSeconds },
      };
    }
    turnId = row.turn_id;
    finishKey = row.finish_key;
  } catch (error) {
    // Fail open: see the header comment.
    console.error(`ai-limits: ai_begin_turn failed, allowing the request unlimited (${endpoint}):`,
      error instanceof Error ? error.message : String(error));
  }

  const { feature, ...trackOptions } = ledger;
  const tracker = trackAiCall(auth.userId, feature, trackOptions, deps.ledger);
  let finishing: Promise<void> | null = null;

  const finishLimiter = async (outcome: AiTurnOutcome) => {
    if (!turnId || !finishKey) return;
    const usage = tracker.usage();
    try {
      await callRpc('ai_finish_turn', auth.accessToken, {
        turn_id: turnId,
        finish_key: finishKey,
        prompt_tokens: usage.inputTokens ?? 0,
        // Thinking tokens are billed as output, so they count toward the budget too.
        candidates_tokens: (usage.outputTokens ?? 0) + (usage.thinkingTokens ?? 0),
        outcome,
      }, deps);
    } catch (error) {
      // The turn still counts toward the limit (an unfinished row does); only its tokens are lost.
      console.error(`ai-limits: ai_finish_turn failed (${endpoint}):`, error instanceof Error ? error.message : String(error));
    }
  };

  return {
    ok: true,
    turn: {
      tracker,
      turnId,
      finish(ok, options = {}) {
        const outcome: AiTurnOutcome = options.outcome ?? (options.aborted ? 'stopped' : ok ? 'answered' : 'error');
        finishing ??= Promise.all([
          tracker.finish(ok, options.aborted ? { aborted: true } : {}),
          finishLimiter(outcome),
        ]).then(() => undefined);
        return finishing;
      },
    },
  };
}

/** Sends a `beginAiTurn` refusal: the status, `Retry-After` on a 429, and `{ error, code, ... }`. */
export function sendAiTurnRefusal(
  res: { status(code: number): { json(data: unknown): unknown }; setHeader(name: string, value: string): unknown },
  refusal: AiTurnRefusal,
) {
  if (refusal.retryAfterSeconds !== undefined) res.setHeader('Retry-After', String(refusal.retryAfterSeconds));
  return res.status(refusal.status).json(refusal.body);
}
