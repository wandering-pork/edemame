import { describe, expect, it } from 'vitest';
import { summariseAiUsage } from './aiUsage';

describe('summariseAiUsage', () => {
  it('always lists the four AI features in order, zero when unused', () => {
    const s = summariseAiUsage([]);
    expect(s.scope).toBe('user');
    expect(s.lines.map(l => l.endpoint)).toEqual(['edie', 'eligibility', 'task_plan', 'passport_scan']);
    expect(s.lines.every(l => l.turns === 0 && l.tokens === 0 && l.limitHits === 0)).toBe(true);
    expect(summariseAiUsage(null, 'firm').scope).toBe('firm');
  });

  it('adds prompt and reply tokens, tolerates bigint strings, and totals', () => {
    const s = summariseAiUsage([
      { scope: 'firm', endpoint: 'edie', turns: 12, prompt_tokens: 50000, candidates_tokens: 3000, limit_hits: 1 },
      { scope: 'firm', endpoint: 'task_plan', turns: '2', prompt_tokens: '4000', candidates_tokens: '1500', limit_hits: '0' },
      { scope: 'firm', endpoint: 'unknown', turns: 99, prompt_tokens: 1, candidates_tokens: 1, limit_hits: 0 },
    ]);
    expect(s.scope).toBe('firm');
    expect(s.lines[0]).toMatchObject({ endpoint: 'edie', label: 'Edie messages', turns: 12, tokens: 53000, limitHits: 1 });
    expect(s.lines[2]).toMatchObject({ endpoint: 'task_plan', turns: 2, tokens: 5500 });
    expect(s.totalTurns).toBe(14);
    expect(s.totalTokens).toBe(58500);
  });

  it("E3: reads Edie's scope refusals and check failures, and 0 before the migration adds the columns", () => {
    const s = summariseAiUsage([
      { scope: 'user', endpoint: 'edie', turns: 9, prompt_tokens: 1, candidates_tokens: 1, limit_hits: 1, scope_refusals: '5', scope_check_failures: 2 },
    ]);
    expect(s.lines[0]).toMatchObject({ endpoint: 'edie', scopeRefusals: 5, scopeCheckFailures: 2 });
    const before = summariseAiUsage([{ scope: 'user', endpoint: 'edie', turns: 3, prompt_tokens: 1, candidates_tokens: 1, limit_hits: 0 }]);
    expect(before.lines[0]).toMatchObject({ scopeRefusals: 0, scopeCheckFailures: 0 });
  });
});
