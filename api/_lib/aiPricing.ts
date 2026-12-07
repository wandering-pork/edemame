// AI pricing table and cost estimate, used for the usage ledger (api/_lib/ledger.ts,
// `platform_events.cost_usd` / `pricing_version`) and the Visa Advisor's usage readout.
//
// Each row is keyed by the model id that actually answered (gemini.ts's `x-edamame-model`
// header). Prices are USD per million tokens. When Google changes a price, add the new numbers
// with a new `version` rather than editing history silently: `pricing_version` is stored on every
// ledger row so old costs can be recomputed.
//
// An unknown model costs `null`, not zero: a missing measurement must never look like a free call.

export interface ModelPricing {
  /** Non-cached input (prompt) tokens, USD per million. */
  inputPerM: number;
  /** Cached input tokens (Gemini implicit/explicit caching), USD per million. */
  cachedInputPerM: number;
  /** Output tokens, USD per million. Thinking tokens are billed at this rate too. */
  outputPerM: number;
  /** Stored on each ledger row as `pricing_version`. */
  version: string;
}

// Gemini 3.8 Flash and the 3.6 Flash fallback share prices. Google's introductory rate runs
// through 31 Dec 2026, then doubles from 1 Jan 2027. Figures from third-party price trackers and
// the Vertex AI pricing page's introductory-price note (checked 7 Dec 2026); confirm against
// https://ai.google.dev/pricing when that page lists them, and add a new dated row if they change.
// Cache storage fees (explicit caching only) are not modelled: we rely on implicit caching.
const GEMINI_FLASH_INTRO: Omit<ModelPricing, 'version'> = { inputPerM: 0.75, cachedInputPerM: 0.075, outputPerM: 3.75 };
const GEMINI_FLASH_2027: Omit<ModelPricing, 'version'> = { inputPerM: 1.5, cachedInputPerM: 0.15, outputPerM: 7.5 };

// Claude Haiku 5.5, for the model quality test (U.8; its adapter isn't registered in production).
// Anthropic's first-party rate for prompts up to 100K tokens: $0.10 input, $0.50 output, cache reads
// at 0.1x input. Prompts over 100K tokens cost $0.50 / $2.50 and cache writes 1.25x input; neither
// is modelled (our prompts stay well under 100K, and cache writes are priced as plain input). Source:
// Anthropic's model/pricing reference (claude-api skill, cached 3 Nov 2026), checked 7 Dec 2026;
// confirm on https://www.anthropic.com/pricing before relying on it.
const CLAUDE_HAIKU_5_5: Omit<ModelPricing, 'version'> = { inputPerM: 0.1, cachedInputPerM: 0.01, outputPerM: 0.5 };

// No OpenAI row: the model the eval compares (AI_EVAL_OPENAI_MODEL) and its price weren't confirmed
// when this was written, so its cost is null (the eval runner can take a price on the command line).

/** A price that applies from `from` (UTC date, inclusive) until the next row for the same model. */
interface DatedPricing extends ModelPricing {
  from: string;
}

const PRICE_HISTORY: Readonly<Record<string, readonly DatedPricing[]>> = {
  'gemini-3.8-flash': [
    { from: '2026-01-01', ...GEMINI_FLASH_INTRO, version: 'gemini-flash-2026-intro' },
    { from: '2027-01-01', ...GEMINI_FLASH_2027, version: 'gemini-flash-2027' },
  ],
  'gemini-3.6-flash': [
    { from: '2026-01-01', ...GEMINI_FLASH_INTRO, version: 'gemini-flash-2026-intro' },
    { from: '2027-01-01', ...GEMINI_FLASH_2027, version: 'gemini-flash-2027' },
  ],
  'claude-haiku-5-5': [
    { from: '2026-01-01', ...CLAUDE_HAIKU_5_5, version: 'claude-haiku-5-5-2026' },
  ],
};

/**
 * Token counts for one AI call. `null` means "not reported". `cachedTokens` is a SUBSET of
 * `inputTokens` (Gemini's `promptTokenCount` includes `cachedContentTokenCount`); `thinkingTokens`
 * are separate from `outputTokens` (Gemini's `candidatesTokenCount` excludes `thoughtsTokenCount`).
 */
export interface AiUsage {
  inputTokens: number | null;
  cachedTokens: number | null;
  outputTokens: number | null;
  thinkingTokens: number | null;
}

export interface CostEstimate {
  costUsd: number | null;
  pricingVersion: string | null;
}

const toCount = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : null;

/** Maps a Gemini `usageMetadata` object to `AiUsage`. Missing or absent fields become `null`. */
export function usageFromGemini(usageMetadata: unknown): AiUsage {
  const u = (usageMetadata && typeof usageMetadata === 'object' ? usageMetadata : {}) as Record<string, unknown>;
  return {
    inputTokens: toCount(u.promptTokenCount),
    cachedTokens: toCount(u.cachedContentTokenCount),
    outputTokens: toCount(u.candidatesTokenCount),
    thinkingTokens: toCount(u.thoughtsTokenCount),
  };
}

/** Looks a model up in the table, tolerating a `models/` prefix. */
export function pricingFor(model: string | null | undefined, at: Date = new Date()): ModelPricing | null {
  if (!model) return null;
  const id = model.trim().replace(/^models\//, '');
  const day = at.toISOString().slice(0, 10);
  const rows = PRICE_HISTORY[id];
  if (!rows) return null;
  let current: DatedPricing | null = null;
  for (const row of rows) if (row.from <= day) current = row;
  if (!current) return null;
  const { from: _from, ...pricing } = current;
  return pricing;
}

/**
 * Estimated USD cost of one call. Non-cached input at the input rate, cached input at the cached
 * rate, output and thinking at the output rate. Rounded to 6 decimals (the ledger's
 * `numeric(12,6)`). Returns `{ costUsd: null, pricingVersion: null }` for an unknown model, or when
 * neither input nor output tokens were reported.
 */
export function estimateCostUsd(
  model: string | null | undefined,
  usage: Partial<AiUsage> | null | undefined,
  at: Date = new Date(),
): CostEstimate {
  const pricing = pricingFor(model, at);
  if (!pricing || !usage) return { costUsd: null, pricingVersion: null };

  const input = toCount(usage.inputTokens);
  const output = toCount(usage.outputTokens);
  const thinking = toCount(usage.thinkingTokens);
  if (input === null && output === null && thinking === null) return { costUsd: null, pricingVersion: null };

  const inputTotal = input ?? 0;
  // Cached tokens are part of the input count; never bill more cached tokens than input.
  const cached = Math.min(toCount(usage.cachedTokens) ?? 0, inputTotal);
  const nonCached = inputTotal - cached;

  const cost =
    (nonCached * pricing.inputPerM +
      cached * pricing.cachedInputPerM +
      ((output ?? 0) + (thinking ?? 0)) * pricing.outputPerM) /
    1_000_000;

  return { costUsd: Math.round(cost * 1e6) / 1e6, pricingVersion: pricing.version };
}
