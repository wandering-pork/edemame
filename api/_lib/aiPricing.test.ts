import { describe, expect, it } from 'vitest';
import { estimateCostUsd, MODEL_PRICING, pricingFor, usageFromGemini } from './aiPricing';

const p = MODEL_PRICING['gemini-3.8-flash'];

describe('estimateCostUsd', () => {
  it('bills thinking tokens at the output rate', () => {
    const withThinking = estimateCostUsd('gemini-3.8-flash', {
      inputTokens: 0, cachedTokens: 0, outputTokens: 0, thinkingTokens: 1_000_000,
    });
    expect(withThinking.costUsd).toBeCloseTo(p.outputPerM, 6);
    const asOutput = estimateCostUsd('gemini-3.8-flash', {
      inputTokens: 0, cachedTokens: 0, outputTokens: 1_000_000, thinkingTokens: 0,
    });
    expect(withThinking.costUsd).toBe(asOutput.costUsd);
  });

  it('bills cached tokens at the cached rate and only the rest of the input at the input rate', () => {
    const { costUsd, pricingVersion } = estimateCostUsd('gemini-3.8-flash', {
      inputTokens: 1_000_000, cachedTokens: 400_000, outputTokens: 0, thinkingTokens: null,
    });
    expect(costUsd).toBeCloseTo(0.6 * p.inputPerM + 0.4 * p.cachedInputPerM, 6);
    expect(pricingVersion).toBe(p.version);
  });

  it('never bills more cached tokens than input tokens', () => {
    const { costUsd } = estimateCostUsd('gemini-3.8-flash', {
      inputTokens: 100, cachedTokens: 500, outputTokens: 0, thinkingTokens: 0,
    });
    expect(costUsd).toBeCloseTo((100 * p.cachedInputPerM) / 1_000_000, 6);
  });

  it('returns null cost and version for an unknown model, not zero', () => {
    expect(estimateCostUsd('some-other-model', { inputTokens: 10, cachedTokens: 0, outputTokens: 10, thinkingTokens: 0 }))
      .toEqual({ costUsd: null, pricingVersion: null });
    expect(estimateCostUsd(null, { inputTokens: 10, cachedTokens: 0, outputTokens: 10, thinkingTokens: 0 }))
      .toEqual({ costUsd: null, pricingVersion: null });
  });

  it('returns null when no tokens were reported', () => {
    expect(estimateCostUsd('gemini-3.8-flash', usageFromGemini(undefined))).toEqual({ costUsd: null, pricingVersion: null });
  });

  it('accepts a models/ prefix and has a row for the fallback model', () => {
    expect(pricingFor('models/gemini-3.8-flash')).toBe(p);
    expect(pricingFor('gemini-3.6-flash')).not.toBeNull();
  });
});

describe('usageFromGemini', () => {
  it('maps Gemini usageMetadata fields', () => {
    expect(usageFromGemini({
      promptTokenCount: 1200, cachedContentTokenCount: 1000, candidatesTokenCount: 50, thoughtsTokenCount: 30, totalTokenCount: 1280,
    })).toEqual({ inputTokens: 1200, cachedTokens: 1000, outputTokens: 50, thinkingTokens: 30 });
  });

  it('leaves missing fields null', () => {
    expect(usageFromGemini({ promptTokenCount: 5 })).toEqual({
      inputTokens: 5, cachedTokens: null, outputTokens: null, thinkingTokens: null,
    });
  });
});
