// Provider-neutral request/result shapes for the shared AI layer (Usage tracking U.7,
// docs/plans/usage-tracking-and-ai-costs.md). Endpoints build an `AiRequest`, call `generate()` or
// `stream()` from ./index, and never see a provider's wire format. Each provider adapter (./gemini
// today; anthropic/openai in U.8) translates to and from these shapes.
import type { AiUsage } from '../aiPricing';
import type { AiFeature } from '../ledger';
import type { AiCallTracker } from '../logAiCall';

export type { AiFeature, AiUsage };

/**
 * Opaque, provider-specific data carried on a part so it can be sent back to the same provider
 * unchanged, keyed by provider id. Gemini's adapter stores the raw part here, which keeps a
 * function call's `thoughtSignature` (Gemini 3 rejects a follow-up turn without it).
 */
export type AiProviderData = Partial<Record<string, unknown>>;

export type AiPart =
  | { type: 'text'; text: string; providerData?: AiProviderData }
  /** Base64 image bytes. */
  | { type: 'image'; mimeType: string; data: string }
  | { type: 'tool_call'; call: AiToolCall; providerData?: AiProviderData }
  /** The result of a tool call, sent back to the model in a `tool` message. */
  | { type: 'tool_result'; id?: string; name: string; result: unknown };

export interface AiMessage {
  /** `assistant` = the model's own earlier turns; `tool` = tool results. */
  role: 'user' | 'assistant' | 'tool';
  parts: AiPart[];
}

export interface AiToolCall {
  /** Provider call id, where the provider has one (Gemini doesn't). */
  id?: string;
  name: string;
  args: Record<string, any>;
}

export interface AiTool {
  name: string;
  description: string;
  /** JSON Schema (lower-case types, e.g. `{ type: 'object', properties: {...} }`). */
  parameters: Record<string, unknown>;
}

/**
 * Ledger logging for a request (api/_lib/logAiCall.ts):
 * - `{ userId }`: this call is one `ai_call` event, written (awaited, capped at 1.5s) before
 *   `generate()` resolves, or when a `stream()`'s events end. `ok` = the provider answered.
 * - an `AiCallTracker` from `trackAiCall()`: the call and its usage are recorded on it, but the
 *   caller finishes it, so several calls (Edie's tool loop) are one event and `ok` can mean "a
 *   usable answer". Never finished by the layer, so nothing is logged twice.
 * - `null`: not logged (scripts and tests only; every endpoint logs).
 */
export type AiLog = { userId: string; caseId?: string } | AiCallTracker | null;

export interface AiRequest {
  /** Picks the model (`AI_MODEL_<FEATURE>`) and labels the ledger event. */
  feature: AiFeature;
  /** System instruction. Omitted entirely when not given. */
  system?: string;
  messages: AiMessage[];
  /** Appended to the last user message, after its other parts. */
  images?: Array<{ mimeType: string; data: string }>;
  /** Asks for JSON matching this schema; the result's `json` is the parsed reply. */
  jsonSchema?: Record<string, unknown>;
  tools?: AiTool[];
  /** Counts thinking tokens too on Gemini, so set it with room to spare. */
  maxOutputTokens?: number;
  /** Cancels everything, e.g. when the person clicked Stop. */
  signal?: AbortSignal;
  /** Epoch ms. One shared deadline across several calls in one request (see `aiDeadline()`). */
  deadline?: number;
  /**
   * Which of the feature's models to ask. Default: the primary, falling back to the fallback model
   * when it's overloaded or unavailable. `'primary'`: the primary only, no fallback. `'fallback'`:
   * the fallback only (the primary when there's no separate fallback). Edie's topic check
   * (api/_lib/edieScope.ts) uses these to run its own short primary-then-fallback sequence.
   */
  modelRoute?: 'primary' | 'fallback';
  log: AiLog;
}

/** Token counts; `null` = not reported. `totalTokens` is the provider's own total where given. */
export interface AiResultUsage extends AiUsage {
  totalTokens: number | null;
}

export interface AiResult {
  ok: boolean;
  /** The provider's final HTTP status (or a synthetic one: 504 timeout, 499 cancelled, 503 network). Map a failure with `aiFailure(status)`. */
  status: number;
  /** All reply text, thought summaries excluded. Empty on failure. */
  text: string;
  /** With `jsonSchema`: the parsed reply, or null if it didn't parse. Always null without one. */
  json: unknown;
  toolCalls: AiToolCall[];
  /** The reply as an `assistant` message's parts, to send back verbatim on the next turn. */
  parts: AiPart[];
  /** Null when the provider reported none. */
  usage: AiResultUsage | null;
  /** The model that answered (primary or fallback); null if unknown. */
  model: string | null;
  /** HTTP requests sent, retries and fallback included. */
  attempts: number;
  fallbackUsed: boolean;
}

export type AiStreamEvent =
  | { type: 'text'; text: string }
  | { type: 'tool_call'; call: AiToolCall }
  /** The running usage so far (providers repeat it; the latest replaces earlier ones). */
  | { type: 'usage'; usage: AiResultUsage }
  /** Last event of a stream that ran to the end: the whole reply, as from `generate()`. */
  | { type: 'done'; result: AiResult };

export interface AiStream {
  /** False when no model would start answering; `events()` then yields nothing. */
  ok: boolean;
  status: number;
  model: string | null;
  attempts: number;
  fallbackUsed: boolean;
  /**
   * The reply as it's written. Call once. Ends early (no `done`) if `signal` aborts; throws
   * `AiStreamTimeout` if the stream stalls or passes its deadline.
   */
  events(): AsyncGenerator<AiStreamEvent, void, undefined>;
}

/** Thrown from `AiStream.events()` when a stream stalls or runs past its deadline. */
export class AiStreamTimeout extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AiStreamTimeout';
  }
}

/** `AI_MODEL_<FEATURE>` names a model no registered provider can serve, or its key is missing. */
export class AiConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AiConfigError';
  }
}

/** Thrown by an adapter when a successful call's body couldn't be read; carries the call info for the ledger. */
export class AiResponseError extends Error {
  constructor(message: string, public readonly call: { model: string | null; attempts: number; fallbackUsed: boolean }) {
    super(message);
    this.name = 'AiResponseError';
  }
}

/** Which model(s) to ask, as chosen by ./index for a feature. */
export interface AiModelChoice {
  primary: string;
  /** Tried when the primary is overloaded, slow, unavailable or retired. */
  fallback?: string;
}

/** A provider adapter. U.8's anthropic/openai adapters implement this and `registerAiProvider()` them. */
export interface AiProvider {
  /** e.g. 'gemini'; matched against the provider inferred from a model id. */
  id: string;
  /** API key (etc.) present. */
  isConfigured(): boolean;
  /** Models when `AI_MODEL_<FEATURE>` is unset. Only the default provider is ever asked. */
  defaultModels(): AiModelChoice;
  /** Models when `AI_MODEL_<FEATURE>` names one of this provider's models. */
  modelsFor(model: string): AiModelChoice;
  /** Never throws for an HTTP failure (returns `ok: false`); may throw `AiResponseError`. */
  generate(req: AiRequest, models: AiModelChoice): Promise<AiResult>;
  stream(req: AiRequest, models: AiModelChoice): Promise<AiStream>;
}
