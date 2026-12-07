// The shared AI layer (Usage tracking U.7, docs/plans/usage-tracking-and-ai-costs.md). Every api/
// endpoint that calls a model goes through `generate()` / `stream()`, which:
//   1. pick the provider and model for the request's feature from `AI_MODEL_<FEATURE>` (e.g.
//      AI_MODEL_EDIE=gemini-3.8-flash), defaulting to Gemini's GEMINI_MODEL with
//      GEMINI_FALLBACK_MODEL as the fallback when unset;
//   2. call that provider's adapter (./gemini today; U.8 registers anthropic/openai);
//   3. record the call and its usage on the ledger (api/_lib/logAiCall.ts), per the request's `log`.
//
// Model per feature: AI_MODEL_EDIE, AI_MODEL_EDIE_SCOPE (Edie's topic check), AI_MODEL_ELIGIBILITY,
// AI_MODEL_TASK_PLAN, AI_MODEL_TASK_ADDITIONS, AI_MODEL_PASSPORT_SCAN. The provider is inferred from the model id
// prefix (gemini- → gemini, claude- → anthropic, gpt-/o<digit> → openai). A Gemini model named
// there still falls back to GEMINI_FALLBACK_MODEL (no fallback when they're the same). A model
// whose provider isn't registered is an `AiConfigError`, never a silent switch to another model.
import { AI_BUSY_MESSAGE, geminiDeadline, geminiFailure } from '../gemini';
import { trackAiCall, type AiCallTracker } from '../logAiCall';
import { geminiProvider } from './gemini';
import {
  AiConfigError,
  AiResponseError,
  type AiFeature,
  type AiLog,
  type AiModelChoice,
  type AiProvider,
  type AiRequest,
  type AiResult,
  type AiStream,
  type AiStreamEvent,
} from './types';

export * from './types';
export { AI_BUSY_MESSAGE, trackAiCall, type AiCallTracker };

const DEFAULT_PROVIDER = geminiProvider;
const providers = new Map<string, AiProvider>([[geminiProvider.id, geminiProvider]]);

/** Adds (or replaces) a provider adapter. For U.8's anthropic/openai adapters and tests. */
export function registerAiProvider(provider: AiProvider): void {
  providers.set(provider.id, provider);
}

/** Removes a provider (tests). The default Gemini provider can't be removed. */
export function unregisterAiProvider(id: string): void {
  if (id !== DEFAULT_PROVIDER.id) providers.delete(id);
}

/** Which provider serves a model id, by prefix; null if the prefix isn't recognised. */
export function inferProviderId(model: string): string | null {
  const id = model.trim().toLowerCase().replace(/^models\//, '');
  if (id.startsWith('gemini-')) return 'gemini';
  if (id.startsWith('claude-')) return 'anthropic';
  if (id.startsWith('gpt-') || /^o\d/.test(id)) return 'openai';
  return null;
}

/** The env var naming a feature's model, e.g. `task_plan` → `AI_MODEL_TASK_PLAN`. */
export const modelEnvVar = (feature: AiFeature) => `AI_MODEL_${feature.toUpperCase()}`;

/** The provider and model(s) a feature uses right now. Throws `AiConfigError` on a bad setting. */
export function resolveAiModel(feature: AiFeature): { provider: AiProvider; models: AiModelChoice } {
  const envVar = modelEnvVar(feature);
  const configured = process.env[envVar]?.trim();
  if (!configured) return { provider: DEFAULT_PROVIDER, models: DEFAULT_PROVIDER.defaultModels() };

  const providerId = inferProviderId(configured);
  if (!providerId) {
    throw new AiConfigError(`${envVar}=${configured}: can't tell which AI provider serves this model`);
  }
  const provider = providers.get(providerId);
  if (!provider) {
    throw new AiConfigError(`${envVar}=${configured}: the ${providerId} provider isn't available in this build`);
  }
  return { provider, models: provider.modelsFor(configured) };
}

/** Narrows a feature's models to the request's `modelRoute` (see `AiRequest.modelRoute`). Exported for tests. */
export function routeModels(models: AiModelChoice, route: AiRequest['modelRoute']): AiModelChoice {
  if (route === 'primary') return { primary: models.primary };
  if (route === 'fallback') return { primary: models.fallback || models.primary };
  return models;
}

/**
 * Whether the feature's provider is usable (setting valid, API key present). Endpoints check this
 * up front and answer 500 "API key not configured" otherwise; a bad setting is logged here.
 */
export function isAiConfigured(feature: AiFeature): boolean {
  try {
    return resolveAiModel(feature).provider.isConfigured();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return false;
  }
}

/** A fresh deadline for a request that will make several AI calls (Edie's tool loop). */
export const aiDeadline = geminiDeadline;

/**
 * What an endpoint sends back when a call didn't succeed: overload/timeout/outage (429, 5xx, a
 * retired model's 404) becomes a 503 with `code: "ai_busy"` and a message the UI shows as-is;
 * anything else (a bad request, a bad key) a 502, since retrying won't help.
 */
export const aiFailure = geminiFailure;

const isTracker = (log: AiLog): log is AiCallTracker =>
  !!log && typeof (log as AiCallTracker).finish === 'function';

/** The tracker for a request, and whether the layer owns it (and so must finish it). */
function trackerFor(req: AiRequest): { tracker: AiCallTracker | null; owned: boolean } {
  if (!req.log) return { tracker: null, owned: false };
  if (isTracker(req.log)) return { tracker: req.log, owned: false };
  return { tracker: trackAiCall(req.log.userId, req.feature, { caseId: req.log.caseId }), owned: true };
}

/**
 * One complete (non-streamed) model call. Resolves with `ok: false` on an HTTP failure (map it
 * with `aiFailure`); throws `AiConfigError` for a bad `AI_MODEL_<FEATURE>`, or `AiResponseError`
 * if a success body was unreadable. Logged per `req.log`.
 */
export async function generate(req: AiRequest): Promise<AiResult> {
  const { tracker, owned } = trackerFor(req);
  try {
    const { provider, models } = resolveAiModel(req.feature);
    const result = await provider.generate(req, routeModels(models, req.modelRoute));
    tracker?.addCall(result);
    if (result.usage) tracker?.setUsage(result.usage);
    if (owned) await tracker!.finish(result.ok);
    return result;
  } catch (error) {
    if (error instanceof AiResponseError) tracker?.addCall(error.call);
    if (owned) await tracker!.finish(false);
    throw error;
  }
}

/**
 * Starts a streamed model call. Resolves once a model has started answering (or none would:
 * `ok: false`, no events). Retries and the fallback only happen before that point. Usage seen in
 * the stream is recorded as it arrives, so a Stop still logs what was reported. With
 * `log: { userId }` the event is written when `events()` finishes (or immediately on failure).
 * So a caller using `log: { userId }` must always read `events()` to the end or stop it (break,
 * or call `return()`): a stream that's never read is never written to the ledger. Endpoints pass
 * their turn's tracker instead and finish it themselves, which doesn't have this catch.
 */
export async function stream(req: AiRequest): Promise<AiStream> {
  const { tracker, owned } = trackerFor(req);
  let started: AiStream;
  try {
    const { provider, models } = resolveAiModel(req.feature);
    started = await provider.stream(req, routeModels(models, req.modelRoute));
  } catch (error) {
    if (error instanceof AiResponseError) tracker?.addCall(error.call);
    if (owned) await tracker!.finish(false);
    throw error;
  }
  tracker?.addCall(started);
  if (!started.ok) {
    if (owned) await tracker!.finish(false);
    return started;
  }

  const inner = started.events;
  let consumed = false;
  async function* events(): AsyncGenerator<AiStreamEvent, void, undefined> {
    if (consumed) throw new Error('AiStream.events() can only be read once');
    consumed = true;
    let completed = false;
    try {
      for await (const event of inner()) {
        if (event.type === 'usage') tracker?.setUsage(event.usage);
        if (event.type === 'done') completed = true;
        yield event;
      }
    } finally {
      if (owned) await tracker!.finish(completed, req.signal?.aborted ? { aborted: true } : {});
    }
  }
  return { ...started, events };
}
