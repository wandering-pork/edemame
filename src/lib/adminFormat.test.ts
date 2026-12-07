import { describe, expect, it } from 'vitest';
import {
  accountLabel,
  areaLabel,
  describeEvent,
  filterAccounts,
  filterPeople,
  formatRelative,
  latest,
  nextSetupStep,
  pageLabel,
  personLabel,
  setupSteps,
  stepConversion,
  formatBytes,
  formatPercent,
  formatUsd,
  sortAccounts,
  totalsBy,
  totalsByDay,
  utcDay,
  utcMonth,
} from './adminFormat';
import type { AdminAccountRow, AdminAiCostDay, AdminPerson } from '../services/adminApi';

const row = (over: Partial<AdminAccountRow>): AdminAccountRow => ({
  account_kind: 'firm',
  account_id: '00000000-0000-4000-8000-000000000000',
  firm_name: 'Acme',
  holder_name: null,
  holder_email: null,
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
  it('labels firms by name and solo accounts by the person behind them', () => {
    expect(accountLabel('firm', 'abcdef12-0000', 'Acme Migration', 'cloud')).toBe('Acme Migration');
    expect(accountLabel('firm', 'abcdef12-0000', null, 'cloud')).toBe('Unnamed firm abcdef12');
    expect(accountLabel('user', 'abcdef12-0000', null, 'local', { name: 'Mei Tanaka', email: 'mei@example.com' })).toBe('Mei Tanaka');
    expect(accountLabel('user', 'abcdef12-0000', null, 'local', { name: '  ', email: 'mei@example.com' })).toBe('mei@example.com');
    expect(accountLabel('user', 'abcdef12-0000', null, 'local')).toBe('Solo account abcdef12');
    expect(personLabel(null, null, 'abcdef12-0000')).toBe('User abcdef12');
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
      row({ account_id: 'c1234567-x', account_kind: 'user', firm_name: null, holder_name: 'Zara Okoye', holder_email: 'zara@example.com', storage_mode: 'local', ai_cost_usd: 1 }),
    ];
    expect(sortAccounts(rows, 'ai_cost_usd', 'desc').map((r) => r.account_id)).toEqual(['a', 'b', 'c1234567-x']);
    expect(sortAccounts(rows, 'name', 'asc').map((r) => r.account_id)).toEqual(['a', 'b', 'c1234567-x']);
    expect(filterAccounts(rows, 'alp').map((r) => r.account_id)).toEqual(['a']);
    expect(filterAccounts(rows, 'zara@').map((r) => r.account_id)).toEqual(['c1234567-x']);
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

  const person = (over: Partial<AdminPerson>): AdminPerson => ({
    user_id: '00000000-0000-4000-8000-000000000001',
    email: 'priya@example.com',
    full_name: 'Priya Raman',
    signed_up_at: '2026-12-01T00:00:00Z',
    email_confirmed: true,
    invited: false,
    last_sign_in_at: null,
    onboarded: true,
    storage_mode: 'cloud',
    firm_id: null,
    firm_name: 'Raman Migration',
    firm_role: 'owner',
    firm_count: 1,
    has_client: false,
    has_case: false,
    has_ai: false,
    last_event_at: null,
    events_30d: 0,
    ai_calls_30d: 0,
    days_active_30d: 0,
    tracking_opted_out: false,
    ...over,
  });
  const NOW = Date.parse('2026-12-09T00:00:00Z');

  it('works out a person\'s setup path and next step', () => {
    const p = person({ has_client: true });
    expect(setupSteps(p, NOW).map((s) => s.done)).toEqual([true, true, true, false, false, false]);
    expect(nextSetupStep(p, NOW)?.key).toBe('case');
    const back = person({ has_client: true, has_case: true, has_ai: true, last_sign_in_at: '2026-12-05T00:00:00Z' });
    expect(nextSetupStep(back, NOW)).toBeNull();
  });

  it('filters people by segment and search', () => {
    const rows = [
      person({ user_id: 'a', email_confirmed: false }),
      person({ user_id: 'b', has_case: true, events_30d: 4 }),
      person({ user_id: 'c', full_name: 'Tom Ngata', email: 'tom@example.com', firm_name: null }),
    ];
    expect(filterPeople(rows, '', 'unconfirmed', NOW).map((p) => p.user_id)).toEqual(['a']);
    expect(filterPeople(rows, '', 'stuck', NOW).map((p) => p.user_id)).toEqual(['c']);
    expect(filterPeople(rows, '', 'active', NOW).map((p) => p.user_id)).toEqual(['b']);
    expect(filterPeople(rows, 'NGATA', 'all', NOW).map((p) => p.user_id)).toEqual(['c']);
  });

  it('describes events in plain words', () => {
    expect(describeEvent({ type: 'page_viewed', page: 'templates', feature: null, ok: null })).toBe('opened Templates');
    expect(describeEvent({ type: 'page_viewed', page: 'case_details', feature: null, ok: null })).toBe('opened a case');
    expect(describeEvent({ type: 'ai_call', page: null, feature: 'edie', ok: true })).toBe('used Edie');
    expect(describeEvent({ type: 'ai_call', page: null, feature: 'eligibility', ok: false })).toBe('Eligibility check failed');
    expect(describeEvent({ type: 'client_created', page: null, feature: null, ok: null })).toBe('added a client');
    expect(pageLabel('nope')).toBe('a page');
    expect(areaLabel('case_details')).toBe('Case details');
  });

  it('formats relative times and picks the latest timestamp', () => {
    expect(formatRelative(null, NOW)).toBe('Never');
    expect(formatRelative('2026-12-08T23:59:30Z', NOW)).toBe('just now');
    expect(formatRelative('2026-12-08T21:00:00Z', NOW)).toBe('3 h ago');
    expect(formatRelative('2026-12-06T00:00:00Z', NOW)).toBe('3 days ago');
    expect(formatRelative('2026-10-01T00:00:00Z', NOW)).toBe('2026-10-01');
    expect(latest('2026-12-01T00:00:00Z', '2026-12-03T00:00:00Z')).toBe('2026-12-03T00:00:00Z');
    expect(latest(null, '2026-12-03T00:00:00Z')).toBe('2026-12-03T00:00:00Z');
    expect(latest(null, null)).toBeNull();
  });

  it('computes step conversion', () => {
    expect(stepConversion(5, null)).toBeNull();
    expect(stepConversion(3, 0)).toBeNull();
    expect(stepConversion(3, 4)).toBe(0.75);
  });
});
