import { describe, expect, it } from 'vitest';
import type { Case, Client, Deadline, VisaGrant } from '../types';
import { allDeadlines } from './deadlines';
import { buildDeadlineAlerts, deadlineAlertId } from './deadlineAlerts';
import { currentVisas, validateVisaGrant, visaExpiryRows } from './visaGrants';

const today = new Date(2026, 11, 22);
const g = (id: string, clientId: string, over: Partial<VisaGrant> = {}): VisaGrant =>
  ({ id, clientId, visaSubclass: '500', conditions: [], createdAt: '2026-01-01T00:00:00Z', ...over });
const clients = [{ id: 'a', name: 'Arjun' }, { id: 'b', name: 'Bea' }] as Client[];

it('a newer visa replaces the older one', () => {
  const list = [g('1', 'a', { grantedOn: '2024-01-01' }), g('2', 'a', { grantedOn: '2026-01-01' }), g('3', 'b')];
  expect(currentVisas(list).map(x => x.id)).toEqual(['2', '3']);
});

describe('visaExpiryRows', () => {
  const list = [g('1', 'a', { expiresOn: '2027-01-14' }), g('2', 'b', { expiresOn: '2027-06-30' })];
  it('filters by window, soonest first', () => {
    expect(visaExpiryRows(list, clients, [], '3m', today).map(r => [r.client.name, r.daysLeft])).toEqual([['Arjun', 23]]);
    expect(visaExpiryRows(list, clients, [], '12m', today)).toHaveLength(2);
  });
  it('keeps expired visas in view, and shows no-end-date ones only under All', () => {
    const odd = [g('1', 'a', { expiresOn: '2026-12-01' }), g('2', 'b')];
    expect(visaExpiryRows(odd, clients, [], '3m', today).map(r => r.daysLeft)).toEqual([-21]);
    expect(visaExpiryRows(odd, clients, [], 'all', today).map(r => r.daysLeft)).toEqual([-21, null]);
  });
  it('links an open case for that person, not a closed one', () => {
    const cases = [{ id: 'old', clientId: 'a', stage: 'closed' }, { id: 'new', clientId: 'x', applicantId: 'a', stage: 'draft' }] as Case[];
    expect(visaExpiryRows(list, clients, cases, '3m', today)[0].openCase?.id).toBe('new');
  });
});

it('validates dates', () => {
  expect(validateVisaGrant({ visaSubclass: '500', noEndDate: false })).toMatch(/expiry/);
  expect(validateVisaGrant({ visaSubclass: '500', grantedOn: '2027-01-02', expiresOn: '2027-01-01', noEndDate: false })).toMatch(/before/);
  expect(validateVisaGrant({ visaSubclass: '189', noEndDate: true })).toBeNull();
});

describe('visa expiry reminders', () => {
  const at = (iso: string, now = today) => allDeadlines([], clients, [g('1', 'a', { expiresOn: iso })], now);
  const ids = (iso: string) => buildDeadlineAlerts(at(iso), [], today, 'me').map(n => n.id);
  it('come at 6 months, 2 months, then the last two weeks, one at a time', () => {
    expect(ids('2027-08-01')).toEqual([]);
    expect(ids('2027-06-22')).toEqual(['deadline:visa:1:6m:me']);
    expect(ids('2027-02-22')).toEqual(['deadline:visa:1:2m:me']);
    expect(ids('2026-12-27')).toEqual(['deadline:visa:1:7:me']);
  });
  it('drop off two weeks after expiry', () => {
    expect(at('2026-12-10')).toHaveLength(1);
    expect(at('2026-12-01')).toHaveLength(0);
  });
  it('give way to a deadline the agent already recorded for the same date', () => {
    const stored = { id: 's', kind: 'visa_expiry', clientId: 'a', dueDate: '2027-01-14', status: 'open' } as Deadline;
    expect(allDeadlines([stored], clients, [g('1', 'a', { expiresOn: '2027-01-14' })], today).map(d => d.id)).toEqual(['s']);
  });
});

it('alerts are per person, and respect ones saved before that', () => {
  const d = { id: 'd', kind: 'other', title: 'X', dueDate: '2027-01-02', status: 'open' } as Deadline;
  expect(buildDeadlineAlerts([d], [], today, 'me').map(n => n.id)).toEqual(['deadline:d:14:me']);
  expect(buildDeadlineAlerts([d], [{ id: deadlineAlertId('d', 14) } as never], today, 'me')).toEqual([]);
});
