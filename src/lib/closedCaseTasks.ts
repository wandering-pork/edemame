import type { Case, Task } from '../types';
import { isCaseClosed } from './caseStage';
import { isTaskClosed } from './taskStatus';

/**
 * Drops tasks that are still open but belong to a closed case. Closing a case
 * leaves its unfinished tasks as they were (so Reopen restores them), but
 * nobody has to do them: they shouldn't count as open, overdue or workload.
 * Finished tasks stay, so history and progress are unaffected.
 */
export function withoutClosedCaseLeftovers(tasks: Task[], cases: Case[]): Task[] {
  const closedIds = new Set(cases.filter(isCaseClosed).map(c => c.id));
  if (closedIds.size === 0) return tasks;
  return tasks.filter(t => isTaskClosed(t) || !t.caseId || !closedIds.has(t.caseId));
}
