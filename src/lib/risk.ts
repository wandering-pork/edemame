import type { Case, CaseStage, Deadline, DocumentChecklistItem, Task, WorkflowStep } from '../types';
import { isTaskClosed, isWaiting } from './taskStatus';
import { daysLeft, urgency } from './deadlines';
import { toLocalISODate } from './dates';

export interface CaseRisk {
  atRisk: boolean;
  reasons: string[];
}

/**
 * Stages where documents still pending on the checklist put a case at risk:
 * about to be lodged, or lodged and not closed yet. Callers fetch checklists
 * only for cases at these stages.
 */
export function checklistAffectsRisk(stage: CaseStage): boolean {
  return stage === 'ready_to_lodge' || stage === 'lodged' || stage === 'info_requested' || stage === 'decision';
}

/**
 * Derived, never stored — recomputed at display time from the case's own
 * tasks/deadlines/checklist. At Risk is true when any of these hold:
 *
 * 1. an open deadline on the case is ≤14 days away
 * 2. a gate task is overdue. Once tasks carry a `stepKey` (Step 1 · 1E — a
 *    task generated from a template's timed step), this is restricted to
 *    steps whose `WorkflowStep.isGate` is true; tasks with no `stepKey`
 *    (manual tasks, or plans from a template with no timing data) fall back
 *    to the pre-1E rule — "any overdue task that isn't closed or waiting" —
 *    since there's no gate information to check for them.
 * 3. the case is at `ready_to_lodge`, or lodged and not closed, and a
 *    checklist item is still `pending` (see `checklistAffectsRisk`)
 *    — `checklist` is optional and should only be fetched by the caller for
 *    cases at those stages, per the plan's "load per case" note.
 * 4. an s56/s57 deadline on the case has ≤7 days left
 */
export function computeCaseRisk(
  caseItem: Pick<Case, 'id' | 'stage'>,
  tasks: Task[],
  deadlines: Deadline[],
  checklist?: DocumentChecklistItem[],
  today: Date = new Date(),
  /** The case's workflow template steps, if any — used to resolve `isGate` for rule 2. Omitted (or a step not found) falls back to the pre-1E "any overdue task" behaviour for that task. */
  templateSteps?: WorkflowStep[],
): CaseRisk {
  const reasons: string[] = [];
  const todayIso = toLocalISODate(today);

  const caseDeadlines = deadlines.filter(d => d.caseId === caseItem.id && d.status === 'open');
  const caseTasks = tasks.filter(t => t.caseId === caseItem.id);
  const stepByKey = new Map((templateSteps ?? []).map(s => [s.key, s]));

  // Rule 1: open deadline ≤14 days away.
  const soonDeadlines = caseDeadlines.filter(d => urgency(d, today) !== 'none');
  if (soonDeadlines.length > 0) {
    reasons.push(`${soonDeadlines.length} deadline${soonDeadlines.length !== 1 ? 's' : ''} due within 14 days`);
  }

  // Rule 2: an overdue gate task — or, for a task with no resolvable step (no
  // stepKey, or a stepKey not found in the template), any overdue task.
  const overdueTasks = caseTasks.filter(t => {
    if (isTaskClosed(t) || isWaiting(t) || t.date >= todayIso) return false;
    const step = t.stepKey ? stepByKey.get(t.stepKey) : undefined;
    return step ? !!step.isGate : true;
  });
  if (overdueTasks.length > 0) {
    reasons.push(`${overdueTasks.length} overdue task${overdueTasks.length !== 1 ? 's' : ''}`);
  }

  // Rule 3: pending checklist items from ready_to_lodge until the case closes. A missing checklist is
  // deliberately NOT a risk: agents may keep their own checklist elsewhere, and the
  // case screens only show a soft notice for it.
  if (checklist && checklistAffectsRisk(caseItem.stage)) {
    const pending = checklist.filter(c => c.status === 'pending');
    if (pending.length > 0) {
      reasons.push(`${pending.length} outstanding document${pending.length !== 1 ? 's' : ''} ${caseItem.stage === 'ready_to_lodge' ? 'before' : 'after'} lodgement`);
    }
  }

  // Rule 4: s56/s57 response deadline ≤7 days left.
  const statutoryUrgent = caseDeadlines.filter(
    d => (d.kind === 's56_response' || d.kind === 's57_response') && daysLeft(d, today) <= 7,
  );
  if (statutoryUrgent.length > 0) {
    reasons.push(`${statutoryUrgent.length} statutory response deadline${statutoryUrgent.length !== 1 ? 's' : ''} due within 7 days`);
  }

  return { atRisk: reasons.length > 0, reasons };
}
