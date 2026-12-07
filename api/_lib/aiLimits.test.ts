import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AI_DISABLED_MESSAGE, AI_LIMITS, EDIE_DISABLED_MESSAGE, FIRM_DAILY_TOKEN_BUDGET,
  aiKillSwitch, beginAiTurn, formatRetryAfter, limitMessage, sendAiTurnRefusal, type AiLimitDeps,
} from './aiLimits';
import type { LedgerEventInput } from './ledger';

const USER = '11111111-1111-1111-1111-111111111111';
const AUTH = { userId: USER, accessToken: 'user-access-token' };
const URL_ = 'https://sb.test';
const ANON = 'anon-key';

type Call = { url: string; init: RequestInit; body: any };

/** A fake fetch answering ai_begin_turn / ai_finish_turn with the given handlers. */
function fakeFetch(handlers: { begin?: () => Response | Promise<Response>; finish?: () => Response | Promise<Response> }) {
  const calls: Call[] = [];
  const fn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    calls.push({ url: u, init: init ?? {}, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (u.endsWith('/rpc/ai_begin_turn')) return (handlers.begin ?? (() => json(200, allowed())))();
    if (u.endsWith('/rpc/ai_finish_turn')) return (handlers.finish ?? (() => json(200, true)))();
    throw new Error(`unexpected fetch ${u}`);
  });
  return { fn: fn as unknown as typeof fetch, calls };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const allowed = () => ({ allowed: true, reason: null, retry_after_seconds: null, turn_id: 'turn-1', finish_key: 'key-1' });

function deps(f: ReturnType<typeof fakeFetch>): AiLimitDeps & { record: ReturnType<typeof vi.fn> } {
  const record = vi.fn(async (_e: LedgerEventInput) => true);
  return {
    fetch: f.fn,
    supabaseUrl: URL_,
    anonKey: ANON,
    ledger: { record, context: async () => ({ storageMode: 'cloud' as const, firmId: null }) },
    record,
  };
}

let errorSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  errorSpy.mockRestore();
  vi.unstubAllEnvs();
});

describe('limit mirrors', () => {
  it('match the plan (Decision 2) and the ai_limits seed', () => {
    expect(AI_LIMITS.edie).toEqual({ perHour: 40, perDay: 200 });
    expect(AI_LIMITS.eligibility).toEqual({ perHour: 20, perDay: 60 });
    expect(AI_LIMITS.task_plan).toEqual({ perHour: 20, perDay: 100 });
    expect(AI_LIMITS.passport_scan).toEqual({ perHour: 20, perDay: 100 });
    expect(FIRM_DAILY_TOKEN_BUDGET).toBe(2_000_000);
  });
});

describe('formatRetryAfter / limitMessage', () => {
  it('rounds up to whole minutes, never zero, and switches to hours past 90 minutes', () => {
    expect(formatRetryAfter(0)).toBe('1 minute');
    expect(formatRetryAfter(59)).toBe('1 minute');
    expect(formatRetryAfter(61)).toBe('2 minutes');
    expect(formatRetryAfter(12 * 60)).toBe('12 minutes');
    expect(formatRetryAfter(90 * 60)).toBe('90 minutes');
    expect(formatRetryAfter(3 * 3600 - 30)).toBe('about 3 hours');
  });

  it('words each reason plainly', () => {
    expect(limitMessage('edie', 'hour_limit', 700)).toBe("You've reached Edie's hourly limit. Try again in 12 minutes.");
    expect(limitMessage('edie', 'day_limit', 3 * 3600)).toBe("You've reached Edie's daily limit. Try again in about 3 hours.");
    expect(limitMessage('eligibility', 'hour_limit', 60)).toBe("You've reached the hourly limit for eligibility checks. Try again in 1 minute.");
    expect(limitMessage('task_plan', 'day_limit', 120)).toBe("You've reached the daily limit for AI task plans. Try again in 2 minutes.");
    expect(limitMessage('passport_scan', 'hour_limit', 60)).toContain('passport scans');
    expect(limitMessage('eligibility', 'firm_budget', 5 * 3600)).toBe('Your firm has used its AI allowance for today. Try again in about 5 hours.');
    // E3 refusal cooldown (15 minutes after the fifth off-topic message in an hour).
    expect(limitMessage('edie', 'cooldown', 15 * 60)).toBe("You've asked several questions Edie can't help with. Try again in 15 minutes.");
    expect(limitMessage('edie', 'cooldown', 61)).toBe("You've asked several questions Edie can't help with. Try again in 2 minutes.");
  });
});

describe('aiKillSwitch', () => {
  it('is on unless set to "false"', () => {
    expect(aiKillSwitch('edie')).toBeNull();
    vi.stubEnv('AI_ENABLED', 'true');
    vi.stubEnv('EDIE_ENABLED', '');
    expect(aiKillSwitch('edie')).toBeNull();
  });

  it('AI_ENABLED=false turns every endpoint off with a 503', () => {
    vi.stubEnv('AI_ENABLED', 'false');
    for (const e of ['edie', 'eligibility', 'task_plan', 'passport_scan'] as const) {
      expect(aiKillSwitch(e)).toEqual({ ok: false, status: 503, body: { error: AI_DISABLED_MESSAGE, code: 'ai_disabled' } });
    }
  });

  it('EDIE_ENABLED=false turns off Edie only', () => {
    vi.stubEnv('EDIE_ENABLED', 'FALSE');
    expect(aiKillSwitch('edie')).toEqual({ ok: false, status: 503, body: { error: EDIE_DISABLED_MESSAGE, code: 'ai_disabled' } });
    expect(aiKillSwitch('eligibility')).toBeNull();
  });
});

describe('beginAiTurn', () => {
  it('allowed: calls ai_begin_turn as the user (anon key + their token, never the service role) and proceeds', async () => {
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-role-secret');
    const f = fakeFetch({});
    const begun = await beginAiTurn(AUTH, 'edie', { feature: 'edie' }, deps(f));

    expect(begun.ok).toBe(true);
    if (!begun.ok) return;
    expect(begun.turn.turnId).toBe('turn-1');
    expect(f.calls).toHaveLength(1);
    const [call] = f.calls;
    expect(call.url).toBe(`${URL_}/rest/v1/rpc/ai_begin_turn`);
    expect(call.body).toEqual({ endpoint: 'edie' });
    const headers = call.init.headers as Record<string, string>;
    expect(headers.apikey).toBe(ANON);
    expect(headers.Authorization).toBe('Bearer user-access-token');
    expect(JSON.stringify(headers)).not.toContain('service-role-secret');
  });

  it('refused: maps to a 429 with Retry-After seconds and the plain message, and starts no tracking', async () => {
    const f = fakeFetch({ begin: () => json(200, { allowed: false, reason: 'hour_limit', retry_after_seconds: 700, turn_id: null, finish_key: null }) });
    const d = deps(f);
    const begun = await beginAiTurn(AUTH, 'edie', { feature: 'edie' }, d);

    expect(begun).toEqual({
      ok: false,
      status: 429,
      retryAfterSeconds: 700,
      body: {
        error: "You've reached Edie's hourly limit. Try again in 12 minutes.",
        code: 'ai_limit',
        reason: 'hour_limit',
        retryAfterSeconds: 700,
      },
    });
    expect(d.record).not.toHaveBeenCalled();
  });

  it('firm budget refusal says so', async () => {
    const f = fakeFetch({ begin: () => json(200, { allowed: false, reason: 'firm_budget', retry_after_seconds: 7200 }) });
    const begun = await beginAiTurn(AUTH, 'eligibility', { feature: 'eligibility' }, deps(f));
    expect(begun.ok).toBe(false);
    if (begun.ok) return;
    expect(begun.body.error).toBe('Your firm has used its AI allowance for today. Try again in about 2 hours.');
    expect(begun.body.reason).toBe('firm_budget');
  });

  it('kill switch wins before any RPC call', async () => {
    vi.stubEnv('AI_ENABLED', 'false');
    const f = fakeFetch({});
    const begun = await beginAiTurn(AUTH, 'task_plan', { feature: 'task_additions' }, deps(f));
    expect(begun.ok).toBe(false);
    if (!begun.ok) expect(begun.status).toBe(503);
    expect(f.calls).toHaveLength(0);
  });

  it.each([
    ['an HTTP error (migration not applied)', () => json(404, { message: 'Could not find the function public.ai_begin_turn' })],
    ['a network failure', () => { throw new TypeError('fetch failed'); }],
    ['an unexpected body', () => json(200, { nope: true })],
  ])('fails open on %s: proceeds unlimited, logs, and finish skips the limiter', async (_label, begin) => {
    const f = fakeFetch({ begin: begin as () => Response });
    const d = deps(f);
    const begun = await beginAiTurn(AUTH, 'passport_scan', { feature: 'passport_scan' }, d);

    expect(begun.ok).toBe(true);
    if (!begun.ok) return;
    expect(begun.turn.turnId).toBeNull();
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('ai_begin_turn failed, allowing the request unlimited'), expect.anything());

    await begun.turn.finish(true);
    expect(f.calls.filter(c => c.url.endsWith('ai_finish_turn'))).toHaveLength(0);
    expect(d.record).toHaveBeenCalledTimes(1); // the ledger still records it
  });

  it('fails open when the RPC hangs past the timeout', async () => {
    const f = fakeFetch({});
    const hanging = vi.fn((_url: unknown, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
    }));
    const begun = await beginAiTurn(AUTH, 'edie', { feature: 'edie' }, { ...deps(f), fetch: hanging as unknown as typeof fetch, timeoutMs: 20 });
    expect(begun.ok).toBe(true);
  });

  it('finish: completes the row with summed tokens (thinking counted as output) and the outcome, and writes the ledger once', async () => {
    const f = fakeFetch({});
    const d = deps(f);
    const begun = await beginAiTurn(AUTH, 'edie', { feature: 'edie', includeTurns: true }, d);
    if (!begun.ok) throw new Error('expected allowed');
    const { tracker } = begun.turn;
    tracker.addCall({ model: 'gemini-3.8-flash', attempts: 1, fallbackUsed: false });
    tracker.setUsage({ inputTokens: 1000, cachedTokens: 800, outputTokens: 50, thinkingTokens: 20 });
    tracker.addCall({ model: 'gemini-3.8-flash', attempts: 1, fallbackUsed: false });
    tracker.setUsage({ inputTokens: 500, cachedTokens: null, outputTokens: 30, thinkingTokens: null });

    await Promise.all([begun.turn.finish(true), begun.turn.finish(false)]);

    const finishes = f.calls.filter(c => c.url.endsWith('/rpc/ai_finish_turn'));
    expect(finishes).toHaveLength(1);
    expect(finishes[0].body).toEqual({
      turn_id: 'turn-1', finish_key: 'key-1', prompt_tokens: 1500, candidates_tokens: 100, outcome: 'answered',
    });
    expect((finishes[0].init.headers as Record<string, string>).Authorization).toBe('Bearer user-access-token');
    expect(d.record).toHaveBeenCalledTimes(1);
    expect(d.record.mock.calls[0][0]).toMatchObject({ type: 'ai_call', feature: 'edie', ok: true, inputTokens: 1500 });
  });

  it.each([
    [false, {}, 'error'],
    [false, { aborted: true }, 'stopped'],
    [true, { outcome: 'refused_scope' as const }, 'refused_scope'],
  ])('finish(%s, %o) records outcome %s', async (ok, options, outcome) => {
    const f = fakeFetch({});
    const d = deps(f);
    const begun = await beginAiTurn(AUTH, 'eligibility', { feature: 'eligibility' }, d);
    if (!begun.ok) throw new Error('expected allowed');
    await begun.turn.finish(ok, options);
    const finish = f.calls.find(c => c.url.endsWith('/rpc/ai_finish_turn'));
    expect(finish?.body).toMatchObject({ outcome, prompt_tokens: 0, candidates_tokens: 0 });
    if ('aborted' in options) expect(d.record.mock.calls[0][0].metadata).toMatchObject({ aborted: true });
  });

  it('a failing ai_finish_turn never throws', async () => {
    const f = fakeFetch({ finish: () => json(500, { message: 'boom' }) });
    const begun = await beginAiTurn(AUTH, 'edie', { feature: 'edie' }, deps(f));
    if (!begun.ok) throw new Error('expected allowed');
    await expect(begun.turn.finish(true)).resolves.toBeUndefined();
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('ai_finish_turn failed'), expect.anything());
  });
});

describe('sendAiTurnRefusal', () => {
  it('sets Retry-After on a 429 and sends the body', () => {
    const res: any = { headers: {} as Record<string, string> };
    res.setHeader = vi.fn((k: string, v: string) => { res.headers[k] = v; });
    res.status = vi.fn(() => res);
    res.json = vi.fn(() => res);
    sendAiTurnRefusal(res, { ok: false, status: 429, retryAfterSeconds: 42, body: { error: 'x', code: 'ai_limit' } });
    expect(res.headers['Retry-After']).toBe('42');
    expect(res.status).toHaveBeenCalledWith(429);
    expect(res.json).toHaveBeenCalledWith({ error: 'x', code: 'ai_limit' });
  });

  it('sends a 503 without Retry-After', () => {
    const res: any = { setHeader: vi.fn() };
    res.status = vi.fn(() => res);
    res.json = vi.fn(() => res);
    sendAiTurnRefusal(res, { ok: false, status: 503, body: { error: 'off', code: 'ai_disabled' } });
    expect(res.setHeader).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(503);
  });
});
