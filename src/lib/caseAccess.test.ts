import { describe, expect, it } from 'vitest';
import type { Case, Task } from '../types';
import { accessReasonLabel, caseAccessReason, casesStillVisible, isLimitedMember } from './caseAccess';

const c = (id: string, caseOwner?: string, stage: Case['stage'] = 'preparing') => ({ id, caseOwner, stage } as Case);
const t = (caseId: string, assignedTo: string, status: Task['status'] = 'not_started') => ({ id: `${caseId}-${assignedTo}`, caseId, assignedTo, status } as Task);
const mei = { userId: 'mei', role: 'member' as const };

describe('isLimitedMember', () => {
  it('only limits Members, and only when the firm says so', () => {
    expect(isLimitedMember({ memberCaseAccess: 'own' }, 'member')).toBe(true);
    expect(isLimitedMember({ memberCaseAccess: 'own' }, 'admin')).toBe(false);
    expect(isLimitedMember({ memberCaseAccess: 'all' }, 'member')).toBe(false);
    expect(isLimitedMember(null, null)).toBe(false);
  });
});

describe('caseAccessReason', () => {
  it('lets a Member open cases they own or have a task on, and no others', () => {
    expect(caseAccessReason(mei, c('1', 'mei'), [], 'own')).toBe('owner');
    expect(caseAccessReason(mei, c('1', 'tom'), [t('1', 'mei')], 'own')).toBe('task');
    expect(caseAccessReason(mei, c('1', 'tom'), [t('2', 'mei')], 'own')).toBeNull();
  });
  it('keeps access after the task is done, until the case closes', () => {
    expect(caseAccessReason(mei, c('1', 'tom'), [t('1', 'mei', 'done')], 'own')).toBe('task');
    expect(caseAccessReason(mei, c('1', 'tom', 'closed'), [t('1', 'mei', 'done')], 'own')).toBeNull();
    expect(caseAccessReason(mei, c('1', 'mei', 'closed'), [], 'own')).toBe('owner');
  });
  it('never limits Owners and Admins, or anyone when the firm allows all', () => {
    expect(caseAccessReason({ userId: 'a', role: 'admin' }, c('1', 'tom'), [], 'own')).toBe('sees_all');
    expect(caseAccessReason(mei, c('1', 'tom'), [], 'all')).toBe('firm_wide');
  });
  it('counts only open tasks in the label', () => {
    const tasks = [t('1', 'mei'), { ...t('1', 'mei', 'done'), id: 'x' }];
    expect(accessReasonLabel('task', mei, '1', tasks)).toBe('Has 1 open task');
    expect(accessReasonLabel('task', mei, '1', [tasks[1]])).toBe('Finished a task here');
  });
});

it('casesStillVisible drops a case the Member has handed over', () => {
  expect(casesStillVisible([c('1', 'tom'), c('2', 'mei')], [], 'mei').map(x => x.id)).toEqual(['2']);
});
