// The Gemini transport: models, retries, fallback, timeouts, thinking level and streaming for the
// generateContent call. Endpoints don't call this directly any more: they go through the shared AI
// layer (api/_lib/ai/), whose Gemini adapter (api/_lib/ai/gemini.ts) is built on this module. Google retires/renames Flash models regularly, and a
// model can be overloaded for a while (503 "high demand") — so there's a primary and a fallback,
// both overridable from the Vercel dashboard (GEMINI_MODEL / GEMINI_FALLBACK_MODEL) without a deploy.
//
// Gemini 3.8 doesn't accept temperature/top_p/top_k, so callers must not send them.
export const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-3.8-flash";
export const GEMINI_FALLBACK_MODEL = process.env.GEMINI_FALLBACK_MODEL || "gemini-3.6-flash";

// Gemini 3.x thinks at "high" by default, which made ordinary calls take ~70s in production. "low"
// is accepted by both 3.8 and 3.6 ("minimal" is rejected by 3.8). Override with GEMINI_THINKING_LEVEL
// (low | medium | high), or "off" to send no thinkingConfig at all. A caller that sets its own
// generationConfig.thinkingConfig keeps it.
const THINKING_LEVEL = (process.env.GEMINI_THINKING_LEVEL || "low").trim().toLowerCase();

// Without a timeout a single hung request ran until Vercel killed the function at 300s, so the user
// waited five minutes for nothing and the fallback model never got a turn. Each attempt is cut off
// after GEMINI_TIMEOUT_MS, and the whole call (every attempt, both models) after GEMINI_BUDGET_MS.
const ATTEMPT_TIMEOUT_MS = Number(process.env.GEMINI_TIMEOUT_MS) || 45_000;
const TOTAL_BUDGET_MS = Number(process.env.GEMINI_BUDGET_MS) || 100_000;
// Don't start an attempt with less than this left: it couldn't realistically finish.
const MIN_ATTEMPT_MS = 5_000;
// A streamed call to the primary model is given this long to start answering before we move on to
// the fallback. A healthy Flash model starts within a few seconds; in production an overloaded one
// sat silent for the whole 45s attempt before the fallback got a turn. The fallback itself keeps
// the full GEMINI_TIMEOUT_MS, since it's the last resort. Override with GEMINI_STREAM_START_MS.
const STREAM_START_TIMEOUT_MS = Number(process.env.GEMINI_STREAM_START_MS) || 12_000;

const urlFor = (model: string, stream: boolean) =>
  stream
    ? `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse`
    : `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

// Transient upstream failures worth retrying. 4xx other than 429 (bad key, bad request) are ours
// to fix and won't change on retry.
const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504]);
// Switching model also helps when the primary ID has been retired.
const FALLBACK_STATUSES = new Set([...RETRYABLE_STATUSES, 404]);
// "High demand" / rate limited. Retrying the same model a moment later rarely helps (each 503 took
// ~6s to come back in production), so when there's a different fallback model we go straight to it.
const OVERLOAD_STATUSES = new Set([429, 503]);

const ATTEMPTS_PER_MODEL = 2;
const BACKOFF_MS = 500;

/** Shown to people when Gemini is overloaded, slow, or unreachable. */
export const AI_BUSY_MESSAGE =
  "The AI service is busy right now. Please try again in a minute.";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A synthetic response for failures that never got an HTTP answer (timeout, network error). */
function syntheticFailure(status: number, message: string): Response {
  return new Response(JSON.stringify({ error: { code: status, message } }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function withThinkingLevel(body: unknown): unknown {
  if (THINKING_LEVEL === "off" || !body || typeof body !== "object") return body;
  const b = body as Record<string, any>;
  if (b.generationConfig?.thinkingConfig) return body;
  return {
    ...b,
    generationConfig: { ...(b.generationConfig ?? {}), thinkingConfig: { thinkingLevel: THINKING_LEVEL } },
  };
}

// If a model ever rejects the thinking setting (400 naming it), resend without it rather than fail
// every call — a 400 isn't retried, so a bad setting would otherwise take the AI down entirely.
const isThinkingRejection = (status: number, body: string) => status === 400 && /thinking/i.test(body);

type Outcome = { response: Response; timedOut: boolean };

/**
 * One HTTP attempt, aborted after `timeoutMs`. Never throws. With `stream`, a successful response is
 * returned as soon as its headers arrive, with the body unread: `readGeminiStream()` then applies its
 * own stall timeout while reading it.
 */
async function attempt(
  model: string,
  apiKey: string,
  payload: string,
  timeoutMs: number,
  stream: boolean,
  callerSignal?: AbortSignal,
): Promise<Outcome> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const signal = callerSignal ? AbortSignal.any([controller.signal, callerSignal]) : controller.signal;
  try {
    const response = await fetch(urlFor(model, stream), {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: payload,
      signal,
    });
    if (stream && response.ok) return { response, timedOut: false };
    // Read the body inside the timeout too: a stalled stream would otherwise hang just the same.
    const text = await response.text();
    return { response: new Response(text, { status: response.status, headers: response.headers }), timedOut: false };
  } catch (error) {
    if (callerSignal?.aborted) {
      return { response: syntheticFailure(499, `Gemini ${model} request cancelled by the caller`), timedOut: false };
    }
    if (controller.signal.aborted) {
      return { response: syntheticFailure(504, `Gemini ${model} timed out after ${timeoutMs}ms`), timedOut: true };
    }
    console.error(`Gemini request threw (${model}):`, error);
    return { response: syntheticFailure(503, `Gemini ${model} request failed: ${String(error)}`), timedOut: false };
  } finally {
    clearTimeout(timer);
  }
}

/** One model's final response, and how many HTTP requests were sent to it. */
type ModelResult = { response: Response; attempts: number };

type TryOptions = {
  deadline: number;
  stream: boolean;
  /** Per-attempt timeout; defaults to GEMINI_TIMEOUT_MS. */
  attemptTimeoutMs?: number;
  /** Give up on this model at the first overload (429/503) instead of retrying it. */
  skipOverloadRetry?: boolean;
  signal?: AbortSignal;
};

/**
 * Tries one model, retrying transient failures, within the overall deadline. A timeout isn't
 * retried on the same model: a model that just hung is likely to hang again, and the time is
 * better spent on the fallback.
 */
async function tryModel(model: string, apiKey: string, body: unknown, opts: TryOptions): Promise<ModelResult> {
  const { deadline, stream, signal } = opts;
  let payload = JSON.stringify(withThinkingLevel(body));
  let strippedThinking = false;
  let last: Response = syntheticFailure(504, `Gemini ${model}: no time left to try`);
  let attempts = 0;

  for (let n = 1; n <= ATTEMPTS_PER_MODEL; n++) {
    if (signal?.aborted) break;
    const remaining = deadline - Date.now();
    if (remaining < MIN_ATTEMPT_MS) break;

    const timeoutMs = Math.min(opts.attemptTimeoutMs ?? ATTEMPT_TIMEOUT_MS, remaining);
    const { response, timedOut } = await attempt(model, apiKey, payload, timeoutMs, stream, signal);
    attempts++;
    if (response.ok) return { response, attempts };
    last = response;
    if (signal?.aborted) break;

    const errorBody = await response.clone().text().catch(() => "");
    console.error(`Gemini API error (${model}, attempt ${n}):`, response.status, errorBody.slice(0, 500));

    if (!strippedThinking && isThinkingRejection(response.status, errorBody)) {
      console.warn(`Gemini ${model} rejected thinkingConfig; retrying without it. Check GEMINI_THINKING_LEVEL.`);
      payload = JSON.stringify(body);
      strippedThinking = true;
      n--; // this retry doesn't count against the model's attempts
      continue;
    }
    if (timedOut || !RETRYABLE_STATUSES.has(response.status)) break;
    if (opts.skipOverloadRetry && OVERLOAD_STATUSES.has(response.status)) break;
    if (n < ATTEMPTS_PER_MODEL) await sleep(BACKOFF_MS);
  }
  return { response: last, attempts };
}

/**
 * POSTs `body` to Gemini's generateContent. Retries transient failures on the primary model, then
 * falls back to GEMINI_FALLBACK_MODEL if the primary is overloaded/slow/unavailable/retired. Always
 * resolves (never throws) with the final `Response` — the caller still checks `.ok`, and can hand a
 * failure to `geminiFailure()` for the status and message to send back. Every failure is logged with
 * Google's error body, so a log line says *why*, not just the status. `signal` cancels it (499).
 */
export async function callGemini(
  apiKey: string,
  body: unknown,
  options: { deadline?: number; signal?: AbortSignal; models?: GeminiModels } = {},
): Promise<Response> {
  return callWithFallback(apiKey, body, options.deadline, false, options.signal, options.models);
}

/**
 * Which model to ask first, and which to fall back to. Defaults to GEMINI_MODEL /
 * GEMINI_FALLBACK_MODEL; the shared AI layer (api/_lib/ai/) passes a per-feature primary from
 * `AI_MODEL_<FEATURE>`. No fallback (or one equal to the primary) means no fallback attempt.
 */
export interface GeminiModels {
  primary: string;
  fallback?: string;
}

/**
 * Like `callGemini`, but against `streamGenerateContent`, so the reply can be shown as it's written.
 * Retries and the fallback model work the same way, but only until a model answers with a success
 * status: a stream that has started is never replayed. A failure still comes back as a complete
 * (non-streaming) `Response` the caller can hand to `geminiFailure()`. Read a success with
 * `readGeminiStream()`.
 *
 * With a fallback model configured, the primary gets GEMINI_STREAM_START_MS to start answering and
 * one try at an overload, so a person waits seconds rather than a minute before the fallback runs.
 * `signal` cancels everything, e.g. when the person clicked Stop or closed the chat.
 */
export async function streamGemini(
  apiKey: string,
  body: unknown,
  options: { deadline?: number; signal?: AbortSignal; models?: GeminiModels } = {},
): Promise<Response> {
  return callWithFallback(apiKey, body, options.deadline, true, options.signal, options.models);
}

async function callWithFallback(
  apiKey: string,
  body: unknown,
  callerDeadline: number | undefined,
  stream: boolean,
  signal: AbortSignal | undefined,
  models: GeminiModels = { primary: GEMINI_MODEL, fallback: GEMINI_FALLBACK_MODEL },
): Promise<Response> {
  const primaryModel = models.primary;
  const fallbackModel = models.fallback ?? models.primary;
  // A caller that makes several calls in one request (focus-chat's tool loop) passes one shared
  // deadline, so the calls together still finish well inside Vercel's function limit.
  const deadline = Math.min(callerDeadline ?? Infinity, Date.now() + TOTAL_BUDGET_MS);
  const hasFallback = fallbackModel !== primaryModel;

  const primaryResult = await tryModel(primaryModel, apiKey, body, {
    deadline,
    stream,
    signal,
    // Only hurry the primary when someone is watching a stream and there's somewhere to go.
    attemptTimeoutMs: stream && hasFallback ? Math.min(STREAM_START_TIMEOUT_MS, ATTEMPT_TIMEOUT_MS) : undefined,
    skipOverloadRetry: hasFallback,
  });
  const primary = primaryResult.response;
  if (primary.ok || signal?.aborted || !FALLBACK_STATUSES.has(primary.status) || !hasFallback) {
    return withCallInfo(primary, primaryModel, primaryResult.attempts, false);
  }

  console.warn(`Gemini ${primaryModel} unavailable (${primary.status}), falling back to ${fallbackModel}`);
  const fallbackResult = await tryModel(fallbackModel, apiKey, body, { deadline, stream, signal });
  const fallback = fallbackResult.response;
  const attempts = primaryResult.attempts + fallbackResult.attempts;
  // Both failed: surface the primary's response if the fallback never got a real answer.
  return fallback.ok || fallback.status !== 504
    ? withCallInfo(fallback, fallbackModel, attempts, true)
    : withCallInfo(primary, primaryModel, attempts, false);
}

/** Response headers saying which model answered and how many HTTP requests the call took (U.3 reads them). */
export const MODEL_HEADER = "x-edamame-model";
export const ATTEMPTS_HEADER = "x-edamame-attempts";
/** "1" when the fallback model answered, "0" otherwise. */
export const FALLBACK_HEADER = "x-edamame-fallback";

/**
 * Returns `response` with the call-info headers added. Headers on a `fetch()` response are
 * immutable, so this always builds a new `Response` around the same (unread) body, status and
 * headers. A streamed body is passed through untouched, not buffered.
 */
function withCallInfo(response: Response, model: string, attempts: number, fallbackUsed: boolean): Response {
  const headers = new Headers(response.headers);
  headers.set(MODEL_HEADER, model);
  headers.set(ATTEMPTS_HEADER, String(attempts));
  headers.set(FALLBACK_HEADER, fallbackUsed ? "1" : "0");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

/**
 * Which model answered a `callGemini`/`streamGemini` response, how many HTTP requests it took, and
 * whether the fallback model was used. `model` is null and `attempts` 0 if the headers are missing
 * (e.g. a response that didn't come from this module).
 */
export function geminiCallInfo(response: Response): { model: string | null; attempts: number; fallbackUsed: boolean } {
  const model = response.headers.get(MODEL_HEADER);
  const attempts = Number(response.headers.get(ATTEMPTS_HEADER)) || 0;
  // The primary can differ per feature (AI_MODEL_<FEATURE>), so the fallback flag travels in its
  // own header; without it, "not the default primary" is the best guess.
  const flag = response.headers.get(FALLBACK_HEADER);
  const fallbackUsed = flag !== null ? flag === "1" : model !== null && model !== GEMINI_MODEL;
  return { model, attempts, fallbackUsed };
}

/** Thrown by `readGeminiStream()` when a stream stalls or runs past the caller's deadline. */
export class GeminiStreamTimeout extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GeminiStreamTimeout";
  }
}

/**
 * Yields each parsed JSON chunk of a successful `streamGemini()` response (Server-Sent Events,
 * `data: {...}`). Each chunk has the shape of a generateContent response holding only that chunk's
 * new parts. Throws `GeminiStreamTimeout` if no data arrives for GEMINI_TIMEOUT_MS, or once
 * `deadline` passes, so a stalled stream can't hang the request until Vercel kills it.
 */
export async function* readGeminiStream(
  response: Response,
  options: { deadline?: number; signal?: AbortSignal } = {},
): AsyncGenerator<any> {
  if (!response.body) return;
  const deadline = options.deadline ?? Infinity;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  // Cancelling the reader makes a pending read() resolve as done, so the loop just ends.
  const onAbort = () => { reader.cancel().catch(() => {}); };
  options.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    for (;;) {
      if (options.signal?.aborted) return;
      const waitMs = Math.min(ATTEMPT_TIMEOUT_MS, deadline - Date.now());
      if (waitMs <= 0) throw new GeminiStreamTimeout("Gemini stream ran past its deadline");
      let timer: ReturnType<typeof setTimeout> | undefined;
      const stalled = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new GeminiStreamTimeout(`Gemini stream stalled for ${waitMs}ms`)), waitMs);
      });
      let result: ReadableStreamReadResult<Uint8Array>;
      try {
        result = await Promise.race([reader.read(), stalled]);
      } finally {
        clearTimeout(timer);
      }
      const { value, done } = result;
      if (value) buffer += decoder.decode(value, { stream: true });
      if (done) buffer += "\n\n";

      let match: RegExpMatchArray | null;
      while ((match = buffer.match(/\r?\n\r?\n/)) && match.index !== undefined) {
        const event = buffer.slice(0, match.index);
        buffer = buffer.slice(match.index + match[0].length);
        const data = event
          .split(/\r?\n/)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart())
          .join("\n");
        if (!data) continue;
        try {
          yield JSON.parse(data);
        } catch {
          console.error("Unparseable Gemini stream chunk:", data.slice(0, 200));
        }
      }
      if (done) return;
    }
  } finally {
    options.signal?.removeEventListener("abort", onAbort);
    // Stops the download if the caller gave up early (or a timeout fired); harmless once done.
    reader.cancel().catch(() => {});
  }
}

/** A fresh deadline for a caller that will make several `callGemini` calls in one request. */
export const geminiDeadline = () => Date.now() + TOTAL_BUDGET_MS;

/**
 * What an endpoint should send back when `callGemini` didn't succeed: overload/timeout/outage
 * becomes a 503 with a plain-words message and `code: "ai_busy"` the UI can show as-is; anything
 * else (a bad request, a bad key) stays a 502 since retrying won't help.
 */
export function geminiFailure(status: number): { status: number; body: { error: string; code: string } } {
  if (FALLBACK_STATUSES.has(status)) {
    return { status: 503, body: { error: AI_BUSY_MESSAGE, code: "ai_busy" } };
  }
  return { status: 502, body: { error: "The AI service couldn't handle this request.", code: "ai_error" } };
}
