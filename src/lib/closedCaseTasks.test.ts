import { expect, it } from 'vitest';
import type { Case, Task } from '../types';
import { withoutClosedCaseLeftovers } from './closedCaseTasks';

const task = (id: string, status: Task['status'], caseId?: string) => ({ id, status, caseId } as Task);
const cases = [{ id: 'open', stage: 'lodged' }, { id: 'closed', stage: 'closed' }] as Case[];

it('drops only unfinished tasks on closed cases', () => {
  const tasks = [
    task('a', 'not_started', 'open'), task('b', 'not_started', 'closed'), task('c', 'waiting_client', 'closed'),
    task('d', 'done', 'closed'), task('e', 'not_started'),
  ];
  expect(withoutClosedCaseLeftovers(tasks, cases).map(t => t.id)).toEqual(['a', 'd', 'e']);
});
