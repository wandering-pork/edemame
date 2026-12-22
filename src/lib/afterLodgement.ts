import type { Case, Deadline, InfoRequest, Task, VisaGrant } from '../types';
import { addDaysISO } from './dates';
import { displaySubclassCode } from './visaTypes';

/** Marks a recurring "check in with the client" task (stored in `Task.stepKey`). */
export const CHECK_IN_STEP_KEY = 'client_check_in';
export const CHECK_IN_EVERY_DAYS = 28;
/** Only a starting suggestion for the form: the letter sets the real date. */
export const DEFAULT_REPLY_DAYS = 28;

export const INFO_REQUEST_LABELS: Record<InfoRequest['kind'], string> = {
  s56_response: 'Request for more information (s56)',
  s57_response: 'Invitation to comment (s57)',
};

export const isWithDepartment = (c: Pick<Case, 'stage'>): boolean =>
  c.stage === 'lodged' || c.stage === 'info_requested' || c.stage === 'decision';

/** The reply date: the linked deadline's if it still exists (it can be edited on the Tasks tab), else the request's own. */
export function requestDueOn(r: InfoRequest, deadlines: Deadline[]): string {
  return deadlines.find(d => d.id === r.deadlineId)?.dueDate ?? r.dueOn;
}

export const missingItems = (r: InfoRequest): string[] => r.items.filter(i => !i.received).map(i => i.label);

/** What's wrong with a new request, or null. */
export function validateInfoRequest(form: { receivedOn: string; dueOn: string }): string | null {
  if (!form.receivedOn) return 'Add the date the letter arrived.';
  if (!form.dueOn) return 'Add the date the reply is due.';
  if (form.dueOn < form.receivedOn) return 'The reply date is before the letter arrived.';
  return null;
}

const newTask = (t: Pick<Task, 'id' | 'title' | 'description' | 'date' | 'caseId'> & Partial<Task>): Task => ({
  status: 'not_started',
  isCompleted: false,
  priorityOrder: 0,
  generatedByAi: false,
  ...t,
});

/**
 * `usePhases`: whether the case's tasks carry stages. Naming a stage on one
 * task of an older case that has none would push all its other tasks into
 * Consultation (see lib/phaseGrouping.ts).
 */
export function buildCheckInTask(c: Case, clientName: string, from: string, usePhases: boolean, newId: () => string): Task {
  return newTask({
    id: newId(),
    caseId: c.id,
    title: `Check in with ${clientName}`,
    description: 'Let the client know the application is still with the Department, and ask whether anything has changed (address, job, passport, family). Marking this done adds the next check-in in 4 weeks.',
    date: addDaysISO(from, CHECK_IN_EVERY_DAYS),
    assignedTo: c.caseOwner,
    stepKey: CHECK_IN_STEP_KEY,
    phase: usePhases ? 'lodged' : undefined,
  });
}

/** The follow-on check-in when one is marked done, or null if there shouldn't be one. */
export function nextCheckIn(before: Task, after: Task, c: Case | undefined, today: string, newId: () => string): Task | null {
  if (after.stepKey !== CHECK_IN_STEP_KEY || before.status === 'done' || after.status !== 'done') return null;
  if (!c || !isWithDepartment(c) || c.outcome) return null;
  return { ...after, id: newId(), status: 'not_started', isCompleted: false, statusReason: undefined, dateLocked: undefined, date: addDaysISO(today, CHECK_IN_EVERY_DAYS) };
}

/** The two tasks a refusal adds. The review date itself is a deadline, not a task. */
export function buildRefusalTasks(c: Case, clientName: string, today: string, reviewBy: string, usePhases: boolean, newId: () => string): Task[] {
  // Never later than the review date, however close that is.
  const by = (days: number) => { const d = addDaysISO(today, days); return d > reviewBy ? reviewBy : d; };
  const base = { caseId: c.id, assignedTo: c.caseOwner, phase: usePhases ? 'post_decision' : undefined };
  return [
    newTask({
      ...base, id: newId(), date: by(1), priorityOrder: 1,
      title: 'Explain the decision to the client',
      description: `Go through the refusal letter with ${clientName}, including the last day to apply for review (${reviewBy}).`,
    }),
    newTask({
      ...base, id: newId(), date: by(7), priorityOrder: 2,
      title: 'Decide: review, new application or stop',
      description: `Agree the next step with ${clientName} and write it in the case notes. The last day to apply for review is ${reviewBy}.`,
    }),
  ];
}

export interface AfterLodgementEvent {
  id: string;
  date: string;
  title: string;
  detail?: string;
  /** Still needs something from the firm. */
  open?: boolean;
}

/** What has happened since lodgement, newest first. */
export function buildAfterLodgementTimeline(
  c: Case,
  requests: InfoRequest[],
  grants: VisaGrant[],
  deadlines: Deadline[],
  formatDate: (iso: string) => string,
): AfterLodgementEvent[] {
  const events: AfterLodgementEvent[] = [];
  for (const r of requests.filter(x => x.caseId === c.id)) {
    events.push({
      id: `${r.id}:in`, date: r.receivedOn,
      title: r.kind === 's57_response' ? 'The Department invited a comment (s57)' : 'The Department asked for more information (s56)',
      detail: r.replySentOn ? undefined : `Reply due ${formatDate(requestDueOn(r, deadlines))}`,
      open: !r.replySentOn,
    });
    if (r.replySentOn) events.push({ id: `${r.id}:out`, date: r.replySentOn, title: 'Reply sent' });
  }
  for (const g of grants.filter(x => x.caseId === c.id)) {
    events.push({
      id: g.id, date: g.grantedOn ?? g.createdAt.slice(0, 10),
      title: `${displaySubclassCode(g.visaSubclass)} visa granted`,
      detail: g.expiresOn ? `Expires ${formatDate(g.expiresOn)}` : 'No end date',
    });
  }
  for (const d of deadlines.filter(x => x.caseId === c.id && x.kind === 'review_application')) {
    events.push({
      id: d.id, date: d.triggeredOn ?? d.createdAt.slice(0, 10),
      title: 'Visa refused',
      detail: `Last day to apply for review: ${formatDate(d.dueDate)}`,
      open: d.status === 'open',
    });
  }
  return events.sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));
}
