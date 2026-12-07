import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { estimateCostUsd } from './aiPricing';
import { ATTEMPTS_HEADER, MODEL_HEADER } from './gemini';
import type { LedgerEventInput } from './ledger';
import { sumUsage, trackAiCall, type AiCallLogDeps } from './logAiCall';

const USER = '11111111-1111-1111-1111-111111111111';
const FIRM = '22222222-2222-2222-2222-222222222222';

function geminiResponse(model: string | null, attempts: number, status = 200): Response {
  const headers = new Headers();
  if (model) headers.set(MODEL_HEADER, model);
  headers.set(ATTEMPTS_HEADER, String(attempts));
  return new Response('{}', { status, headers });
}

function deps() {
  const record = vi.fn(async (_evt: LedgerEventInput) => true);
  const context = vi.fn(async (_userId: string) => ({ storageMode: 'cloud' as const, firmId: FIRM }));
  return { record, context };
}

let errorSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  errorSpy.mockRestore();
  vi.useRealTimers();
});

describe('sumUsage', () => {
  it('adds field by field and keeps unreported fields null', () => {
    expect(sumUsage([
      { inputTokens: 100, cachedTokens: null, outputTokens: 10, thinkingTokens: null },
      null,
      { inputTokens: 50, cachedTokens: 40, outputTokens: null, thinkingTokens: null },
    ])).toEqual({ inputTokens: 150, cachedTokens: 40, outputTokens: 10, thinkingTokens: null });
    expect(sumUsage([])).toEqual({ inputTokens: null, cachedTokens: null, outputTokens: null, thinkingTokens: null });
  });
});

describe('trackAiCall', () => {
  it('records one ai_call with model, tokens, cost and account context from the session', async () => {
    const d = deps();
    const call = trackAiCall(USER, 'eligibility', {}, d);
    call.addCall(geminiResponse('gemini-3.8-flash', 1));
    call.setUsage({ promptTokenCount: 1000, cachedContentTokenCount: 200, candidatesTokenCount: 300, thoughtsTokenCount: 50 });
    await call.finish(true);

    expect(d.context).toHaveBeenCalledWith(USER);
    expect(d.record).toHaveBeenCalledTimes(1);
    const usage = { inputTokens: 1000, cachedTokens: 200, outputTokens: 300, thinkingTokens: 50 };
    const expected = estimateCostUsd('gemini-3.8-flash', usage);
    expect(d.record.mock.calls[0][0]).toEqual({
      type: 'ai_call',
      userId: USER,
      storageMode: 'cloud',
      firmId: FIRM,
      feature: 'eligibility',
      model: 'gemini-3.8-flash',
      ...usage,
      costUsd: expected.costUsd,
      pricingVersion: expected.pricingVersion,
      ok: true,
      metadata: { attempts: 1, fallbackUsed: false },
    });
  });

  it('sums usage and attempts across calls, pricing each against its own model', async () => {
    const d = deps();
    const call = trackAiCall(USER, 'edie', { includeTurns: true }, d);
    call.addCall(geminiResponse('gemini-3.8-flash', 1));
    // A stream repeats a running usage; only the last value for the call counts.
    call.setUsage({ promptTokenCount: 10, candidatesTokenCount: 1 });
    call.setUsage({ promptTokenCount: 100, candidatesTokenCount: 20 });
    call.addCall(geminiResponse('gemini-3.6-flash', 2));
    call.setUsage({ promptTokenCount: 200, candidatesTokenCount: 30 });
    await call.finish(true);

    const evt = d.record.mock.calls[0][0];
    expect(evt.model).toBe('gemini-3.6-flash');
    expect(evt.inputTokens).toBe(300);
    expect(evt.outputTokens).toBe(50);
    expect(evt.metadata).toEqual({ attempts: 3, fallbackUsed: true, turns: 2 });
    const a = estimateCostUsd('gemini-3.8-flash', { inputTokens: 100, outputTokens: 20 }).costUsd!;
    const b = estimateCostUsd('gemini-3.6-flash', { inputTokens: 200, outputTokens: 30 }).costUsd!;
    expect(evt.costUsd).toBeCloseTo(a + b, 6);
  });

  it('logs a failed call as ok:false with null tokens and null cost', async () => {
    const d = deps();
    const call = trackAiCall(USER, 'task_plan', {}, d);
    call.addCall(geminiResponse('gemini-3.8-flash', 2, 503));
    await call.finish(false);
    const evt = d.record.mock.calls[0][0];
    expect(evt).toMatchObject({ ok: false, model: 'gemini-3.8-flash', inputTokens: null, outputTokens: null, costUsd: null, pricingVersion: null });
    expect(evt.metadata).toEqual({ attempts: 2, fallbackUsed: false });
  });

  it('cost is null when a model with tokens has no price; model is null without the header', async () => {
    const d = deps();
    const call = trackAiCall(USER, 'passport_scan', {}, d);
    call.addCall(new Response('{}'));
    call.setUsage({ promptTokenCount: 500, candidatesTokenCount: 5 });
    await call.finish(true);
    expect(d.record.mock.calls[0][0]).toMatchObject({ model: null, inputTokens: 500, costUsd: null, pricingVersion: null });
  });

  it('marks an aborted request and adds caseId only when given', async () => {
    const d = deps();
    const call = trackAiCall(USER, 'edie', { includeTurns: true, caseId: 'case-1' }, d);
    await call.finish(false, { aborted: true });
    expect(d.record.mock.calls[0][0].metadata).toEqual({ attempts: 0, fallbackUsed: false, turns: 0, aborted: true, caseId: 'case-1' });
  });

  it('writes only once, however often finish is called', async () => {
    const d = deps();
    const call = trackAiCall(USER, 'eligibility', {}, d);
    call.addCall(geminiResponse('gemini-3.8-flash', 1));
    const first = call.finish(true);
    expect(call.finish(false)).toBe(first);
    await first;
    await call.finish(false);
    expect(d.record).toHaveBeenCalledTimes(1);
    expect(d.record.mock.calls[0][0].ok).toBe(true);
  });

  it('never throws when the ledger or the profile lookup fails', async () => {
    const failingRecord = trackAiCall(USER, 'eligibility', {}, { ...deps(), record: async () => { throw new Error('db down'); } });
    await expect(failingRecord.finish(true)).resolves.toBeUndefined();
    const failingContext = trackAiCall(USER, 'eligibility', {}, { ...deps(), context: async () => { throw new Error('nope'); } });
    await expect(failingContext.finish(true)).resolves.toBeUndefined();
  });

  it('stops waiting for a hung write after the timeout', async () => {
    vi.useFakeTimers();
    const record = vi.fn(() => new Promise<boolean>(() => {}));
    const hung: AiCallLogDeps = { ...deps(), record, timeoutMs: 1000 };
    const call = trackAiCall(USER, 'eligibility', {}, hung);
    let done = false;
    const finishing = call.finish(true).then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await finishing;
    expect(done).toBe(true);
  });
});
