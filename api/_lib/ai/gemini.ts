// Gemini adapter for the shared AI layer (U.7). Translates `AiRequest` to a generateContent body
// and the reply back to `AiResult`/stream events. Retries, fallback, timeouts, thinking level and
// streaming are all api/_lib/gemini.ts's (the transport), reused unchanged; this file only maps
// shapes. Env vars are the transport's: GEMINI_API_KEY, GEMINI_MODEL, GEMINI_FALLBACK_MODEL, etc.
//
// Gemini 3.8 rejects temperature/top_p/top_k: never add them here.
import { usageFromGemini } from '../aiPricing';
import {
  GEMINI_FALLBACK_MODEL,
  GEMINI_MODEL,
  GeminiStreamTimeout,
  callGemini,
  geminiCallInfo,
  readGeminiStream,
  streamGemini,
} from '../gemini';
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

export const GEMINI_PROVIDER_ID = 'gemini';

const ROLE: Record<AiMessage['role'], string> = { user: 'user', assistant: 'model', tool: 'function' };

/**
 * Gemini's function declarations use the OpenAPI-style upper-case types ("OBJECT", "STRING").
 * Tools are declared in the layer as plain JSON Schema, so `type` values are upper-cased on the way
 * out (recursively), which keeps the request exactly as it was before U.7.
 */
export function toGeminiToolSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(toGeminiToolSchema);
  if (!schema || typeof schema !== 'object') return schema;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === 'type' && typeof value === 'string') out[key] = value.toUpperCase();
    else if (key === 'properties' && value && typeof value === 'object') {
      out[key] = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, toGeminiToolSchema(v)]));
    } else if (key === 'items') out[key] = toGeminiToolSchema(value);
    else out[key] = value;
  }
  return out;
}

function toGeminiPart(part: AiPart): Record<string, unknown> {
  // A part that came from Gemini goes back exactly as it arrived (thoughtSignature and all).
  if ((part.type === 'text' || part.type === 'tool_call') && part.providerData?.[GEMINI_PROVIDER_ID]) {
    return part.providerData[GEMINI_PROVIDER_ID] as Record<string, unknown>;
  }
  switch (part.type) {
    case 'text':
      return { text: part.text };
    case 'image':
      return { inlineData: { mimeType: part.mimeType, data: part.data } };
    case 'tool_call':
      return { functionCall: { name: part.call.name, args: part.call.args } };
    case 'tool_result':
      return { functionResponse: { name: part.name, response: part.result } };
  }
}

/** The generateContent request body for `req`. Exported for tests. */
export function buildGeminiBody(req: AiRequest): Record<string, unknown> {
  const messages = req.messages.map((m) => ({ role: m.role, parts: [...m.parts] }));
  if (req.images?.length) {
    const imageParts: AiPart[] = req.images.map((img) => ({ type: 'image', mimeType: img.mimeType, data: img.data }));
    const lastUser = [...messages].reverse().find((m) => m.role === 'user');
    if (lastUser) lastUser.parts.push(...imageParts);
    else messages.push({ role: 'user', parts: imageParts });
  }

  const body: Record<string, unknown> = {};
  if (req.system) body.systemInstruction = { parts: [{ text: req.system }] };
  body.contents = messages.map((m) => ({ role: ROLE[m.role], parts: m.parts.map(toGeminiPart) }));
  if (req.tools?.length) {
    body.tools = [{
      functionDeclarations: req.tools.map((t) => ({
        name: t.name,
        description: t.description,
        parameters: toGeminiToolSchema(t.parameters),
      })),
    }];
  }
  const generationConfig: Record<string, unknown> = {};
  if (req.jsonSchema) {
    generationConfig.responseMimeType = 'application/json';
    generationConfig.responseSchema = req.jsonSchema;
  }
  if (req.maxOutputTokens) generationConfig.maxOutputTokens = req.maxOutputTokens;
  if (Object.keys(generationConfig).length > 0) body.generationConfig = generationConfig;
  return body;
}

function toUsage(usageMetadata: unknown): AiResultUsage | null {
  if (!usageMetadata || typeof usageMetadata !== 'object') return null;
  const total = (usageMetadata as Record<string, unknown>).totalTokenCount;
  return {
    ...usageFromGemini(usageMetadata),
    totalTokens: typeof total === 'number' && Number.isFinite(total) && total >= 0 ? Math.round(total) : null,
  };
}

/** Converts one raw Gemini part; null for thought summaries, which aren't part of the reply. */
function fromGeminiPart(raw: any): AiPart | null {
  if (!raw || typeof raw !== 'object' || raw.thought) return null;
  const providerData = { [GEMINI_PROVIDER_ID]: raw };
  if (raw.functionCall) {
    const call: AiToolCall = { name: String(raw.functionCall.name ?? ''), args: raw.functionCall.args ?? {} };
    return { type: 'tool_call', call, providerData };
  }
  return { type: 'text', text: typeof raw.text === 'string' ? raw.text : '', providerData };
}

/** Collects parts into the result's text / toolCalls / parts. */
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

function parseJson(req: AiRequest, text: string): unknown {
  if (!req.jsonSchema) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

const apiKey = () => process.env.GEMINI_API_KEY ?? '';

export const geminiProvider: AiProvider = {
  id: GEMINI_PROVIDER_ID,
  isConfigured: () => !!process.env.GEMINI_API_KEY,
  defaultModels: () => ({ primary: GEMINI_MODEL, fallback: GEMINI_FALLBACK_MODEL }),
  // A per-feature Gemini model still falls back to GEMINI_FALLBACK_MODEL (none if they're equal).
  modelsFor: (model) => ({ primary: model, fallback: GEMINI_FALLBACK_MODEL }),

  async generate(req: AiRequest, models: AiModelChoice): Promise<AiResult> {
    const response = await callGemini(apiKey(), buildGeminiBody(req), { deadline: req.deadline, signal: req.signal, models });
    const info = geminiCallInfo(response);
    const failed: AiResult = {
      ok: false, status: response.status, text: '', json: null, toolCalls: [], parts: [], usage: null, ...info,
    };
    if (!response.ok) return failed;

    let data: any;
    try {
      data = await response.json();
    } catch (error) {
      throw new AiResponseError(`Unreadable Gemini response: ${String(error)}`, info);
    }
    const reply = new ReplyBuilder();
    for (const raw of data?.candidates?.[0]?.content?.parts ?? []) {
      const part = fromGeminiPart(raw);
      if (part) reply.add(part);
    }
    return {
      ok: true,
      status: response.status,
      text: reply.text,
      json: parseJson(req, reply.text),
      toolCalls: reply.toolCalls,
      parts: reply.parts,
      usage: toUsage(data?.usageMetadata),
      ...info,
    };
  },

  async stream(req: AiRequest, models: AiModelChoice): Promise<AiStream> {
    const response = await streamGemini(apiKey(), buildGeminiBody(req), { deadline: req.deadline, signal: req.signal, models });
    const info = geminiCallInfo(response);
    const status = response.status;

    async function* events(): AsyncGenerator<AiStreamEvent, void, undefined> {
      if (!response.ok) return;
      const reply = new ReplyBuilder();
      let usage: AiResultUsage | null = null;
      try {
        for await (const chunk of readGeminiStream(response, { deadline: req.deadline, signal: req.signal })) {
          // Gemini repeats usageMetadata on stream chunks; the last one has the call's final counts.
          const chunkUsage = toUsage(chunk?.usageMetadata);
          if (chunkUsage) {
            usage = chunkUsage;
            yield { type: 'usage', usage };
          }
          for (const raw of chunk?.candidates?.[0]?.content?.parts ?? []) {
            const part = fromGeminiPart(raw);
            if (!part) continue;
            reply.add(part);
            if (part.type === 'tool_call') yield { type: 'tool_call', call: part.call };
            else if (part.type === 'text' && part.text) yield { type: 'text', text: part.text };
          }
        }
      } catch (error) {
        if (error instanceof GeminiStreamTimeout) throw new AiStreamTimeout(error.message);
        throw error;
      }
      // Stopped by the caller: no `done`, the reply is incomplete.
      if (req.signal?.aborted) return;
      yield {
        type: 'done',
        result: {
          ok: true, status, text: reply.text, json: parseJson(req, reply.text), toolCalls: reply.toolCalls,
          parts: reply.parts, usage, ...info,
        },
      };
    }

    return { ok: response.ok, status, ...info, events };
  },
};
