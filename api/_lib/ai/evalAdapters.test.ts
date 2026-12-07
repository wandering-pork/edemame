// Tests for the evaluation-only Anthropic and OpenAI adapters (Usage tracking U.8), against
// recorded-shape responses (fetch is mocked; no real API is called), and for their opt-in
// registration: without AI_EVAL_PROVIDERS a claude-/gpt- model still fails closed.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../ledger', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ledger')>()),
  recordEvent: vi.fn(async () => true),
  accountContext: vi.fn(async () => ({ storageMode: 'cloud', firmId: 'firm-1' })),
}));

import { estimateCostUsd } from '../aiPricing';
import { ANTHROPIC_URL, ANTHROPIC_VERSION, anthropicProvider, buildAnthropicBody } from './anthropic';
import { registerEvalProviders } from './evalProviders';
import { toStrictJsonSchema } from './http';
import {
  AiConfigError,
  generate,
  resolveAiModel,
  stream,
  unregisterAiProvider,
  type AiMessage,
  type AiRequest,
  type AiStreamEvent,
  type AiTool,
} from './index';
import { OPENAI_URL, buildOpenAiBody, openAiProvider } from './openai';

let fetchMock: ReturnType<typeof vi.fn>;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** An SSE response; each item is [eventName | null, data]. */
function sse(events: Array<[string | null, unknown]>, terminator = ''): Response {
  const text = events
    .map(([name, data]) => `${name ? `event: ${name}\n` : ''}data: ${JSON.stringify(data)}\n\n`)
    .join('') + terminator;
  return new Response(text, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

const sent = (n: number) => ({
  url: String(fetchMock.mock.calls[n][0]),
  headers: fetchMock.mock.calls[n][1].headers as Record<string, string>,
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
  parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
};

// task_plan's schema: a top-level array, which both providers need wrapped in an object.
const ARRAY_SCHEMA = {
  type: 'array',
  items: {
    type: 'object',
    properties: { title: { type: 'string' }, daysOffset: { type: 'integer' } },
    required: ['title', 'daysOffset'],
  },
};

beforeEach(() => {
  process.env.ANTHROPIC_API_KEY = 'sk-ant-test';
  process.env.OPENAI_API_KEY = 'sk-openai-test';
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  for (const k of ['error', 'warn', 'log', 'info'] as const) vi.spyOn(console, k).mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  unregisterAiProvider('anthropic');
  unregisterAiProvider('openai');
  delete process.env.AI_MODEL_EDIE;
  delete process.env.AI_MODEL_TASK_PLAN;
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.OPENAI_API_KEY;
});

describe('opt-in registration', () => {
  it('without AI_EVAL_PROVIDERS a Claude or GPT model fails closed, as in U.7', () => {
    process.env.AI_MODEL_EDIE = 'claude-haiku-5-5';
    expect(() => resolveAiModel('edie')).toThrow(AiConfigError);
    process.env.AI_MODEL_EDIE = 'gpt-5.6-luna';
    expect(() => resolveAiModel('edie')).toThrow(AiConfigError);
    expect(registerEvalProviders({})).toEqual([]);
    expect(() => resolveAiModel('edie')).toThrow(AiConfigError);
  });

  it('AI_EVAL_PROVIDERS registers only the providers it names', () => {
    expect(registerEvalProviders({ AI_EVAL_PROVIDERS: 'anthropic' })).toEqual(['anthropic']);
    process.env.AI_MODEL_EDIE = 'claude-haiku-5-5';
    expect(resolveAiModel('edie')).toMatchObject({ provider: { id: 'anthropic' }, models: { primary: 'claude-haiku-5-5' } });
    process.env.AI_MODEL_EDIE = 'gpt-5.6-luna';
    expect(() => resolveAiModel('edie')).toThrow(AiConfigError);
  });

  it('registers nothing on Vercel, and rejects unknown names', () => {
    expect(registerEvalProviders({ AI_EVAL_PROVIDERS: 'anthropic,openai', VERCEL: '1' })).toEqual([]);
    process.env.AI_MODEL_EDIE = 'claude-haiku-5-5';
    expect(() => resolveAiModel('edie')).toThrow(AiConfigError);
    expect(() => registerEvalProviders({ AI_EVAL_PROVIDERS: 'antropic' })).toThrow(/unknown provider/);
  });
});

describe('strict JSON schema', () => {
  it('closes every object and wraps a non-object root', () => {
    const { schema, wrapped } = toStrictJsonSchema(ARRAY_SCHEMA);
    expect(wrapped).toBe(true);
    expect(schema).toEqual({
      type: 'object',
      properties: { items: { ...ARRAY_SCHEMA, items: { ...ARRAY_SCHEMA.items, additionalProperties: false } } },
      required: ['items'],
      additionalProperties: false,
    });
    expect(toStrictJsonSchema({ type: 'object', properties: {} })).toEqual({
      schema: { type: 'object', properties: {}, additionalProperties: false },
      wrapped: false,
    });
  });
});

describe('Anthropic adapter', () => {
  beforeEach(() => {
    registerEvalProviders({ AI_EVAL_PROVIDERS: 'anthropic' });
    process.env.AI_MODEL_EDIE = 'claude-haiku-5-5';
    process.env.AI_MODEL_TASK_PLAN = 'claude-haiku-5-5';
  });

  it('builds the Messages request: headers, system, tools, JSON schema, image, no sampling params', async () => {
    fetchMock.mockResolvedValueOnce(json({ model: 'claude-haiku-5-5', content: [{ type: 'text', text: '[]' }], usage: {} }));
    await generate(base({
      feature: 'task_plan',
      system: 'Be precise.',
      jsonSchema: ARRAY_SCHEMA,
      images: [{ mimeType: 'image/png', data: 'QUJD' }],
      maxOutputTokens: 2000,
    }));
    const { url, headers, body } = sent(0);
    expect(url).toBe(ANTHROPIC_URL);
    expect(headers).toMatchObject({ 'x-api-key': 'sk-ant-test', 'anthropic-version': ANTHROPIC_VERSION, 'Content-Type': 'application/json' });
    expect(body).toEqual({
      model: 'claude-haiku-5-5',
      max_tokens: 2000,
      system: [{ type: 'text', text: 'Be precise.' }],
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: 'hi' },
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJD' } },
        ],
      }],
      output_config: { format: { type: 'json_schema', schema: toStrictJsonSchema(ARRAY_SCHEMA).schema } },
    });
    for (const k of ['temperature', 'top_p', 'top_k']) expect(body).not.toHaveProperty(k);
  });

  it('marks a long system prompt for caching and declares tools with input_schema', () => {
    const body = buildAnthropicBody(base({ system: 'x'.repeat(5000), tools: [SEARCH_TOOL] }), 'claude-haiku-5-5');
    expect(body.system).toEqual([{ type: 'text', text: 'x'.repeat(5000), cache_control: { type: 'ephemeral' } }]);
    expect(body.tools).toEqual([{ name: SEARCH_TOOL.name, description: SEARCH_TOOL.description, input_schema: SEARCH_TOOL.parameters }]);
    expect(body.max_tokens).toBe(16000);
  });

  it('parses text and maps usage (cache reads are part of input)', async () => {
    fetchMock.mockResolvedValueOnce(json({
      model: 'claude-haiku-5-5',
      content: [{ type: 'thinking', thinking: '', signature: 'sig' }, { type: 'text', text: 'Hello ' }, { type: 'text', text: 'there' }],
      usage: { input_tokens: 100, cache_read_input_tokens: 2000, cache_creation_input_tokens: 0, output_tokens: 40 },
    }));
    const r = await generate(base());
    expect(r).toMatchObject({ ok: true, status: 200, text: 'Hello there', json: null, model: 'claude-haiku-5-5', attempts: 1, fallbackUsed: false });
    expect(r.usage).toEqual({ inputTokens: 2100, cachedTokens: 2000, outputTokens: 40, thinkingTokens: null, totalTokens: 2140 });
    // 100 non-cached at $0.10/M + 2000 cached at $0.01/M + 40 output at $0.50/M.
    expect(estimateCostUsd(r.model, r.usage, new Date('2026-12-07'))).toEqual({ costUsd: 0.00005, pricingVersion: 'claude-haiku-5-5-2026' });
  });

  it('unwraps JSON output for a top-level array schema', async () => {
    fetchMock.mockResolvedValueOnce(json({
      content: [{ type: 'text', text: '{"items":[{"title":"Book medicals","daysOffset":30}]}' }],
      usage: { input_tokens: 10, output_tokens: 5 },
    }));
    const r = await generate(base({ feature: 'task_plan', jsonSchema: ARRAY_SCHEMA }));
    expect(r.json).toEqual([{ title: 'Book medicals', daysOffset: 30 }]);
    expect(JSON.parse(r.text)).toEqual(r.json);
  });

  it('round-trips a tool call: thinking block kept verbatim, result matched to the call id', async () => {
    const thinking = { type: 'thinking', thinking: '', signature: 'EqQBCkYIBxgCKkB' };
    const toolUse = { type: 'tool_use', id: 'toolu_01A', name: 'search_github_issues', input: { query: 'passport crash' } };
    fetchMock.mockResolvedValueOnce(json({ content: [thinking, { type: 'text', text: 'Let me check.' }, toolUse], usage: {} }));
    const first = await generate(base({ tools: [SEARCH_TOOL] }));
    expect(first.toolCalls).toEqual([{ id: 'toolu_01A', name: 'search_github_issues', args: { query: 'passport crash' } }]);

    fetchMock.mockResolvedValueOnce(json({ content: [{ type: 'text', text: 'Already tracked.' }], usage: {} }));
    // Edie-style follow-up: the tool result names the tool; no id needed.
    await generate(base({
      tools: [SEARCH_TOOL],
      messages: [
        user('the scanner crashes'),
        { role: 'assistant', parts: first.parts },
        { role: 'tool', parts: [{ type: 'tool_result', name: 'search_github_issues', result: { results: [] } }] },
      ],
    }));
    expect(sent(1).body.messages).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'the scanner crashes' }] },
      { role: 'assistant', content: [thinking, { type: 'text', text: 'Let me check.' }, toolUse] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_01A', content: '{"results":[]}' }] },
    ]);
  });

  it('reports a failure with its status; a 400 is not retried', async () => {
    fetchMock.mockResolvedValueOnce(json({ type: 'error', error: { type: 'invalid_request_error' } }, 400));
    const r = await generate(base());
    expect(r).toMatchObject({ ok: false, status: 400, text: '', usage: null, attempts: 1 });
  });

  it('retries an overloaded (529) answer', async () => {
    vi.useFakeTimers();
    fetchMock
      .mockResolvedValueOnce(json({ type: 'error', error: { type: 'overloaded_error' } }, 529))
      .mockResolvedValueOnce(json({ content: [{ type: 'text', text: 'ok' }], usage: {} }));
    const pending = generate(base());
    await vi.advanceTimersByTimeAsync(1500);
    const r = await pending;
    expect(r).toMatchObject({ ok: true, text: 'ok', attempts: 2 });
  });

  it('streams text deltas, a tool call and running usage, then the whole reply', async () => {
    fetchMock.mockResolvedValueOnce(sse([
      ['message_start', { type: 'message_start', message: { model: 'claude-haiku-5-5', usage: { input_tokens: 50, cache_read_input_tokens: 900, output_tokens: 1 } } }],
      ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } }],
      ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig1' } }],
      ['content_block_stop', { type: 'content_block_stop', index: 0 }],
      ['content_block_start', { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } }],
      ['ping', { type: 'ping' }],
      ['content_block_delta', { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Checking' } }],
      ['content_block_delta', { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: '…' } }],
      ['content_block_stop', { type: 'content_block_stop', index: 1 }],
      ['content_block_start', { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'toolu_9', name: 'search_github_issues', input: {} } }],
      ['content_block_delta', { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"query":' } }],
      ['content_block_delta', { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '"scan"}' } }],
      ['content_block_stop', { type: 'content_block_stop', index: 2 }],
      ['message_delta', { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 33 } }],
      ['message_stop', { type: 'message_stop' }],
    ]));
    const s = await stream(base({ tools: [SEARCH_TOOL] }));
    expect(s.ok).toBe(true);
    expect(sent(0).body.stream).toBe(true);
    const events = await collect(s.events());
    expect(events.filter((e) => e.type === 'text').map((e) => (e as any).text)).toEqual(['Checking', '…']);
    expect(events.find((e) => e.type === 'tool_call')).toEqual({ type: 'tool_call', call: { id: 'toolu_9', name: 'search_github_issues', args: { query: 'scan' } } });
    const done = events[events.length - 1] as Extract<AiStreamEvent, { type: 'done' }>;
    expect(done.type).toBe('done');
    expect(done.result.text).toBe('Checking…');
    expect(done.result.usage).toEqual({ inputTokens: 950, cachedTokens: 900, outputTokens: 33, thinkingTokens: null, totalTokens: 983 });
    // The thinking block (with its signature) is the first part, ready to send back.
    expect(done.result.parts[0]).toMatchObject({ type: 'text', text: '', providerData: { anthropic: { type: 'thinking', signature: 'sig1' } } });
  });
});

describe('OpenAI adapter', () => {
  const MODEL = 'gpt-test-model';
  beforeEach(() => {
    registerEvalProviders({ AI_EVAL_PROVIDERS: 'openai' });
    process.env.AI_MODEL_EDIE = MODEL;
    process.env.AI_MODEL_TASK_PLAN = MODEL;
  });

  it('builds the Chat Completions request: system message, data-URL image, tools, JSON schema', async () => {
    fetchMock.mockResolvedValueOnce(json({ model: MODEL, choices: [{ message: { content: '{"items":[]}' } }] }));
    await generate(base({
      feature: 'task_plan',
      system: 'Be precise.',
      jsonSchema: ARRAY_SCHEMA,
      tools: [SEARCH_TOOL],
      images: [{ mimeType: 'image/jpeg', data: 'QUJD' }],
      maxOutputTokens: 1000,
    }));
    const { url, headers, body } = sent(0);
    expect(url).toBe(OPENAI_URL);
    expect(headers).toMatchObject({ Authorization: 'Bearer sk-openai-test' });
    expect(body).toEqual({
      model: MODEL,
      messages: [
        { role: 'system', content: 'Be precise.' },
        { role: 'user', content: [{ type: 'text', text: 'hi' }, { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,QUJD' } }] },
      ],
      tools: [{ type: 'function', function: { name: SEARCH_TOOL.name, description: SEARCH_TOOL.description, parameters: SEARCH_TOOL.parameters } }],
      response_format: {
        type: 'json_schema',
        json_schema: { name: 'task_plan_response', schema: toStrictJsonSchema(ARRAY_SCHEMA).schema, strict: false },
      },
      max_completion_tokens: 1000,
    });
    for (const k of ['temperature', 'top_p', 'max_tokens']) expect(body).not.toHaveProperty(k);
  });

  it('parses text, JSON and usage (cached input, reasoning split from output)', async () => {
    fetchMock.mockResolvedValueOnce(json({
      model: MODEL,
      choices: [{ message: { content: '{"items":[{"title":"Lodge","daysOffset":90}]}' } }],
      usage: {
        prompt_tokens: 1200, completion_tokens: 300, total_tokens: 1500,
        prompt_tokens_details: { cached_tokens: 1024 }, completion_tokens_details: { reasoning_tokens: 200 },
      },
    }));
    const r = await generate(base({ feature: 'task_plan', jsonSchema: ARRAY_SCHEMA }));
    expect(r.json).toEqual([{ title: 'Lodge', daysOffset: 90 }]);
    expect(r.usage).toEqual({ inputTokens: 1200, cachedTokens: 1024, outputTokens: 100, thinkingTokens: 200, totalTokens: 1500 });
    // No price row for an unconfirmed model: cost is null, never zero.
    expect(estimateCostUsd(r.model, r.usage)).toEqual({ costUsd: null, pricingVersion: null });
  });

  it('round-trips a tool call with its id', async () => {
    fetchMock.mockResolvedValueOnce(json({
      choices: [{ message: { content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'search_github_issues', arguments: '{"query":"scan"}' } }] } }],
    }));
    const first = await generate(base({ tools: [SEARCH_TOOL] }));
    expect(first.toolCalls).toEqual([{ id: 'call_1', name: 'search_github_issues', args: { query: 'scan' } }]);

    fetchMock.mockResolvedValueOnce(json({ choices: [{ message: { content: 'Done' } }] }));
    await generate(base({
      tools: [SEARCH_TOOL],
      messages: [
        user('q'),
        { role: 'assistant', parts: first.parts },
        { role: 'tool', parts: [{ type: 'tool_result', name: 'search_github_issues', result: { results: [] } }] },
      ],
    }));
    expect(sent(1).body.messages).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'q' }] },
      { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'search_github_issues', arguments: '{"query":"scan"}' } }] },
      { role: 'tool', tool_call_id: 'call_1', content: '{"results":[]}' },
    ]);
  });

  it('streams text, assembles tool-call fragments, reads the usage chunk and stops at [DONE]', async () => {
    fetchMock.mockResolvedValueOnce(sse([
      [null, { model: MODEL, choices: [{ delta: { content: 'Look' } }] }],
      [null, { choices: [{ delta: { content: 'ing' } }] }],
      [null, { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_7', function: { name: 'search_github_issues', arguments: '' } }] } }] }],
      [null, { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '{"query":' } }] } }] }],
      [null, { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"x"}' } }] } }] }],
      [null, { choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }],
    ], 'data: [DONE]\n\n'));
    const s = await stream(base({ tools: [SEARCH_TOOL] }));
    expect(sent(0).body).toMatchObject({ stream: true, stream_options: { include_usage: true } });
    const events = await collect(s.events());
    expect(events.map((e) => e.type)).toEqual(['text', 'text', 'usage', 'tool_call', 'done']);
    const done = events[4] as Extract<AiStreamEvent, { type: 'done' }>;
    expect(done.result).toMatchObject({
      text: 'Looking',
      toolCalls: [{ id: 'call_7', name: 'search_github_issues', args: { query: 'x' } }],
      usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
    });
  });

  it('isConfigured follows the API key', () => {
    expect(openAiProvider.isConfigured()).toBe(true);
    delete process.env.OPENAI_API_KEY;
    expect(openAiProvider.isConfigured()).toBe(false);
    expect(anthropicProvider.isConfigured()).toBe(true);
  });
});

describe('request bodies are built without a network call', () => {
  it('OpenAI builder leaves out what is not given', () => {
    expect(buildOpenAiBody(base(), 'gpt-x')).toEqual({ model: 'gpt-x', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] });
  });
});
