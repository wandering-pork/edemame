// Tests for the shared AI layer (U.7): the Gemini adapter against recorded-shape Gemini responses
// (fetch is mocked), model-per-feature selection, and ledger logging attached in generate()/stream().
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../ledger', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ledger')>()),
  recordEvent: vi.fn(async () => true),
  accountContext: vi.fn(async () => ({ storageMode: 'cloud', firmId: 'firm-1' })),
}));

import { recordEvent } from '../ledger';
import { GEMINI_FALLBACK_MODEL, GEMINI_MODEL } from '../gemini';
import {
  AiConfigError,
  AiStreamTimeout,
  generate,
  isAiConfigured,
  registerAiProvider,
  resolveAiModel,
  routeModels,
  stream,
  trackAiCall,
  unregisterAiProvider,
  type AiMessage,
  type AiProvider,
  type AiRequest,
  type AiStreamEvent,
  type AiTool,
} from './index';
import { buildGeminiBody, toGeminiToolSchema } from './gemini';

const recordMock = vi.mocked(recordEvent);
let fetchMock: ReturnType<typeof vi.fn>;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function sse(chunks: unknown[]): Response {
  return new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join(''), {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

/** The JSON body of the n-th fetch call, and its URL. */
const sent = (n: number) => ({
  url: String(fetchMock.mock.calls[n][0]),
  body: JSON.parse(fetchMock.mock.calls[n][1].body as string),
});

const user = (text: string): AiMessage => ({ role: 'user', parts: [{ type: 'text', text }] });
const base = (over: Partial<AiRequest> = {}): AiRequest => ({ feature: 'edie', messages: [user('hi')], log: null, ...over });

async function collect(events: AsyncGenerator<AiStreamEvent>): Promise<AiStreamEvent[]> {
  const out: AiStreamEvent[] = [];
  for await (const e of events) out.push(e);
  return out;
}

const SEARCH_TOOL: AiTool = {
  name: 'search_github_issues',
  description: 'Search issues',
  parameters: { type: 'object', properties: { query: { type: 'string', description: 'q' } }, required: ['query'] },
};

beforeEach(() => {
  process.env.GEMINI_API_KEY = 'test-key';
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  recordMock.mockClear();
  for (const k of ['error', 'warn', 'log', 'info'] as const) vi.spyOn(console, k).mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete process.env.AI_MODEL_EDIE;
  delete process.env.AI_MODEL_ELIGIBILITY;
  unregisterAiProvider('anthropic');
});

describe('Gemini request body', () => {
  it('maps system, messages, images, JSON schema and max tokens; omits what is not given', () => {
    expect(buildGeminiBody(base())).toEqual({ contents: [{ role: 'user', parts: [{ text: 'hi' }] }] });

    const schema = { type: 'object', properties: { a: { type: 'string' } } };
    expect(buildGeminiBody(base({
      system: 'sys', jsonSchema: schema, maxOutputTokens: 100, images: [{ mimeType: 'image/png', data: 'AAAA' }],
    }))).toEqual({
      systemInstruction: { parts: [{ text: 'sys' }] },
      contents: [{ role: 'user', parts: [{ text: 'hi' }, { inlineData: { mimeType: 'image/png', data: 'AAAA' } }] }],
      generationConfig: { responseMimeType: 'application/json', responseSchema: schema, maxOutputTokens: 100 },
    });
  });

  it('declares tools with the upper-case types Gemini used before U.7', () => {
    expect(toGeminiToolSchema(SEARCH_TOOL.parameters)).toEqual({
      type: 'OBJECT', properties: { query: { type: 'STRING', description: 'q' } }, required: ['query'],
    });
    expect(buildGeminiBody(base({ tools: [SEARCH_TOOL] })).tools).toEqual([{
      functionDeclarations: [{ name: 'search_github_issues', description: 'Search issues', parameters: toGeminiToolSchema(SEARCH_TOOL.parameters) }],
    }]);
  });

  it('never sends temperature, top_p or top_k (Gemini 3.8 rejects them)', async () => {
    fetchMock.mockResolvedValueOnce(json({ candidates: [{ content: { parts: [{ text: 'x' }] } }] }));
    await generate(base({ jsonSchema: { type: 'object' } }));
    const raw = fetchMock.mock.calls[0][1].body as string;
    expect(raw).not.toMatch(/temperature|topP|topK|top_p|top_k/);
  });
});

describe('generate (Gemini)', () => {
  it('parses JSON-schema output, text and usage; picks the default model', async () => {
    fetchMock.mockResolvedValueOnce(json({
      candidates: [{ content: { parts: [{ text: 'thinking…', thought: true }, { text: '{"visaOptions":[1]}' }] } }],
      usageMetadata: { promptTokenCount: 120, cachedContentTokenCount: 20, candidatesTokenCount: 30, thoughtsTokenCount: 5, totalTokenCount: 155 },
    }));
    const result = await generate(base({ feature: 'eligibility', jsonSchema: { type: 'object' } }));

    expect(sent(0).url).toContain(`/models/${GEMINI_MODEL}:generateContent`);
    expect(sent(0).body.generationConfig).toMatchObject({ responseMimeType: 'application/json', responseSchema: { type: 'object' } });
    expect(result).toMatchObject({
      ok: true, status: 200, text: '{"visaOptions":[1]}', json: { visaOptions: [1] }, toolCalls: [],
      model: GEMINI_MODEL, attempts: 1, fallbackUsed: false,
      usage: { inputTokens: 120, cachedTokens: 20, outputTokens: 30, thinkingTokens: 5, totalTokens: 155 },
    });
  });

  it('json is null when the reply is not JSON, or no schema was asked for', async () => {
    fetchMock.mockResolvedValueOnce(json({ candidates: [{ content: { parts: [{ text: 'not json' }] } }] }));
    expect((await generate(base({ jsonSchema: { type: 'object' } }))).json).toBeNull();
    fetchMock.mockResolvedValueOnce(json({ candidates: [{ content: { parts: [{ text: '{}' }] } }] }));
    const plain = await generate(base());
    expect(plain.json).toBeNull();
    expect(plain.usage).toBeNull();
  });

  it('reports a failure with its status and no text', async () => {
    fetchMock.mockResolvedValueOnce(json({ error: { message: 'bad' } }, 400));
    expect(await generate(base())).toMatchObject({ ok: false, status: 400, text: '', model: GEMINI_MODEL, attempts: 1 });
  });

  it('reports the fallback model when the primary is overloaded', async () => {
    fetchMock
      .mockResolvedValueOnce(json({ error: { message: 'high demand' } }, 503))
      .mockResolvedValueOnce(json({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }));
    const result = await generate(base());
    expect(sent(1).url).toContain(`/models/${GEMINI_FALLBACK_MODEL}:`);
    expect(result).toMatchObject({ ok: true, text: 'ok', model: GEMINI_FALLBACK_MODEL, fallbackUsed: true, attempts: 2 });
  });

  it('round-trips a function call with its thoughtSignature unchanged', async () => {
    const callPart = { functionCall: { name: 'search_github_issues', args: { query: 'crash' } }, thoughtSignature: 'c2lnbmF0dXJl' };
    fetchMock.mockResolvedValueOnce(json({ candidates: [{ content: { parts: [callPart] } }] }));
    const first = await generate(base({ tools: [SEARCH_TOOL] }));
    expect(first.toolCalls).toEqual([{ name: 'search_github_issues', args: { query: 'crash' } }]);

    fetchMock.mockResolvedValueOnce(json({ candidates: [{ content: { parts: [{ text: 'Found #42' }] } }] }));
    const second = await generate(base({
      tools: [SEARCH_TOOL],
      messages: [
        user('hi'),
        { role: 'assistant', parts: first.parts },
        { role: 'tool', parts: [{ type: 'tool_result', name: 'search_github_issues', result: { results: [] } }] },
      ],
    }));
    expect(second.text).toBe('Found #42');
    expect(sent(1).body.contents).toEqual([
      { role: 'user', parts: [{ text: 'hi' }] },
      { role: 'model', parts: [callPart] },
      { role: 'function', parts: [{ functionResponse: { name: 'search_github_issues', response: { results: [] } } }] },
    ]);
  });
});

describe('stream (Gemini)', () => {
  it('yields text deltas, tool calls and running usage, then the whole reply', async () => {
    const callPart = { functionCall: { name: 'search_github_issues', args: { query: 'q' } }, thoughtSignature: 'sig' };
    fetchMock.mockResolvedValueOnce(sse([
      { candidates: [{ content: { parts: [{ text: 'Let me ' }] } }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 2 } },
      { candidates: [{ content: { parts: [{ text: 'hmm', thought: true }, { text: 'check.' }] } }] },
      { candidates: [{ content: { parts: [callPart] } }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 9, thoughtsTokenCount: 4 } },
    ]));
    const s = await stream(base({ tools: [SEARCH_TOOL] }));
    expect(sent(0).url).toContain(':streamGenerateContent?alt=sse');
    expect(s).toMatchObject({ ok: true, status: 200, model: GEMINI_MODEL, attempts: 1, fallbackUsed: false });

    const events = await collect(s.events());
    expect(events.filter((e) => e.type !== 'done')).toEqual([
      { type: 'usage', usage: { inputTokens: 100, cachedTokens: null, outputTokens: 2, thinkingTokens: null, totalTokens: null } },
      { type: 'text', text: 'Let me ' },
      { type: 'text', text: 'check.' },
      { type: 'usage', usage: { inputTokens: 100, cachedTokens: null, outputTokens: 9, thinkingTokens: 4, totalTokens: null } },
      { type: 'tool_call', call: { name: 'search_github_issues', args: { query: 'q' } } },
    ]);
    const done = events.at(-1);
    expect(done?.type).toBe('done');
    if (done?.type !== 'done') return;
    expect(done.result).toMatchObject({ ok: true, text: 'Let me check.', usage: { outputTokens: 9, thinkingTokens: 4 } });
    // The echo keeps every non-thought part verbatim, signature included.
    expect(buildGeminiBody(base({ messages: [{ role: 'assistant', parts: done.result.parts }] })).contents).toEqual([
      { role: 'model', parts: [{ text: 'Let me ' }, { text: 'check.' }, callPart] },
    ]);
  });

  it('a failed start is ok:false with no events', async () => {
    fetchMock.mockResolvedValue(json({ error: { message: 'bad' } }, 400));
    const s = await stream(base());
    expect(s).toMatchObject({ ok: false, status: 400 });
    expect(await collect(s.events())).toEqual([]);
  });

  it('a stalled stream throws AiStreamTimeout', async () => {
    fetchMock.mockResolvedValueOnce(new Response(new ReadableStream<Uint8Array>({ start() {} }), { status: 200 }));
    const s = await stream(base({ deadline: Date.now() + 6_000 }));
    vi.useFakeTimers({ now: Date.now() + 10_000 }); // the deadline has passed
    await expect(collect(s.events())).rejects.toBeInstanceOf(AiStreamTimeout);
  });
});

describe('model per feature', () => {
  it('defaults to GEMINI_MODEL with GEMINI_FALLBACK_MODEL', () => {
    expect(resolveAiModel('edie').models).toEqual({ primary: GEMINI_MODEL, fallback: GEMINI_FALLBACK_MODEL });
    // Edie's topic check is a feature of its own (AI_MODEL_EDIE_SCOPE), with the same default.
    expect(resolveAiModel('edie_scope').models).toEqual({ primary: GEMINI_MODEL, fallback: GEMINI_FALLBACK_MODEL });
  });

  it('modelRoute narrows to the primary only, or the fallback only (E3 topic check)', async () => {
    const both = { primary: 'p', fallback: 'f' };
    expect(routeModels(both, undefined)).toBe(both);
    expect(routeModels(both, 'primary')).toEqual({ primary: 'p' });
    expect(routeModels(both, 'fallback')).toEqual({ primary: 'f' });
    expect(routeModels({ primary: 'p' }, 'fallback')).toEqual({ primary: 'p' });

    // Primary only: a 503 is not followed by the fallback model.
    fetchMock.mockResolvedValue(json({ error: { message: 'busy' } }, 503));
    const primaryOnly = await generate({ ...base(), modelRoute: 'primary' });
    expect(primaryOnly.ok).toBe(false);
    expect(fetchMock.mock.calls.every(([url]) => String(url).includes(`/models/${GEMINI_MODEL}:`))).toBe(true);

    // Fallback only: straight to the fallback model.
    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce(json({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }));
    const fallbackOnly = await generate({ ...base(), modelRoute: 'fallback' });
    expect(sent(0).url).toContain(`/models/${GEMINI_FALLBACK_MODEL}:`);
    expect(fallbackOnly).toMatchObject({ ok: true, model: GEMINI_FALLBACK_MODEL });
  });

  it('a non-streamed call honours the abort signal (499, no retry)', async () => {
    const stop = new AbortController();
    fetchMock.mockImplementation((_url: string, init: RequestInit) => new Promise((_, reject) => {
      init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    }));
    const pending = generate({ ...base(), signal: stop.signal });
    stop.abort();
    expect(await pending).toMatchObject({ ok: false, status: 499 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('AI_MODEL_<FEATURE> picks a Gemini model, which still falls back to GEMINI_FALLBACK_MODEL', async () => {
    process.env.AI_MODEL_EDIE = 'gemini-9-pro';
    fetchMock
      .mockResolvedValueOnce(json({ error: { message: 'busy' } }, 503))
      .mockResolvedValueOnce(json({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }));
    const result = await generate(base());
    expect(sent(0).url).toContain('/models/gemini-9-pro:');
    expect(sent(1).url).toContain(`/models/${GEMINI_FALLBACK_MODEL}:`);
    expect(result).toMatchObject({ model: GEMINI_FALLBACK_MODEL, fallbackUsed: true });
    // Only the named feature changes.
    expect(resolveAiModel('eligibility').models.primary).toBe(GEMINI_MODEL);
  });

  it('a per-feature primary that answers is not reported as a fallback', async () => {
    process.env.AI_MODEL_EDIE = 'gemini-9-pro';
    fetchMock.mockResolvedValueOnce(json({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }));
    expect(await generate(base())).toMatchObject({ model: 'gemini-9-pro', fallbackUsed: false });
  });

  it('an unregistered or unknown provider is a clear config error, not a silent switch', async () => {
    process.env.AI_MODEL_EDIE = 'claude-haiku-5-5';
    expect(() => resolveAiModel('edie')).toThrow(AiConfigError);
    expect(() => resolveAiModel('edie')).toThrow(/AI_MODEL_EDIE=claude-haiku-5-5.*anthropic/);
    expect(isAiConfigured('edie')).toBe(false);
    await expect(generate(base())).rejects.toBeInstanceOf(AiConfigError);
    expect(fetchMock).not.toHaveBeenCalled();

    process.env.AI_MODEL_EDIE = 'mystery-model';
    expect(() => resolveAiModel('edie')).toThrow(/can't tell which AI provider/);
  });

  it('a registered provider plugs in (U.8)', async () => {
    const fake: AiProvider = {
      id: 'anthropic',
      isConfigured: () => true,
      defaultModels: () => ({ primary: 'unused' }),
      modelsFor: (model) => ({ primary: model }),
      generate: vi.fn(async (_req, models) => ({
        ok: true, status: 200, text: 'hi', json: null, toolCalls: [], parts: [], usage: null,
        model: models.primary, attempts: 1, fallbackUsed: false,
      })),
      stream: vi.fn(),
    };
    registerAiProvider(fake);
    process.env.AI_MODEL_EDIE = 'claude-haiku-5-5';
    expect(isAiConfigured('edie')).toBe(true);
    expect(await generate(base())).toMatchObject({ text: 'hi', model: 'claude-haiku-5-5' });
  });

  it('isAiConfigured is false without the API key', () => {
    delete process.env.GEMINI_API_KEY;
    expect(isAiConfigured('eligibility')).toBe(false);
  });
});

describe('ledger logging in the layer', () => {
  const usage = { promptTokenCount: 50, candidatesTokenCount: 5 };

  it('log: { userId } writes one event before generate() resolves', async () => {
    fetchMock.mockResolvedValueOnce(json({ candidates: [{ content: { parts: [{ text: 'x' }] } }], usageMetadata: usage }));
    await generate(base({ feature: 'task_plan', log: { userId: 'u1', caseId: 'case-1' } }));
    expect(recordMock).toHaveBeenCalledTimes(1);
    expect(recordMock.mock.calls[0][0]).toMatchObject({
      type: 'ai_call', userId: 'u1', feature: 'task_plan', model: GEMINI_MODEL, ok: true, inputTokens: 50, outputTokens: 5,
      metadata: { attempts: 1, fallbackUsed: false, caseId: 'case-1' },
    });
  });

  it('log: { userId } on a failed call logs ok:false', async () => {
    fetchMock.mockResolvedValueOnce(json({ error: {} }, 400));
    await generate(base({ log: { userId: 'u1' } }));
    expect(recordMock.mock.calls[0][0]).toMatchObject({ ok: false, inputTokens: null });
  });

  it('a caller-owned tracker is fed but never finished by the layer (one event for many calls)', async () => {
    const tracker = trackAiCall('u1', 'edie', { includeTurns: true });
    fetchMock
      .mockResolvedValueOnce(sse([{ candidates: [{ content: { parts: [{ text: 'a' }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 1 } }]))
      .mockResolvedValueOnce(sse([{ candidates: [{ content: { parts: [{ text: 'b' }] } }], usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 2 } }]));
    for (let i = 0; i < 2; i++) await collect((await stream(base({ log: tracker }))).events());
    expect(recordMock).not.toHaveBeenCalled();
    expect(tracker.calls).toBe(2);
    await tracker.finish(true);
    expect(recordMock).toHaveBeenCalledTimes(1);
    expect(recordMock.mock.calls[0][0]).toMatchObject({ inputTokens: 30, outputTokens: 3, metadata: { turns: 2, attempts: 2 } });
  });

  it('log: { userId } on a stream writes when its events end', async () => {
    fetchMock.mockResolvedValueOnce(sse([{ candidates: [{ content: { parts: [{ text: 'a' }] } }], usageMetadata: usage }]));
    const s = await stream(base({ log: { userId: 'u1' } }));
    expect(recordMock).not.toHaveBeenCalled();
    await collect(s.events());
    expect(recordMock).toHaveBeenCalledTimes(1);
    expect(recordMock.mock.calls[0][0]).toMatchObject({ ok: true, inputTokens: 50, feature: 'edie' });
  });

  it('log: null writes nothing', async () => {
    fetchMock.mockResolvedValueOnce(json({ candidates: [{ content: { parts: [{ text: 'x' }] } }] }));
    await generate(base({ log: null }));
    expect(recordMock).not.toHaveBeenCalled();
  });
});
