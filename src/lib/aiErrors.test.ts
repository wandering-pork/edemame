import { describe, expect, it } from 'vitest';
import {
  AI_BUSY_FALLBACK_MESSAGE,
  AI_LIMIT_FALLBACK_MESSAGE,
  AiBusyError,
  readAiNotice,
  aiErrorMessage,
  readAiBusyMessage,
  throwForAiResponse,
} from './aiErrors';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('readAiBusyMessage', () => {
  it("returns the server's message for ai_busy", async () => {
    expect(await readAiBusyMessage(json(503, { code: 'ai_busy', error: 'Busy, try later.' }))).toBe('Busy, try later.');
  });

  it('falls back to the default message when ai_busy has no text', async () => {
    expect(await readAiBusyMessage(json(503, { code: 'ai_busy' }))).toBe(AI_BUSY_FALLBACK_MESSAGE);
  });

  it('treats a non-JSON gateway timeout as busy', async () => {
    expect(await readAiBusyMessage(new Response('An error occurred', { status: 504 }))).toBe(AI_BUSY_FALLBACK_MESSAGE);
  });

  it('returns null for other failures', async () => {
    expect(await readAiBusyMessage(json(502, { code: 'ai_error', error: 'nope' }))).toBeNull();
    expect(await readAiBusyMessage(json(400, { error: 'Missing required fields' }))).toBeNull();
  });
});

describe('throwForAiResponse / aiErrorMessage', () => {
  it('throws AiBusyError for busy responses, shown as-is', async () => {
    const err = await throwForAiResponse(json(503, { code: 'ai_busy', error: 'Busy.' }), 'Generic').catch(e => e);
    expect(err).toBeInstanceOf(AiBusyError);
    expect(aiErrorMessage(err, 'Generic')).toBe('Busy.');
  });

  it('throws a plain Error otherwise, shown as the caller fallback', async () => {
    const err = await throwForAiResponse(json(500, { error: 'boom' }), 'Generic').catch(e => e);
    expect(err).not.toBeInstanceOf(AiBusyError);
    expect(aiErrorMessage(err, 'Caller fallback')).toBe('Caller fallback');
  });
});

describe('AI limits and kill switches (Edie guardrails E2)', () => {
  it('reads a 429 ai_limit as a show-as-is notice', async () => {
    const msg = "You've reached Edie's hourly limit. Try again in 12 minutes.";
    expect(await readAiNotice(json(429, { code: 'ai_limit', error: msg, retryAfterSeconds: 700 }))).toEqual({ code: 'ai_limit', message: msg });
    expect(await readAiBusyMessage(json(429, { code: 'ai_limit', error: msg }))).toBe(msg);
  });

  it('reads a 503 ai_disabled as a show-as-is notice', async () => {
    expect(await readAiNotice(json(503, { code: 'ai_disabled', error: 'Edie is temporarily unavailable. Please try again later.' })))
      .toEqual({ code: 'ai_disabled', message: 'Edie is temporarily unavailable. Please try again later.' });
  });

  it('treats a bare 429 as a limit', async () => {
    expect(await readAiNotice(new Response('Too Many Requests', { status: 429 }))).toEqual({ code: 'ai_limit', message: AI_LIMIT_FALLBACK_MESSAGE });
  });

  it('throwForAiResponse carries the limit message and code, so inline errors show it', async () => {
    const msg = "You've reached the daily limit for AI task plans. Try again in about 3 hours.";
    const err = await throwForAiResponse(json(429, { code: 'ai_limit', error: msg }), 'Generic').catch(e => e);
    expect(err).toBeInstanceOf(AiBusyError);
    expect(err.code).toBe('ai_limit');
    expect(aiErrorMessage(err, 'Generic')).toBe(msg);
  });
});
