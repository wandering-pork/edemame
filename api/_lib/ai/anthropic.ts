// Anthropic (Claude) adapter for the shared AI layer, for the model quality test only (Usage
// tracking U.8, docs/plans/usage-tracking-and-ai-costs.md). It is NOT registered in production:
// ./evalProviders registers it only when AI_EVAL_PROVIDERS lists "anthropic" (set in a developer's
// local .env.local for an eval run, never on Vercel), and api/_lib/ai/index.ts never imports it. So
// AI_MODEL_<FEATURE>=claude-... on Vercel still fails closed with an AiConfigError.
//
// Messages API over plain fetch (POST https://api.anthropic.com/v1/messages, `x-api-key`,
// `anthropic-version`). Mapping:
// - `system` -> a system text block, marked for prompt caching when it's long (Edie's manual);
// - `jsonSchema` -> `output_config.format` (json_schema; objects closed with
//   additionalProperties:false, a non-object root wrapped in `{ items }` and unwrapped again);
// - tools -> `input_schema`; calls come back as `tool_use` blocks, results go back as
//   `tool_result` blocks in a user turn (matched to the call's id);
// - images -> base64 `image` blocks;
// - thinking blocks (Haiku 5.5 thinks adaptively by default) are kept as hidden, empty text parts
//   carrying the raw block, so a tool-loop follow-up sends them back unchanged as the API requires;
// - usage: input = input + cache read + cache write tokens, cached = cache read tokens. Anthropic's
//   `output_tokens` includes thinking, which isn't reported separately, so thinking is null. Cache
//   writes (billed at 1.25x input) are priced as plain input: a slight underestimate.
// No temperature/top_p/top_k are ever sent (rejected on current models).
import { postJson, readSse, parseJsonReply, toStrictJsonSchema, unwrapJsonText, ToolCallIds } from './http';
import {
  AiResponseError,
  AiStreamTimeout,
  type AiMessage,
  type AiModelChoice,
  type AiPart,
  type AiProvider,
  type AiRequest,
  type AiResult,
  type AiResultUsage,
  type AiStream,
  type AiStreamEvent,
  type AiToolCall,
} from './types';

export const ANTHROPIC_PROVIDER_ID = 'anthropic';
export const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
/** Current Messages API version. We send no sampling parameters, which is the change it brought. */
export const ANTHROPIC_VERSION = '2026-10-21';
export const ANTHROPIC_DEFAULT_MODEL = 'claude-haiku-5-5';
/** `max_tokens` is required by the API; used when the request doesn't set `maxOutputTokens`. */
const DEFAULT_MAX_TOKENS = 16_000;
/** System prompts at least this long get a prompt-cache breakpoint (Edie's ~15k-token manual). */
const CACHE_SYSTEM_MIN_CHARS = 4_000;

type Block = Record<string, any>;

function toBlocks(message: AiMessage, ids: ToolCallIds): Block[] {
  const blocks: Block[] = [];
  for (const part of message.parts) {
    // A part that came from Anthropic goes back exactly as it arrived (thinking signature and all).
    if ((part.type === 'text' || part.type === 'tool_call') && part.providerData?.[ANTHROPIC_PROVIDER_ID]) {
      const raw = part.providerData[ANTHROPIC_PROVIDER_ID] as Block;
      if (raw.type === 'tool_use') ids.record(raw.id, raw.name);
      blocks.push(raw);
      continue;
    }
    switch (part.type) {
      case 'text':
        if (part.text) blocks.push({ type: 'text', text: part.text });
        break;
      case 'image':
        blocks.push({ type: 'image', source: { type: 'base64', media_type: part.mimeType, data: part.data } });
        break;
      case 'tool_call': {
        const id = part.call.id ?? `toolu_${part.call.name}_${blocks.length}`;
        ids.record(id, part.call.name);
        blocks.push({ type: 'tool_use', id, name: part.call.name, input: part.call.args ?? {} });
        break;
      }
      case 'tool_result':
        blocks.push({
          type: 'tool_result',
          tool_use_id: ids.take(part.id, part.name),
          content: typeof part.result === 'string' ? part.result : JSON.stringify(part.result ?? null),
        });
        break;
    }
  }
  return blocks;
}

/** The Messages API request body for `req`. Exported for tests. */
export function buildAnthropicBody(req: AiRequest, model: string, stream = false): Record<string, unknown> {
  const messages = req.messages.map((m) => ({ role: m.role, parts: [...m.parts] }));
  if (req.images?.length) {
    const imageParts: AiPart[] = req.images.map((img) => ({ type: 'image', mimeType: img.mimeType, data: img.data }));
    const lastUser = [...messages].reverse().find((m) => m.role === 'user');
    if (lastUser) lastUser.parts.push(...imageParts);
    else messages.push({ role: 'user', parts: imageParts });
  }

  const ids = new ToolCallIds();
  const out: Array<{ role: 'user' | 'assistant'; content: Block[] }> = [];
  for (const m of messages) {
    const role = m.role === 'assistant' ? 'assistant' : 'user';
    const content = toBlocks(m, ids);
    if (content.length === 0) continue;
    // Tool results are a user turn; merge with an adjacent user turn so roles alternate.
    const prev = out[out.length - 1];
    if (prev && prev.role === role) prev.content.push(...content);
    else out.push({ role, content });
  }

  const body: Record<string, unknown> = { model, max_tokens: req.maxOutputTokens ?? DEFAULT_MAX_TOKENS };
  if (req.system) {
    const block: Block = { type: 'text', text: req.system };
    if (req.system.length >= CACHE_SYSTEM_MIN_CHARS) block.cache_control = { type: 'ephemeral' };
    body.system = [block];
  }
  body.messages = out;
  if (req.tools?.length) {
    body.tools = req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }));
  }
  const outputConfig: Record<string, unknown> = {};
  if (req.jsonSchema) outputConfig.format = { type: 'json_schema', schema: toStrictJsonSchema(req.jsonSchema).schema };
  const effort = process.env.AI_EVAL_ANTHROPIC_EFFORT?.trim();
  if (effort) outputConfig.effort = effort;
  if (Object.keys(outputConfig).length > 0) body.output_config = outputConfig;
  if (stream) body.stream = true;
  return body;
}

const count = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : null;

/** Maps an Anthropic `usage` object; null if absent. Exported for tests. */
export function usageFromAnthropic(usage: unknown): AiResultUsage | null {
  if (!usage || typeof usage !== 'object') return null;
  const u = usage as Record<string, unknown>;
  const input = count(u.input_tokens);
  const cacheRead = count(u.cache_read_input_tokens);
  const cacheWrite = count(u.cache_creation_input_tokens);
  const output = count(u.output_tokens);
  const inputTotal = input === null && cacheRead === null && cacheWrite === null
    ? null
    : (input ?? 0) + (cacheRead ?? 0) + (cacheWrite ?? 0);
  return {
    inputTokens: inputTotal,
    cachedTokens: cacheRead,
    outputTokens: output,
    thinkingTokens: null,
    totalTokens: inputTotal === null && output === null ? null : (inputTotal ?? 0) + (output ?? 0),
  };
}

function fromBlock(block: Block): AiPart | null {
  if (!block || typeof block !== 'object') return null;
  const providerData = { [ANTHROPIC_PROVIDER_ID]: block };
  if (block.type === 'tool_use') {
    const call: AiToolCall = { id: String(block.id ?? ''), name: String(block.name ?? ''), args: block.input ?? {} };
    return { type: 'tool_call', call, providerData };
  }
  if (block.type === 'text') return { type: 'text', text: typeof block.text === 'string' ? block.text : '', providerData };
  // thinking / redacted_thinking: not reply text, but must go back unchanged on the next turn.
  return { type: 'text', text: '', providerData };
}

class ReplyBuilder {
  parts: AiPart[] = [];
  text = '';
  toolCalls: AiToolCall[] = [];
  add(part: AiPart) {
    this.parts.push(part);
    if (part.type === 'tool_call') this.toolCalls.push(part.call);
    else if (part.type === 'text') this.text += part.text;
  }
}

function finish(req: AiRequest, text: string): { text: string; json: unknown } {
  if (!req.jsonSchema) return { text, json: null };
  const out = toStrictJsonSchema(req.jsonSchema).wrapped ? unwrapJsonText(text) : text;
  return { text: out, json: parseJsonReply(req.jsonSchema, out) };
}

function headers(): Record<string, string> {
  return { 'x-api-key': process.env.ANTHROPIC_API_KEY ?? '', 'anthropic-version': ANTHROPIC_VERSION };
}

const callInfo = (model: string | null, attempts: number) => ({ model, attempts, fallbackUsed: false });

export const anthropicProvider: AiProvider = {
  id: ANTHROPIC_PROVIDER_ID,
  isConfigured: () => !!process.env.ANTHROPIC_API_KEY,
  defaultModels: () => ({ primary: ANTHROPIC_DEFAULT_MODEL }),
  // No fallback model: a failure is reported as it is.
  modelsFor: (model) => ({ primary: model }),

  async generate(req: AiRequest, models: AiModelChoice): Promise<AiResult> {
    const { response, attempts } = await postJson(ANTHROPIC_URL, headers(), buildAnthropicBody(req, models.primary), {
      deadline: req.deadline, signal: req.signal,
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return {
        ok: false, status: response.status, text: '', json: null, toolCalls: [], parts: [], usage: null,
        ...callInfo(models.primary, attempts),
      };
    }
    let data: any;
    try {
      data = await response.json();
    } catch (error) {
      throw new AiResponseError(`Unreadable Anthropic response: ${String(error)}`, callInfo(models.primary, attempts));
    }
    const reply = new ReplyBuilder();
    for (const block of Array.isArray(data?.content) ? data.content : []) {
      const part = fromBlock(block);
      if (part) reply.add(part);
    }
    const { text, json } = finish(req, reply.text);
    return {
      ok: true, status: response.status, text, json, toolCalls: reply.toolCalls, parts: reply.parts,
      usage: usageFromAnthropic(data?.usage), ...callInfo(typeof data?.model === 'string' ? data.model : models.primary, attempts),
    };
  },

  async stream(req: AiRequest, models: AiModelChoice): Promise<AiStream> {
    const { response, attempts } = await postJson(ANTHROPIC_URL, headers(), buildAnthropicBody(req, models.primary, true), {
      deadline: req.deadline, signal: req.signal,
    });
    const info = callInfo(models.primary, attempts);
    const status = response.status;

    async function* events(): AsyncGenerator<AiStreamEvent, void, undefined> {
      if (!response.ok) return;
      // Content blocks by index, built up from the deltas.
      const blocks: Block[] = [];
      const toolJson: Record<number, string> = {};
      const reply = new ReplyBuilder();
      const rawUsage: Record<string, unknown> = {};
      let usage: AiResultUsage | null = null;
      let model = models.primary;

      for await (const { data } of readSse(response, { deadline: req.deadline, signal: req.signal, label: 'Anthropic' })) {
        switch (data?.type) {
          case 'message_start': {
            if (typeof data.message?.model === 'string') model = data.message.model;
            Object.assign(rawUsage, data.message?.usage ?? {});
            usage = usageFromAnthropic(rawUsage);
            if (usage) yield { type: 'usage', usage };
            break;
          }
          case 'content_block_start': {
            const block = { ...(data.content_block ?? {}) };
            if (block.type === 'tool_use') toolJson[data.index] = '';
            blocks[data.index] = block;
            break;
          }
          case 'content_block_delta': {
            const block = blocks[data.index];
            const delta = data.delta ?? {};
            if (!block) break;
            if (delta.type === 'text_delta') {
              block.text = (block.text ?? '') + delta.text;
              if (delta.text) yield { type: 'text', text: delta.text };
            } else if (delta.type === 'input_json_delta') {
              toolJson[data.index] = (toolJson[data.index] ?? '') + (delta.partial_json ?? '');
            } else if (delta.type === 'thinking_delta') {
              block.thinking = (block.thinking ?? '') + (delta.thinking ?? '');
            } else if (delta.type === 'signature_delta') {
              block.signature = delta.signature;
            }
            break;
          }
          case 'content_block_stop': {
            const block = blocks[data.index];
            if (!block) break;
            if (block.type === 'tool_use') {
              const json = toolJson[data.index];
              try {
                block.input = json ? JSON.parse(json) : {};
              } catch {
                block.input = {};
              }
            }
            const part = fromBlock(block);
            if (part) {
              reply.add(part);
              if (part.type === 'tool_call') yield { type: 'tool_call', call: part.call };
            }
            break;
          }
          case 'message_delta': {
            // Cumulative counts: the latest replaces earlier ones.
            Object.assign(rawUsage, data.usage ?? {});
            usage = usageFromAnthropic(rawUsage);
            if (usage) yield { type: 'usage', usage };
            break;
          }
          case 'error': {
            const kind = String(data.error?.type ?? 'error');
            const message = `Anthropic stream error: ${kind}`;
            if (kind === 'overloaded_error' || kind === 'rate_limit_error') throw new AiStreamTimeout(message);
            throw new Error(message);
          }
          default:
            break; // ping, message_stop
        }
      }
      if (req.signal?.aborted) return;
      const { text, json } = finish(req, reply.text);
      yield {
        type: 'done',
        result: {
          ok: true, status, text, json, toolCalls: reply.toolCalls, parts: reply.parts, usage,
          ...info, model,
        },
      };
    }

    return { ok: response.ok, status, ...info, events };
  },
};
