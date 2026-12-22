import { describe, expect, it } from 'vitest';
import type { Case, RuleApplication, RuleChange } from '../types';
import { affectedCases, buildRuleAlerts, buildRuleTask, visibleRules } from './ruleUpdates';

const rule = (over: Partial<RuleChange> = {}): RuleChange => ({
  id: 'r1', title: 'Funds go up', summary: 's', kind: 'evidence', subclasses: ['500'], jurisdiction: 'AU', appliesTo: 'new_applications',
  sourceName: 'Home Affairs', sourceUrl: 'https://example.gov.au', quote: 'q', taskTitle: 'Check funds', status: 'published', publishedAt: '2026-12-20T00:00:00+00:00', ...over,
});
const c = (id: string, stage: Case['stage'], visaSubclass = '500') => ({ id, title: id, stage, visaSubclass, caseOwner: 'mei' } as Case);
const cases = [c('lodged', 'lodged'), c('prep', 'preparing'), c('closed', 'closed'), c('partner', 'preparing', '820')];
const sub = (x: Case) => x.visaSubclass;
const app: RuleApplication = { id: 'a', ruleChangeId: 'r1', caseId: 'prep', taskId: 't', appliedAt: '2026-12-21T00:00:00Z' };
const now = new Date('2026-12-22T00:00:00Z');

describe('affectedCases', () => {
  const ticks = (r: RuleChange, apps: RuleApplication[] = []) => affectedCases(r, cases, sub, apps).map(a => [a.caseItem.id, a.preselected]);
  it('lists open cases for that visa, ticking only those not lodged for new-application rules', () => {
    expect(ticks(rule())).toEqual([['prep', true], ['lodged', false]]);
  });
  it('ticks lodged cases too when the rule covers them, and nothing when it is unknown', () => {
    expect(ticks(rule({ appliesTo: 'lodged_too' }))).toEqual([['prep', true], ['lodged', true]]);
    expect(ticks(rule({ appliesTo: 'unknown' }))).toEqual([['prep', false], ['lodged', false]]);
  });
  it('never ticks a case that already has the task', () => {
    expect(ticks(rule(), [app])[0]).toEqual(['prep', false]);
  });
});

it('a withdrawn rule only stays visible to a firm that acted on it', () => {
  const w = rule({ status: 'withdrawn' });
  expect(visibleRules([w], [], [])).toEqual([]);
  expect(visibleRules([w], [], [app])).toEqual([w]);
});

it('the task goes to the case owner and names its source', () => {
  const t = buildRuleTask(rule(), cases[1], '2026-12-22', () => 't');
  expect(t).toMatchObject({ title: 'Check funds', assignedTo: 'mei', date: '2026-12-29', caseId: 'prep' });
  expect(t.description).toContain('https://example.gov.au');
});

describe('buildRuleAlerts', () => {
  const ids = (r: RuleChange, apps: RuleApplication[] = [], have: { id: string }[] = [], list = cases) =>
    buildRuleAlerts([r], list, sub, [], apps, have, 'me', now).map(n => n.id);
  it('notifies once about a recent rule that touches an open case', () => {
    expect(ids(rule())).toEqual(['rule:r1:me']);
    expect(ids(rule(), [], [{ id: 'rule:r1:me' }])).toEqual([]);
  });
  it('stays quiet for old, handled, withdrawn or irrelevant rules', () => {
    expect(ids(rule({ publishedAt: '2026-10-01T00:00:00Z' }))).toEqual([]);
    expect(ids(rule(), [app])).toEqual([]);
    expect(ids(rule({ status: 'withdrawn' }))).toEqual([]);
    expect(ids(rule(), [], [], [cases[3]])).toEqual([]);
  });
});
