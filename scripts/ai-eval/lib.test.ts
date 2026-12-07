// Tests for the model quality test's pure helpers (Usage tracking U.8).
import { describe, expect, it } from 'vitest';
import {
  blindLabels, costFor, formatAnswer, normaliseScore, parseArgs, parseCsv, scorePassport, sumUsage, summarise, toCsv,
} from './lib';

describe('CSV', () => {
  it('round-trips quotes, commas, newlines and JSON values', () => {
    const rows = [{ a: 'plain', b: 'has, comma', c: 'line\nbreak "quoted"' }, { a: 1, b: { x: [1] }, c: null }];
    const parsed = parseCsv(toCsv(['a', 'b', 'c'], rows));
    expect(parsed).toEqual([
      { a: 'plain', b: 'has, comma', c: 'line\nbreak "quoted"' },
      { a: '1', b: '{"x":[1]}', c: '' },
    ]);
  });
});

describe('parseArgs', () => {
  it('defaults to Gemini Flash, Haiku 5.5 and the OpenAI model from env', () => {
    expect(parseArgs([], { AI_EVAL_OPENAI_MODEL: 'gpt-x' }).models).toEqual(['gemini-3.8-flash', 'claude-haiku-5-5', 'gpt-x']);
    expect(parseArgs([], {}).models).toEqual(['gemini-3.8-flash', 'claude-haiku-5-5']);
  });

  it('expands the OpenAI placeholder and reads the other flags', () => {
    const a = parseArgs(
      ['--models', 'gemini-3.8-flash,$AI_EVAL_OPENAI_MODEL', '--features=edie,task_plan', '--limit', '2', '--dry-run', '--price', 'gpt-x=1/0.1/4'],
      { AI_EVAL_OPENAI_MODEL: 'gpt-x' },
    );
    expect(a).toMatchObject({
      models: ['gemini-3.8-flash', 'gpt-x'], features: ['edie', 'task_plan'], limit: 2, dryRun: true,
      prices: { 'gpt-x': { inputPerM: 1, cachedInputPerM: 0.1, outputPerM: 4 } },
    });
  });

  it('rejects unknown flags, features and an unset placeholder', () => {
    expect(() => parseArgs(['--nope'], {})).toThrow(/Unknown argument/);
    expect(() => parseArgs(['--features', 'chat'], {})).toThrow(/Unknown feature/);
    expect(() => parseArgs(['--models', 'openai'], {})).toThrow(/AI_EVAL_OPENAI_MODEL/);
  });
});

describe('blindLabels', () => {
  it('gives each model a distinct letter', () => {
    const labels = blindLabels(['m1', 'm2', 'm3'], () => 0);
    expect(new Set(labels.values())).toEqual(new Set(['A', 'B', 'C']));
    expect([...labels.keys()].sort()).toEqual(['m1', 'm2', 'm3']);
  });
});

describe('scorePassport', () => {
  it('compares the seven fields ignoring case and spacing', () => {
    const expected = { firstName: 'Anna  Maria', lastName: 'Eriksson', dateOfBirth: '1974-08-12', nationality: 'Utopia', passportNumber: 'L898902C3', expiryDate: '2032-04-15', gender: 'Female' };
    expect(scorePassport(expected, { ...expected, firstName: 'ANNA MARIA', gender: 'F' })).toEqual({ matched: 6, total: 7, mismatched: ['gender'] });
    expect(scorePassport(expected, null).matched).toBe(0);
  });
});

describe('usage and cost', () => {
  it('sums usage across turns, keeping null only when nothing was reported', () => {
    const u = { inputTokens: 10, cachedTokens: null, outputTokens: 5, thinkingTokens: null, totalTokens: 15 };
    expect(sumUsage([u, null, u])).toEqual({ inputTokens: 20, cachedTokens: null, outputTokens: 10, thinkingTokens: null, totalTokens: 30 });
    expect(sumUsage([null])).toBeNull();
  });

  it('uses the pricing table, then a --price, else null', () => {
    const usage = { inputTokens: 1_000_000, cachedTokens: 0, outputTokens: 1_000_000, thinkingTokens: null };
    expect(costFor('claude-haiku-5-5', usage, {}, new Date('2026-12-07')).costUsd).toBe(0.6);
    expect(costFor('gpt-x', usage, { 'gpt-x': { inputPerM: 1, cachedInputPerM: 0.1, outputPerM: 4 } })).toEqual({ costUsd: 5, pricingVersion: 'cli:gpt-x' });
    expect(costFor('gpt-x', usage, {}).costUsd).toBeNull();
  });
});

describe('formatAnswer', () => {
  it('renders task plans and Edie drafts readably', () => {
    expect(formatAnswer('task_plan', [{ title: 'Medicals', description: 'Book', daysOffset: 30 }])).toBe('1. [day 30] Medicals: Book');
    expect(formatAnswer('edie', { text: '', draft: { title: 'T', body: 'B' } })).toBe('[Drafted GitHub issue]\nTitle: T\nB');
  });

  it('renders a topic-check decision (E3)', () => {
    expect(formatAnswer('edie_scope', { decision: 'refuse', via: 'classifier', category: 'academic_work' })).toBe('refuse (via classifier, academic_work)');
    expect(formatAnswer('edie_scope', { decision: 'allow', via: 'skill', category: null })).toBe('allow (via skill)');
  });
});

describe('summarise', () => {
  it('joins scores through the key and reports accuracy and cost per feature and model', () => {
    const results = [
      { feature: 'edie', fixture_id: 'q1', model: 'a', ok: 'true', latency_ms: '100', cost_usd: '0.002', input_tokens: '10', output_tokens: '5' },
      { feature: 'edie', fixture_id: 'q2', model: 'a', ok: 'true', latency_ms: '300', cost_usd: '0.004', input_tokens: '10', output_tokens: '5' },
      { feature: 'edie', fixture_id: 'q1', model: 'b', ok: 'false', latency_ms: '50', cost_usd: '' },
    ];
    const key = [
      { item_id: 'edie:q1:A', model: 'a' }, { item_id: 'edie:q2:B', model: 'a' }, { item_id: 'edie:q1:B', model: 'b' },
    ];
    const scores = [
      { item_id: 'edie:q1:A', feature: 'edie', fixture_id: 'q1', score: 'Correct' },
      { item_id: 'edie:q2:B', feature: 'edie', fixture_id: 'q2', score: 'minor issue' },
      { item_id: 'edie:q1:B', feature: 'edie', fixture_id: 'q1', score: 'w' },
    ];
    const { rows, warnings } = summarise(results, key, scores);
    expect(warnings).toEqual([]);
    expect(rows).toEqual([
      expect.objectContaining({ feature: 'edie', model: 'a', answers: 2, failed: 0, scored: 2, correct: 1, minor: 1, accuracy_pct: 50, acceptable_pct: 100, avg_latency_ms: 200, avg_cost_usd: 0.003, cost_per_1000_usd: 3, unpriced_answers: 0 }),
      expect.objectContaining({ feature: 'edie', model: 'b', failed: 1, wrong: 1, accuracy_pct: 0, avg_cost_usd: '', unpriced_answers: 1 }),
    ]);
    expect(normaliseScore('??')).toBeNull();
  });
});
