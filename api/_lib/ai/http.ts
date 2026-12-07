// Small fetch transport for the evaluation-only provider adapters (./anthropic, ./openai; Usage
// tracking U.8). Gemini keeps its own, richer transport (api/_lib/gemini.ts). Plain fetch, no SDKs:
// the root-level api/ functions have no node_modules of their own.
import { AiStreamTimeout } from './types';

/** Per-attempt time limit until response headers arrive (a stream's body has its own idle limit). */
const ATTEMPT_TIMEOUT_MS = 60_000;
/** Total budget when the request carries no `deadline`. */
const DEFAULT_BUDGET_MS = 120_000;
/** A stream that sends nothing for this long is treated as stalled. */
const STREAM_IDLE_MS = 45_000;
const MAX_ATTEMPTS = 3;
const BACKOFF_MS = 1_000;
/** Worth retrying: rate limited, overloaded (Anthropic's 529) or a passing server error. */
const RETRY_STATUSES = new Set([408, 429, 500, 502, 503, 504, 529]);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface PostResult {
  /** The last response; a synthetic one (504 timeout, 499 cancelled, 503 network) if none came back. */
  response: Response;
  attempts: number;
}

function synthetic(status: number, message: string): Response {
  return new Response(JSON.stringify({ error: { message } }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * POSTs JSON, retrying overload/server errors and network failures (up to 3 attempts, 1s/2s
 * backoff) within the deadline. Never throws: a failure is a non-ok `response`.
 */
export async function postJson(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  opts: { deadline?: number; signal?: AbortSignal } = {},
): Promise<PostResult> {
  const deadline = opts.deadline ?? Date.now() + DEFAULT_BUDGET_MS;
  let last: Response = synthetic(503, 'No attempt made');
  let attempts = 0;
  for (let i = 0; i < MAX_ATTEMPTS; i++) {
    if (opts.signal?.aborted) return { response: synthetic(499, 'Cancelled'), attempts };
    const remaining = deadline - Date.now();
    if (remaining <= 0) return { response: synthetic(504, 'Deadline passed'), attempts };

    attempts++;
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, Math.min(ATTEMPT_TIMEOUT_MS, remaining));
    try {
      last = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (error) {
      if (opts.signal?.aborted) return { response: synthetic(499, 'Cancelled'), attempts };
      last = timedOut ? synthetic(504, 'Timed out') : synthetic(503, `Network error: ${String(error)}`);
    } finally {
      // Headers are in (or it failed): the body, streamed or not, is no longer under this timer.
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
    }

    if (last.ok || !RETRY_STATUSES.has(last.status)) return { response: last, attempts };
    if (i < MAX_ATTEMPTS - 1) {
      await last.body?.cancel().catch(() => {});
      const wait = BACKOFF_MS * 2 ** i;
      if (Date.now() + wait >= deadline) break;
      await sleep(wait);
    }
  }
  return { response: last, attempts };
}

/** One Server-Sent Event: its `event:` name (if any) and its `data:` parsed as JSON. */
export interface SseEvent {
  event: string | null;
  data: any;
}

/**
 * Yields each event of an SSE response. `data: [DONE]` (OpenAI's terminator) ends the stream.
 * Throws `AiStreamTimeout` if nothing arrives for 45s or the deadline passes; ends quietly when
 * `signal` aborts.
 */
export async function* readSse(
  response: Response,
  opts: { deadline?: number; signal?: AbortSignal; label: string },
): AsyncGenerator<SseEvent> {
  if (!response.body) return;
  const deadline = opts.deadline ?? Infinity;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const onAbort = () => { reader.cancel().catch(() => {}); };
  opts.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    for (;;) {
      if (opts.signal?.aborted) return;
      const waitMs = Math.min(STREAM_IDLE_MS, deadline - Date.now());
      if (waitMs <= 0) throw new AiStreamTimeout(`${opts.label} stream ran past its deadline`);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const stalled = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new AiStreamTimeout(`${opts.label} stream stalled for ${waitMs}ms`)), waitMs);
      });
      let result: ReadableStreamReadResult<Uint8Array>;
      try {
        result = await Promise.race([reader.read(), stalled]);
      } finally {
        clearTimeout(timer);
      }
      const { value, done } = result;
      if (value) buffer += decoder.decode(value, { stream: true });
      if (done) buffer += '\n\n';

      let match: RegExpMatchArray | null;
      while ((match = buffer.match(/\r?\n\r?\n/)) && match.index !== undefined) {
        const raw = buffer.slice(0, match.index);
        buffer = buffer.slice(match.index + match[0].length);
        let event: string | null = null;
        const dataLines: string[] = [];
        for (const line of raw.split(/\r?\n/)) {
          if (line.startsWith('event:')) event = line.slice(6).trim();
          else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
        }
        const data = dataLines.join('\n');
        if (!data) continue;
        if (data === '[DONE]') return;
        try {
          yield { event, data: JSON.parse(data) };
        } catch {
          console.error(`Unparseable ${opts.label} stream event:`, data.slice(0, 200));
        }
      }
      if (done) return;
    }
  } finally {
    opts.signal?.removeEventListener('abort', onAbort);
    reader.cancel().catch(() => {});
  }
}

/** Parses JSON reply text for a request that asked for a schema; null otherwise or if it doesn't parse. */
export function parseJsonReply(jsonSchema: unknown, text: string): unknown {
  if (!jsonSchema) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * Structured output on Anthropic and OpenAI wants an object at the root and
 * `additionalProperties: false` on every object. Returns the schema to send, plus `wrapped` when a
 * non-object root (task_plan's top-level array) was put under `{ items: ... }` and has to be
 * unwrapped from the reply. `description`, `enum` and `required` pass through unchanged.
 */
export function toStrictJsonSchema(schema: Record<string, unknown>): { schema: Record<string, unknown>; wrapped: boolean } {
  const close = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(close);
    if (!node || typeof node !== 'object') return node;
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node)) {
      if (key === 'properties' && value && typeof value === 'object') {
        out[key] = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, close(v)]));
      } else if (key === 'items' || key === 'anyOf' || key === 'allOf') out[key] = close(value);
      else out[key] = value;
    }
    if (out.type === 'object' && !('additionalProperties' in out)) out.additionalProperties = false;
    return out;
  };
  if (schema.type === 'object') return { schema: close(schema) as Record<string, unknown>, wrapped: false };
  return {
    schema: {
      type: 'object',
      properties: { items: close(schema) },
      required: ['items'],
      additionalProperties: false,
    },
    wrapped: true,
  };
}

/** Undoes `toStrictJsonSchema`'s wrapping on reply text: `{"items": X}` becomes `X`'s JSON. */
export function unwrapJsonText(text: string): string {
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && 'items' in parsed) return JSON.stringify(parsed.items);
  } catch {
    // Not JSON: leave it for the caller's own parsing to reject.
  }
  return text;
}

/** For a `tool` message's result without an id: the id of the matching earlier call, by name, in order. */
export class ToolCallIds {
  private pending: Array<{ id: string; name: string }> = [];
  record(id: string | undefined, name: string) {
    if (id) this.pending.push({ id, name });
  }
  take(id: string | undefined, name: string): string {
    if (id) {
      this.pending = this.pending.filter((p) => p.id !== id);
      return id;
    }
    const i = this.pending.findIndex((p) => p.name === name);
    if (i === -1) return `call_${name}`;
    return this.pending.splice(i, 1)[0].id;
  }
}
