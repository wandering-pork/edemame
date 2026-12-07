// OpenAI adapter for the shared AI layer, for the model quality test only (Usage tracking U.8,
// docs/plans/usage-tracking-and-ai-costs.md). Like ./anthropic it is NOT registered in production:
// only ./evalProviders registers it, when AI_EVAL_PROVIDERS lists "openai" (a developer's local
// .env.local for an eval run, never Vercel), and api/_lib/ai/index.ts never imports it.
//
// Chat Completions over plain fetch (POST https://api.openai.com/v1/chat/completions, Bearer
// OPENAI_API_KEY), chosen over the Responses API because its tool-call/tool-result round trip maps
// one-to-one onto the layer's messages. The model id isn't hard-coded: the eval takes it from
// AI_EVAL_OPENAI_MODEL. Mapping:
// - `system` -> a `system` message; images -> `image_url` parts with a base64 data: URL;
// - tools -> `function` tools; calls come back as `tool_calls`, results go back as `tool` messages
//   with the call's id;
// - `jsonSchema` -> `response_format: json_schema` with `strict: false` (strict mode would also
//   require every property to be listed as required, which changes the schema's meaning); objects
//   are closed with additionalProperties:false and a non-object root is wrapped in `{ items }`;
// - usage: input = prompt_tokens (includes cached), cached = prompt_tokens_details.cached_tokens,
//   thinking = completion_tokens_details.reasoning_tokens, output = completion_tokens minus
//   reasoning (the layer counts them separately, as Gemini does);
// - `max_completion_tokens` (reasoning models reject `max_tokens`); no sampling parameters.
import { postJson, readSse, parseJsonReply, toStrictJsonSchema, unwrapJsonText, ToolCallIds } from './http';
import {
  AiResponseError,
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

export const OPENAI_PROVIDER_ID = 'openai';
export const OPENAI_URL = 'https://api.openai.com/v1/chat/completions';

type Msg = Record<string, any>;

/** The Chat Completions request body for `req`. Exported for tests. */
export function buildOpenAiBody(req: AiRequest, model: string, stream = false): Record<string, unknown> {
  const source = req.messages.map((m) => ({ role: m.role, parts: [...m.parts] }));
  if (req.images?.length) {
    const imageParts: AiPart[] = req.images.map((img) => ({ type: 'image', mimeType: img.mimeType, data: img.data }));
    const lastUser = [...source].reverse().find((m) => m.role === 'user');
    if (lastUser) lastUser.parts.push(...imageParts);
    else source.push({ role: 'user', parts: imageParts });
  }

  const ids = new ToolCallIds();
  const messages: Msg[] = [];
  if (req.system) messages.push({ role: 'system', content: req.system });
  for (const m of source) {
    if (m.role === 'assistant') {
      let text = '';
      const toolCalls: Msg[] = [];
      for (const part of m.parts) {
        if (part.type === 'text') text += part.text;
        else if (part.type === 'tool_call') {
          const id = part.call.id ?? `call_${part.call.name}_${toolCalls.length}`;
          ids.record(id, part.call.name);
          toolCalls.push({ id, type: 'function', function: { name: part.call.name, arguments: JSON.stringify(part.call.args ?? {}) } });
        }
      }
      const msg: Msg = { role: 'assistant', content: text || null };
      if (toolCalls.length) msg.tool_calls = toolCalls;
      messages.push(msg);
      continue;
    }
    const content: Msg[] = [];
    for (const part of m.parts) {
      if (part.type === 'tool_result') {
        messages.push({
          role: 'tool',
          tool_call_id: ids.take(part.id, part.name),
          content: typeof part.result === 'string' ? part.result : JSON.stringify(part.result ?? null),
        });
      } else if (part.type === 'text') {
        if (part.text) content.push({ type: 'text', text: part.text });
      } else if (part.type === 'image') {
        content.push({ type: 'image_url', image_url: { url: `data:${part.mimeType};base64,${part.data}` } });
      }
    }
    if (content.length) messages.push({ role: 'user', content });
  }

  const body: Record<string, unknown> = { model, messages };
  if (req.tools?.length) {
    body.tools = req.tools.map((t) => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: t.parameters },
    }));
  }
  if (req.jsonSchema) {
    body.response_format = {
      type: 'json_schema',
      json_schema: { name: `${req.feature}_response`, schema: toStrictJsonSchema(req.jsonSchema).schema, strict: false },
    };
  }
  if (req.maxOutputTokens) body.max_completion_tokens = req.maxOutputTokens;
  const effort = process.env.AI_EVAL_OPENAI_REASONING_EFFORT?.trim();
  if (effort) body.reasoning_effort = effort;
  if (stream) {
    body.stream = true;
    body.stream_options = { include_usage: true };
  }
  return body;
}

const count = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : null;

/** Maps an OpenAI `usage` object; null if absent. Exported for tests. */
export function usageFromOpenAi(usage: unknown): AiResultUsage | null {
  if (!usage || typeof usage !== 'object') return null;
  const u = usage as Record<string, any>;
  const input = count(u.prompt_tokens);
  const completion = count(u.completion_tokens);
  const reasoning = count(u.completion_tokens_details?.reasoning_tokens);
  return {
    inputTokens: input,
    cachedTokens: count(u.prompt_tokens_details?.cached_tokens),
    outputTokens: completion === null ? null : Math.max(0, completion - (reasoning ?? 0)),
    thinkingTokens: reasoning,
    totalTokens: count(u.total_tokens),
  };
}

function parseArgs(raw: unknown): Record<string, any> {
  if (raw && typeof raw === 'object') return raw as Record<string, any>;
  try {
    const parsed = JSON.parse(String(raw ?? '{}'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function finish(req: AiRequest, text: string): { text: string; json: unknown } {
  if (!req.jsonSchema) return { text, json: null };
  const out = toStrictJsonSchema(req.jsonSchema).wrapped ? unwrapJsonText(text) : text;
  return { text: out, json: parseJsonReply(req.jsonSchema, out) };
}

function replyParts(text: string, toolCalls: AiToolCall[]): AiPart[] {
  const parts: AiPart[] = [];
  if (text) parts.push({ type: 'text', text });
  for (const call of toolCalls) parts.push({ type: 'tool_call', call });
  return parts;
}

const headers = () => ({ Authorization: `Bearer ${process.env.OPENAI_API_KEY ?? ''}` });
const callInfo = (model: string | null, attempts: number) => ({ model, attempts, fallbackUsed: false });

export const openAiProvider: AiProvider = {
  id: OPENAI_PROVIDER_ID,
  isConfigured: () => !!process.env.OPENAI_API_KEY,
  // Never the default provider; the eval always names a model (AI_EVAL_OPENAI_MODEL).
  defaultModels: () => ({ primary: process.env.AI_EVAL_OPENAI_MODEL?.trim() || 'gpt-unset' }),
  modelsFor: (model) => ({ primary: model }),

  async generate(req: AiRequest, models: AiModelChoice): Promise<AiResult> {
    const { response, attempts } = await postJson(OPENAI_URL, headers(), buildOpenAiBody(req, models.primary), {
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
      throw new AiResponseError(`Unreadable OpenAI response: ${String(error)}`, callInfo(models.primary, attempts));
    }
    const message = data?.choices?.[0]?.message ?? {};
    const rawText = typeof message.content === 'string' ? message.content : '';
    const toolCalls: AiToolCall[] = (Array.isArray(message.tool_calls) ? message.tool_calls : []).map((c: any) => ({
      id: c.id, name: String(c.function?.name ?? ''), args: parseArgs(c.function?.arguments),
    }));
    const { text, json } = finish(req, rawText);
    return {
      ok: true, status: response.status, text, json, toolCalls, parts: replyParts(rawText, toolCalls),
      usage: usageFromOpenAi(data?.usage), ...callInfo(typeof data?.model === 'string' ? data.model : models.primary, attempts),
    };
  },

  async stream(req: AiRequest, models: AiModelChoice): Promise<AiStream> {
    const { response, attempts } = await postJson(OPENAI_URL, headers(), buildOpenAiBody(req, models.primary, true), {
      deadline: req.deadline, signal: req.signal,
    });
    const info = callInfo(models.primary, attempts);
    const status = response.status;

    async function* events(): AsyncGenerator<AiStreamEvent, void, undefined> {
      if (!response.ok) return;
      let rawText = '';
      // Tool calls arrive in fragments keyed by index: id and name first, then argument pieces.
      const calls: Array<{ id?: string; name: string; args: string }> = [];
      let usage: AiResultUsage | null = null;
      let model = models.primary;

      for await (const { data } of readSse(response, { deadline: req.deadline, signal: req.signal, label: 'OpenAI' })) {
        if (typeof data?.model === 'string') model = data.model;
        const delta = data?.choices?.[0]?.delta;
        if (typeof delta?.content === 'string' && delta.content) {
          rawText += delta.content;
          yield { type: 'text', text: delta.content };
        }
        for (const fragment of Array.isArray(delta?.tool_calls) ? delta.tool_calls : []) {
          const index = typeof fragment.index === 'number' ? fragment.index : calls.length;
          const call = (calls[index] ??= { name: '', args: '' });
          if (fragment.id) call.id = fragment.id;
          if (fragment.function?.name) call.name += fragment.function.name;
          if (fragment.function?.arguments) call.args += fragment.function.arguments;
        }
        if (data?.usage) {
          usage = usageFromOpenAi(data.usage);
          if (usage) yield { type: 'usage', usage };
        }
      }
      if (req.signal?.aborted) return;
      const toolCalls: AiToolCall[] = calls.filter(Boolean).map((c) => ({ id: c.id, name: c.name, args: parseArgs(c.args) }));
      for (const call of toolCalls) yield { type: 'tool_call', call };
      const { text, json } = finish(req, rawText);
      yield {
        type: 'done',
        result: {
          ok: true, status, text, json, toolCalls, parts: replyParts(rawText, toolCalls), usage, ...info, model,
        },
      };
    }

    return { ok: response.ok, status, ...info, events };
  },
};
