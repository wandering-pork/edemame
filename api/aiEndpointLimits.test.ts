// Edie guardrails E2: every AI endpoint goes through api/_lib/aiLimits.ts. These tests drive the
// real handlers with the AI layer and the session check mocked, and a fake fetch standing in for
// Supabase's ai_begin_turn / ai_finish_turn RPCs.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.SUPABASE_URL = 'https://sb.test';
  process.env.SUPABASE_ANON_KEY = 'anon-key';
});

vi.mock('./_lib/auth', () => ({ verifySupabaseUser: vi.fn() }));
vi.mock('./_lib/ledger', async importOriginal => {
  const actual = await importOriginal<typeof import('./_lib/ledger')>();
  return { ...actual, accountContext: vi.fn(async () => ({ storageMode: 'cloud', firmId: null })), recordEvent: vi.fn(async () => true) };
});
vi.mock('./_lib/ai', async importOriginal => {
  const actual = await importOriginal<typeof import('./_lib/ai')>();
  return { ...actual, generate: vi.fn(), stream: vi.fn(), isAiConfigured: vi.fn(() => true) };
});

import focusChat from './focus-chat';
import checkEligibility from './check-eligibility';
import generateTasks from './generate-tasks';
import scanPassport from './scan-passport-gemini';
import { verifySupabaseUser } from './_lib/auth';
import { recordEvent } from './_lib/ledger';
import { generate, stream, type AiRequest, type AiResult } from './_lib/ai';

const USER = '11111111-1111-1111-1111-111111111111';

type RpcCall = { fn: string; body: any; headers: Record<string, string> };
let rpcCalls: RpcCall[] = [];
let beginReply: () => Response;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const ALLOWED = { allowed: true, reason: null, retry_after_seconds: null, turn_id: 'turn-1', finish_key: 'key-1' };

function mockRes() {
  const res: any = { statusCode: 0, body: undefined, headers: {} as Record<string, string>, chunks: [] as string[], writableEnded: false };
  res.status = vi.fn((code: number) => { res.statusCode = code; return res; });
  res.json = vi.fn((data: unknown) => { res.body = data; res.writableEnded = true; return res; });
  res.setHeader = vi.fn((k: string, v: string) => { res.headers[k] = v; });
  res.flushHeaders = vi.fn();
  res.write = vi.fn((chunk: string) => { res.chunks.push(chunk); return true; });
  res.end = vi.fn(() => { res.writableEnded = true; });
  res.on = vi.fn();
  return res;
}

function aiResult(over: Partial<AiResult> = {}): AiResult {
  return {
    ok: true, status: 200, text: '', json: null, toolCalls: [], parts: [], usage: null,
    model: 'gemini-3.8-flash', attempts: 1, fallbackUsed: false, ...over,
  };
}

/** A generate() mock that records usage on the request's tracker, as the real layer does. */
function generateReturning(result: AiResult) {
  vi.mocked(generate).mockImplementation(async (req: AiRequest) => {
    const log = req.log as any;
    log?.addCall?.(result);
    if (result.usage) log?.setUsage?.(result.usage);
    return result;
  });
}

const USAGE = { inputTokens: 900, cachedTokens: 0, outputTokens: 80, thinkingTokens: 20, totalTokens: 1000 };

const ELIGIBILITY_BODY = {
  clientInfo: { age: 30, nationality: 'India', inAustralia: false, currentVisaStatus: '' },
  goals: { primaryPurpose: 'work', intendedDuration: 'permanent' },
  details: { occupation: 'Software engineer' },
  supportingFactors: { englishProficiency: 'proficient', healthConcerns: false, criminalHistory: false },
};

type Endpoint = {
  name: string;
  limitEndpoint: string;
  handler: (req: any, res: any) => Promise<unknown>;
  body: any;
  /** Sets up the AI mock for a successful answer. */
  answer: () => void;
  modelCalled: () => boolean;
};

const ENDPOINTS: Endpoint[] = [
  {
    name: 'focus-chat (Edie)',
    limitEndpoint: 'edie',
    handler: focusChat,
    body: { messages: [{ role: 'user', content: 'How do I add a deadline?' }], page: 'dashboard' },
    answer: () => {
      vi.mocked(stream).mockImplementation(async (req: AiRequest) => {
        const log = req.log as any;
        log?.addCall?.({ model: 'gemini-3.8-flash', attempts: 1, fallbackUsed: false });
        return {
          ok: true, status: 200, model: 'gemini-3.8-flash', attempts: 1, fallbackUsed: false,
          async *events() {
            yield { type: 'text' as const, text: 'Open the case.' };
            log?.setUsage?.(USAGE);
            yield { type: 'usage' as const, usage: USAGE };
            yield { type: 'done' as const, result: aiResult({ text: 'Open the case.' }) };
          },
        };
      });
    },
    modelCalled: () => vi.mocked(stream).mock.calls.length > 0,
  },
  {
    name: 'check-eligibility',
    limitEndpoint: 'eligibility',
    handler: checkEligibility,
    body: ELIGIBILITY_BODY,
    answer: () => generateReturning(aiResult({ json: { visaOptions: [{ subclass: '189' }] }, text: '{}', usage: USAGE })),
    modelCalled: () => vi.mocked(generate).mock.calls.length > 0,
  },
  {
    name: 'generate-tasks (plan)',
    limitEndpoint: 'task_plan',
    handler: generateTasks,
    body: { caseDescription: 'A skilled visa case', startDate: '2026-12-07' },
    answer: () => generateReturning(aiResult({ text: '[]', usage: USAGE })),
    modelCalled: () => vi.mocked(generate).mock.calls.length > 0,
  },
  {
    name: "generate-tasks (mode 'additions')",
    limitEndpoint: 'task_plan',
    handler: generateTasks,
    body: { mode: 'additions', caseDescription: 'A skilled visa case', startDate: '2026-12-07', scheduledSteps: [] },
    answer: () => generateReturning(aiResult({ text: '{"additions":[]}', usage: USAGE })),
    modelCalled: () => vi.mocked(generate).mock.calls.length > 0,
  },
  {
    name: 'scan-passport-gemini',
    limitEndpoint: 'passport_scan',
    handler: scanPassport,
    body: { imageBase64: 'aGVsbG8=', mimeType: 'image/jpeg' },
    answer: () => generateReturning(aiResult({ text: '{"firstName":"A","lastName":"B","passportNumber":"X1"}', usage: USAGE })),
    modelCalled: () => vi.mocked(generate).mock.calls.length > 0,
  },
];

async function call(ep: Endpoint) {
  const res = mockRes();
  await ep.handler({ method: 'POST', body: ep.body, headers: { authorization: 'Bearer user-token' } }, res);
  return res;
}

let errorSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  rpcCalls = [];
  beginReply = () => json(200, ALLOWED);
  vi.mocked(verifySupabaseUser).mockResolvedValue({ userId: USER, accessToken: 'user-token', email: null, fullName: null });
  vi.mocked(generate).mockReset();
  vi.mocked(stream).mockReset();
  vi.mocked(recordEvent).mockClear();
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const fn = String(url).split('/rpc/')[1];
    rpcCalls.push({ fn, body: init?.body ? JSON.parse(String(init.body)) : undefined, headers: (init?.headers ?? {}) as Record<string, string> });
    if (fn === 'ai_begin_turn') return beginReply();
    if (fn === 'ai_finish_turn') return json(200, true);
    throw new Error(`unexpected fetch ${url}`);
  }));
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe.each(ENDPOINTS)('$name', ep => {
  it('allowed: begins a turn for its endpoint, calls the model, then finishes the turn with tokens and outcome', async () => {
    ep.answer();
    const res = await call(ep);

    expect(res.statusCode).toBe(200);
    expect(ep.modelCalled()).toBe(true);
    const begin = rpcCalls.find(c => c.fn === 'ai_begin_turn');
    expect(begin?.body).toEqual({ endpoint: ep.limitEndpoint });
    expect(begin?.headers.Authorization).toBe('Bearer user-token');
    const finish = rpcCalls.find(c => c.fn === 'ai_finish_turn');
    expect(finish?.body).toEqual({ turn_id: 'turn-1', finish_key: 'key-1', prompt_tokens: 900, candidates_tokens: 100, outcome: 'answered' });
    expect(recordEvent).toHaveBeenCalledTimes(1);
    if (ep.name.includes('additions')) expect(vi.mocked(recordEvent).mock.calls[0][0]).toMatchObject({ feature: 'task_additions' });
  });

  it('limit hit: 429 with Retry-After and the plain message; the model is never called', async () => {
    ep.answer();
    beginReply = () => json(200, { allowed: false, reason: 'hour_limit', retry_after_seconds: 700, turn_id: null, finish_key: null });
    const res = await call(ep);

    expect(res.statusCode).toBe(429);
    expect(res.headers['Retry-After']).toBe('700');
    expect(res.body).toMatchObject({ code: 'ai_limit', reason: 'hour_limit', retryAfterSeconds: 700 });
    expect(res.body.error).toMatch(/^You've reached .*hourly limit.*\. Try again in 12 minutes\.$/);
    expect(ep.modelCalled()).toBe(false);
    expect(rpcCalls.some(c => c.fn === 'ai_finish_turn')).toBe(false);
    expect(recordEvent).not.toHaveBeenCalled();
  });

  it('AI_ENABLED=false: 503 "temporarily unavailable", no RPC, no model call', async () => {
    vi.stubEnv('AI_ENABLED', 'false');
    ep.answer();
    const res = await call(ep);

    expect(res.statusCode).toBe(503);
    expect(res.body).toEqual({ error: expect.stringContaining('temporarily unavailable'), code: 'ai_disabled' });
    expect(rpcCalls).toHaveLength(0);
    expect(ep.modelCalled()).toBe(false);
  });

  it('limiter down: fails open (the request is answered) and logs the failure', async () => {
    ep.answer();
    beginReply = () => json(404, { message: 'Could not find the function public.ai_begin_turn' });
    const res = await call(ep);

    expect(res.statusCode).toBe(200);
    expect(ep.modelCalled()).toBe(true);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('ai_begin_turn failed'), expect.anything());
    expect(rpcCalls.some(c => c.fn === 'ai_finish_turn')).toBe(false);
    expect(recordEvent).toHaveBeenCalledTimes(1);
  });

  it('a request that fails validation uses up no turn', async () => {
    const res = mockRes();
    await ep.handler({ method: 'POST', body: {}, headers: { authorization: 'Bearer user-token' } }, res);
    expect(res.statusCode).toBe(400);
    expect(rpcCalls).toHaveLength(0);
  });
});

describe('EDIE_ENABLED', () => {
  it('false turns off Edie only: focus-chat 503s, eligibility still answers', async () => {
    vi.stubEnv('EDIE_ENABLED', 'false');
    const [edie, eligibility] = ENDPOINTS;
    edie.answer();
    const off = await call(edie);
    expect(off.statusCode).toBe(503);
    expect(off.body).toEqual({ error: 'Edie is temporarily unavailable. Please try again later.', code: 'ai_disabled' });
    expect(edie.modelCalled()).toBe(false);

    eligibility.answer();
    const on = await call(eligibility);
    expect(on.statusCode).toBe(200);
  });
});

describe('focus-chat finish on failure', () => {
  it('records outcome error when the model never answers', async () => {
    vi.mocked(stream).mockResolvedValue({
      ok: false, status: 503, model: null, attempts: 3, fallbackUsed: true,
      async *events() { /* nothing */ },
    });
    const res = await call(ENDPOINTS[0]);
    expect(res.statusCode).toBe(503);
    const finish = rpcCalls.find(c => c.fn === 'ai_finish_turn');
    expect(finish?.body).toMatchObject({ outcome: 'error' });
  });
});
