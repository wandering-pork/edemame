// One `ai_call` ledger event per AI request (Usage tracking U.3,
// docs/plans/usage-tracking-and-ai-costs.md), shared by every api/ endpoint that calls an AI model.
//
// Usage: endpoints don't feed this by hand any more. The shared AI layer (api/_lib/ai/) records
// each call (`addCall`) and its token usage (`setUsage`) on the tracker passed in a request's
// `log`, or creates and finishes one itself when `log` is just `{ userId }`. An endpoint that owns
// the tracker (so `ok` can mean "a usable answer", or so a multi-turn loop is one event) creates it
// with `trackAiCall()` and must `await tracker.finish(ok)` once the outcome is known and BEFORE the
// HTTP response is ended.
//
// Why await before the response ends: Vercel may freeze a function as soon as its response has
// been sent, so a write started afterwards can be lost (there's no `waitUntil` here: the root api/
// has no dependencies of its own). The write is two small PostgREST calls (the profile lookup is
// cached per instance for 60s), and `finish()` is capped at LOG_TIMEOUT_MS so a slow or hung
// Supabase can never hold a response for long. It never throws and never touches the response.
//
// Ground rules: user/firm/storage mode come from the verified session (accountContext), never the
// request body; metadata is ids/counts/enums only (ledger.ts strips everything else); a missing
// measurement is null, not zero.
import { estimateCostUsd, usageFromGemini, type AiUsage } from './aiPricing';
import { geminiCallInfo } from './gemini';
import { accountContext, recordEvent, type AiFeature, type LedgerEventInput } from './ledger';

/** Longest `finish()` will hold a response for. The write carries on in the background after it. */
export const LOG_TIMEOUT_MS = 1500;

/** Injectable for tests. Default: the real ledger. */
export interface AiCallLogDeps {
  record?: (evt: LedgerEventInput) => Promise<boolean>;
  context?: typeof accountContext;
  timeoutMs?: number;
}

export interface AiCallFinishOptions {
  /** The person stopped the request (Edie's Stop button, closed chat). */
  aborted?: boolean;
}

/** Which model answered one call, how many HTTP requests it took, and whether it was the fallback. */
export interface AiCallInfo {
  model: string | null;
  attempts: number;
  fallbackUsed: boolean;
}

/** One AI call (one `generate`/`stream` result) within the request. */
interface CallRecord {
  model: string | null;
  attempts: number;
  fallbackUsed: boolean;
  usage: AiUsage | null;
}

export interface AiCallTracker {
  /**
   * Records one call, success or failure: either its call info, or a raw `callGemini`/
   * `streamGemini` `Response` (model and attempt count then come from gemini.ts's `x-edamame-*`
   * headers).
   */
  addCall(call: AiCallInfo | Response | null | undefined): void;
  /**
   * Sets the token usage of the most recent call: an `AiUsage`, or a raw Gemini `usageMetadata`.
   * Replaces rather than adds, since a stream repeats a running total; it's summed across calls in
   * `finish()`.
   */
  setUsage(usage: AiUsage | unknown): void;
  /** Number of calls recorded so far. */
  readonly calls: number;
  /** Token usage summed across every call recorded so far (unreported fields null). */
  usage(): AiUsage;
  /**
   * Writes the event once: later calls return the first call's promise and change nothing. Never
   * throws; resolves within LOG_TIMEOUT_MS.
   */
  finish(ok: boolean, options?: AiCallFinishOptions): Promise<void>;
}

const isAiUsage = (u: object): u is AiUsage =>
  'inputTokens' in u || 'outputTokens' in u || 'cachedTokens' in u || 'thinkingTokens' in u;

const sum = (values: Array<number | null>): number | null => {
  const present = values.filter((v): v is number => typeof v === 'number');
  return present.length > 0 ? present.reduce((a, b) => a + b, 0) : null;
};

/** Adds token counts across calls, field by field; a field nobody reported stays null. */
export function sumUsage(usages: Array<AiUsage | null>): AiUsage {
  const list = usages.filter((u): u is AiUsage => u !== null);
  return {
    inputTokens: sum(list.map((u) => u.inputTokens)),
    cachedTokens: sum(list.map((u) => u.cachedTokens)),
    outputTokens: sum(list.map((u) => u.outputTokens)),
    thinkingTokens: sum(list.map((u) => u.thinkingTokens)),
  };
}

const hasTokens = (u: AiUsage | null): u is AiUsage =>
  !!u && (u.inputTokens !== null || u.outputTokens !== null || u.thinkingTokens !== null);

/**
 * Cost of every call, each priced against the model that answered it. Null if any call that
 * reported tokens can't be priced (an unknown model), so a partial figure never looks cheaper.
 */
function totalCost(calls: CallRecord[]): { costUsd: number | null; pricingVersion: string | null } {
  let cost = 0;
  let version: string | null = null;
  let priced = false;
  for (const call of calls) {
    if (!hasTokens(call.usage)) continue;
    const estimate = estimateCostUsd(call.model, call.usage);
    if (estimate.costUsd === null) return { costUsd: null, pricingVersion: null };
    cost += estimate.costUsd;
    version = estimate.pricingVersion;
    priced = true;
  }
  return priced ? { costUsd: Math.round(cost * 1e6) / 1e6, pricingVersion: version } : { costUsd: null, pricingVersion: null };
}

/** Builds the ledger event for a finished request. Exported for tests. */
export function buildAiCallEvent(
  userId: string,
  feature: AiFeature,
  calls: CallRecord[],
  ok: boolean,
  account: { storageMode: 'local' | 'cloud'; firmId: string | null },
  options: AiCallFinishOptions & { caseId?: string; includeTurns?: boolean } = {},
): LedgerEventInput {
  const usage = sumUsage(calls.map((c) => c.usage));
  const { costUsd, pricingVersion } = totalCost(calls);
  // The model that gave the last answer (the one whose reply the person actually saw).
  const lastAnswered = [...calls].reverse().find((c) => c.model !== null);
  const metadata: Record<string, unknown> = {
    attempts: calls.reduce((n, c) => n + c.attempts, 0),
    fallbackUsed: calls.some((c) => c.fallbackUsed),
  };
  if (options.includeTurns) metadata.turns = calls.length;
  if (options.aborted) metadata.aborted = true;
  if (options.caseId) metadata.caseId = options.caseId;

  return {
    type: 'ai_call',
    userId,
    storageMode: account.storageMode,
    firmId: account.firmId,
    feature,
    model: lastAnswered?.model ?? null,
    inputTokens: usage.inputTokens,
    cachedTokens: usage.cachedTokens,
    outputTokens: usage.outputTokens,
    thinkingTokens: usage.thinkingTokens,
    costUsd,
    pricingVersion,
    ok,
    metadata,
  };
}

/**
 * Starts tracking one AI request for the ledger. `userId` must come from verifySupabaseUser().
 * `caseId` only if the request genuinely carries one; `includeTurns` adds `metadata.turns` (Edie's
 * tool loop).
 */
export function trackAiCall(
  userId: string,
  feature: AiFeature,
  options: { caseId?: string; includeTurns?: boolean } = {},
  deps: AiCallLogDeps = {},
): AiCallTracker {
  const calls: CallRecord[] = [];
  let finishing: Promise<void> | null = null;

  const write = async (ok: boolean, finishOptions: AiCallFinishOptions) => {
    const context = deps.context ?? accountContext;
    const record = deps.record ?? recordEvent;
    const account = await context(userId);
    await record(buildAiCallEvent(userId, feature, calls, ok, account, { ...options, ...finishOptions }));
  };

  return {
    addCall(call) {
      try {
        const info: AiCallInfo = !call
          ? { model: null, attempts: 0, fallbackUsed: false }
          : call instanceof Response
            ? geminiCallInfo(call)
            : { model: call.model, attempts: call.attempts, fallbackUsed: call.fallbackUsed };
        calls.push({ ...info, usage: null });
      } catch (error) {
        console.error('ai-call log: could not read call info:', error instanceof Error ? error.message : String(error));
        calls.push({ model: null, attempts: 0, fallbackUsed: false, usage: null });
      }
    },
    setUsage(usage) {
      if (!usage || typeof usage !== 'object') return;
      if (calls.length === 0) calls.push({ model: null, attempts: 0, fallbackUsed: false, usage: null });
      calls[calls.length - 1].usage = isAiUsage(usage)
        ? { inputTokens: usage.inputTokens, cachedTokens: usage.cachedTokens, outputTokens: usage.outputTokens, thinkingTokens: usage.thinkingTokens }
        : usageFromGemini(usage);
    },
    get calls() {
      return calls.length;
    },
    usage() {
      return sumUsage(calls.map((c) => c.usage));
    },
    finish(ok, finishOptions = {}) {
      finishing ??= finishOnce(ok, finishOptions);
      return finishing;
    },
  };

  async function finishOnce(ok: boolean, finishOptions: AiCallFinishOptions): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const writing = write(ok, finishOptions).catch((error) => {
        console.error('ai-call log: write failed:', error instanceof Error ? error.message : String(error));
      });
      const timeout = new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          console.error(`ai-call log: still writing after ${deps.timeoutMs ?? LOG_TIMEOUT_MS}ms, not waiting (${feature})`);
          resolve();
        }, deps.timeoutMs ?? LOG_TIMEOUT_MS);
      });
      await Promise.race([writing, timeout]);
    } catch (error) {
      console.error('ai-call log: failed:', error instanceof Error ? error.message : String(error));
    } finally {
      clearTimeout(timer);
    }
  }
}
