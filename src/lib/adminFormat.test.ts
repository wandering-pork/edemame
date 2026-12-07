import { describe, expect, it } from 'vitest';
import {
  accountLabel,
  filterAccounts,
  formatBytes,
  formatPercent,
  formatUsd,
  sortAccounts,
  totalsBy,
  totalsByDay,
  utcDay,
  utcMonth,
} from './adminFormat';
import type { AdminAccountRow, AdminAiCostDay } from '../services/adminApi';

const row = (over: Partial<AdminAccountRow>): AdminAccountRow => ({
  account_kind: 'firm',
  account_id: '00000000-0000-4000-8000-000000000000',
  firm_name: 'Acme',
  storage_mode: 'cloud',
  members: 1,
  cases_opened: 0,
  active_users: 0,
  ai_calls: 0,
  ai_failures: 0,
  ai_cost_usd: 0,
  ai_calls_unpriced: 0,
  last_active: null,
  ...over,
});

describe('adminFormat', () => {
  it('labels accounts without personal details', () => {
    expect(accountLabel('firm', 'abcdef12-0000', 'Acme Migration', 'cloud')).toBe('Acme Migration');
    expect(accountLabel('firm', 'abcdef12-0000', null, 'cloud')).toBe('Unnamed firm · abcdef12');
    expect(accountLabel('user', 'abcdef12-0000', null, 'local')).toBe('Solo (local) · abcdef12');
    expect(accountLabel('user', 'abcdef12-0000', null, 'cloud')).toBe('Solo (no firm yet) · abcdef12');
  });

  it('formats money, percentages and bytes', () => {
    expect(formatUsd(1.234)).toBe('$1.23');
    expect(formatUsd('0.0012')).toBe('$0.0012');
    expect(formatUsd(null)).toBe('$0.00');
    expect(formatPercent(0.1234)).toBe('12.3%');
    expect(formatPercent(null)).toBe('—');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
  });

  it('sorts and searches accounts', () => {
    const rows = [
      row({ account_id: 'b', firm_name: 'Beta', ai_cost_usd: 2 }),
      row({ account_id: 'a', firm_name: 'Alpha', ai_cost_usd: 5 }),
      row({ account_id: 'c1234567-x', account_kind: 'user', firm_name: null, storage_mode: 'local', ai_cost_usd: 1 }),
    ];
    expect(sortAccounts(rows, 'ai_cost_usd', 'desc').map((r) => r.account_id)).toEqual(['a', 'b', 'c1234567-x']);
    expect(sortAccounts(rows, 'name', 'asc').map((r) => r.account_id)).toEqual(['a', 'b', 'c1234567-x']);
    expect(filterAccounts(rows, 'alp').map((r) => r.account_id)).toEqual(['a']);
    expect(filterAccounts(rows, 'solo').map((r) => r.account_id)).toEqual(['c1234567-x']);
    expect(filterAccounts(rows, 'C1234').map((r) => r.account_id)).toEqual(['c1234567-x']);
    expect(filterAccounts(rows, '  ')).toHaveLength(3);
  });

  it('totals AI cost rows by day and by feature', () => {
    const d = (day: string, feature: string, model: string, cost: number, calls: number): AdminAiCostDay => ({
      day, feature, model, calls, failures: 0, unpriced_calls: 0, input_tokens: 0, cached_tokens: 0, output_tokens: 0, cost_usd: cost,
    });
    const rows = [d('2026-12-02', 'edie', 'm1', 1, 2), d('2026-12-01', 'edie', 'm2', 2, 1), d('2026-12-02', 'task_plan', 'm1', 0.5, 1)];
    expect(totalsByDay(rows).map((t) => [t.day, t.cost, t.calls])).toEqual([['2026-12-01', 2, 1], ['2026-12-02', 1.5, 3]]);
    expect(totalsBy(rows, 'feature').map((t) => [t.key, t.cost])).toEqual([['edie', 3], ['task_plan', 0.5]]);
    expect(totalsBy(rows, 'model').map((t) => t.key)).toEqual(['m2', 'm1']);
  });

  it('computes UTC months and days', () => {
    const d = new Date('2026-01-15T03:00:00Z');
    expect(utcMonth(d)).toBe('2026-01');
    expect(utcMonth(d, -1)).toBe('2025-12');
    expect(utcDay(d, -29)).toBe('2025-12-17');
  });
});
