import { describe, expect, it } from 'vitest';
import type { Case, Deadline, InfoRequest, Task, VisaGrant } from '../types';
import {
  CHECK_IN_STEP_KEY, buildAfterLodgementTimeline, buildCheckInTask, buildRefusalTasks, nextCheckIn, requestDueOn, validateInfoRequest,
} from './afterLodgement';

const kase = { id: 'c1', title: 'Student', stage: 'lodged', caseOwner: 'mei' } as Case;
const req: InfoRequest = { id: 'r1', caseId: 'c1', kind: 's56_response', receivedOn: '2026-12-22', dueOn: '2027-01-19', deadlineId: 'd1', items: [], createdAt: '2026-12-22T00:00:00Z' };
const id = () => 'new';

describe('check-ins', () => {
  const first = buildCheckInTask(kase, 'Arjun', '2026-12-08', false, () => 't1');
  const done = { ...first, status: 'done' } as Task;
  it('starts 4 weeks out, for the case owner', () => {
    expect(first).toMatchObject({ date: '2027-01-05', assignedTo: 'mei', stepKey: CHECK_IN_STEP_KEY, phase: undefined });
  });
  it('sets the next one 4 weeks after the last was done', () => {
    expect(nextCheckIn(first, done, kase, '2027-01-10', id)).toMatchObject({ id: 'new', date: '2027-02-07', status: 'not_started' });
  });
  it('stops once the Department has decided, or if it was marked not applicable', () => {
    expect(nextCheckIn(first, done, { ...kase, stage: 'closed' }, '2027-01-10', id)).toBeNull();
    expect(nextCheckIn(first, done, { ...kase, stage: 'decision', outcome: 'refused' }, '2027-01-10', id)).toBeNull();
    expect(nextCheckIn(first, { ...first, status: 'not_applicable' }, kase, '2027-01-10', id)).toBeNull();
    expect(nextCheckIn(done, done, kase, '2027-01-10', id)).toBeNull();
  });
});

describe('information requests', () => {
  it('needs both dates in order', () => {
    expect(validateInfoRequest({ receivedOn: '2026-12-22', dueOn: '' })).toMatch(/due/);
    expect(validateInfoRequest({ receivedOn: '2026-12-22', dueOn: '2026-12-21' })).toMatch(/before/);
    expect(validateInfoRequest(req)).toBeNull();
  });
  it('trusts the linked deadline for the reply date', () => {
    expect(requestDueOn(req, [{ id: 'd1', dueDate: '2027-02-01' } as Deadline])).toBe('2027-02-01');
    expect(requestDueOn(req, [])).toBe('2027-01-19');
  });
});

it('refusal tasks are never due after the review date', () => {
  const tasks = buildRefusalTasks(kase, 'Arjun', '2027-02-12', '2027-02-14', true, id);
  expect(tasks.map(t => t.date)).toEqual(['2027-02-13', '2027-02-14']);
  expect(tasks.every(t => t.phase === 'post_decision' && t.assignedTo === 'mei')).toBe(true);
});

it('the timeline is this case only, newest first', () => {
  const grant: VisaGrant = { id: 'g1', clientId: 'x', caseId: 'c1', visaSubclass: '500', grantedOn: '2027-02-12', expiresOn: '2029-03-15', conditions: [], createdAt: '2027-02-12T00:00:00Z' };
  const events = buildAfterLodgementTimeline(kase, [{ ...req, replySentOn: '2027-01-10' }, { ...req, id: 'other', caseId: 'c2' }], [grant], [], d => d);
  expect(events.map(e => e.title)).toEqual(['500 visa granted', 'Reply sent', 'The Department asked for more information (s56)']);
});
