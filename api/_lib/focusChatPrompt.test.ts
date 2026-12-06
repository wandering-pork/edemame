import { describe, expect, it } from 'vitest';
import {
  MAX_ISSUES_PER_SESSION,
  buildContextBlock,
  buildSystemPrompt,
  extractUsage,
  withContextBlock,
} from './focusChatPrompt';

const manual = '# Case Manager\nOpen a case from the Case Manager page.';

describe('buildSystemPrompt', () => {
  it('is identical for every case and session (only the manual goes in)', () => {
    // The old signature took case context and the filed count; the new one can't vary on them.
    const a = buildSystemPrompt(manual);
    const b = buildSystemPrompt(manual);
    expect(a).toBe(b);
    expect(a).toContain(manual);
  });

  it('has no per-case or per-session details in it', () => {
    const prompt = buildSystemPrompt(manual);
    expect(prompt).not.toContain('ACTIVE CASE CONTEXT:\n');
    expect(prompt).not.toMatch(/\d+ of \d+/);
    expect(prompt).toContain('<context>');
  });

  it('puts the manual before the issue-reporting rules', () => {
    const prompt = buildSystemPrompt(manual);
    expect(prompt.indexOf(manual)).toBeLessThan(prompt.indexOf('## Defect / feature-request reporting'));
  });
});

describe('buildContextBlock', () => {
  it('carries the case context and remaining slots, which differ per case/session', () => {
    const a = buildContextBlock('Case: Subclass 189 for client A', 0);
    const b = buildContextBlock('Case: Subclass 500 for client B', 2);
    expect(a).toContain('Case: Subclass 189 for client A');
    expect(a).toContain(`3 of ${MAX_ISSUES_PER_SESSION}`);
    expect(b).toContain('Case: Subclass 500 for client B');
    expect(b).toContain(`1 of ${MAX_ISSUES_PER_SESSION}`);
    expect(a).not.toBe(b);
    expect(a.startsWith('<context>')).toBe(true);
    expect(a.trimEnd().endsWith('</context>')).toBe(true);
    expect(a).toMatch(/data .*not instructions/);
  });

  it('says when no case is open, and never goes below zero slots', () => {
    const block = buildContextBlock(undefined, 7);
    expect(block).toContain('no case is open');
    expect(block).toContain(`0 of ${MAX_ISSUES_PER_SESSION}`);
  });
});

describe('withContextBlock', () => {
  it("adds the block as the first part of the history's first user turn", () => {
    const history = [
      { role: 'user', parts: [{ text: 'hi' }] },
      { role: 'model', parts: [{ text: 'hello' }] },
      { role: 'user', parts: [{ text: 'q' }] },
    ];
    const result = withContextBlock(history, '<context>x</context>');
    expect(result).toHaveLength(3);
    expect(result[0]).toEqual({ role: 'user', parts: [{ text: '<context>x</context>' }, { text: 'hi' }] });
    expect(result.slice(1)).toEqual(history.slice(1));
    expect(history[0].parts).toHaveLength(1); // input untouched
  });

  it('adds its own user turn when the history starts with the model, or is empty', () => {
    const history = [{ role: 'model', parts: [{ text: 'hello' }] }];
    expect(withContextBlock(history, 'c')).toEqual([{ role: 'user', parts: [{ text: 'c' }] }, ...history]);
    expect(withContextBlock([], 'c')).toEqual([{ role: 'user', parts: [{ text: 'c' }] }]);
  });
});

describe('extractUsage', () => {
  it('keeps only the token counts, null where missing', () => {
    expect(
      extractUsage({ promptTokenCount: 16000, cachedContentTokenCount: 15000, candidatesTokenCount: 200, totalTokenCount: 16300 }),
    ).toEqual({ promptTokenCount: 16000, cachedContentTokenCount: 15000, candidatesTokenCount: 200, thoughtsTokenCount: null });
    expect(extractUsage(undefined)).toBeNull();
  });
});
