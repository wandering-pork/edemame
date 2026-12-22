import type { Case, Firm, FirmRole, Task } from '../types';
import { isCaseClosed } from './caseStage';
import { isTaskClosed } from './taskStatus';

/**
 * Who can open a case, for showing in the UI (Settings > Firm preview, the
 * case page's "Who can see this case"). The database enforces the same rule:
 * supabase/migrations/20261223000000_case_access.sql. Change both together.
 */
export type CaseAccessReason = 'sees_all' | 'firm_wide' | 'owner' | 'task' | null;

export interface AccessPerson {
  userId: string;
  role: FirmRole;
}

const seesEverything = (role: FirmRole | null): boolean => role === 'owner' || role === 'admin';

/** True when this person only sees their own cases. Local mode has no firm, so never. */
export function isLimitedMember(firm: Pick<Firm, 'memberCaseAccess'> | null, role: FirmRole | null): boolean {
  return firm?.memberCaseAccess === 'own' && !seesEverything(role);
}

/**
 * Why `person` can open the case, or null if they can't. A task counts even
 * once it's done, until the case closes. `firm_wide`: they'd have no link to
 * it, but the firm lets everyone see everything.
 */
export function caseAccessReason(
  person: AccessPerson,
  caseItem: Pick<Case, 'id' | 'caseOwner' | 'stage'>,
  tasks: Task[],
  setting: Firm['memberCaseAccess'],
): CaseAccessReason {
  if (caseItem.caseOwner === person.userId) return 'owner';
  const hasTask = tasks.some(t => t.caseId === caseItem.id && t.assignedTo === person.userId);
  if (hasTask && !isCaseClosed(caseItem)) return 'task';
  if (seesEverything(person.role)) return 'sees_all';
  return setting === 'all' ? 'firm_wide' : null;
}

export function accessReasonLabel(
  reason: CaseAccessReason,
  person: AccessPerson,
  caseId: string,
  tasks: Task[],
): string {
  switch (reason) {
    case 'owner': return 'Case owner';
    case 'task': {
      const open = tasks.filter(t => t.caseId === caseId && t.assignedTo === person.userId && !isTaskClosed(t)).length;
      return open > 0 ? `Has ${open} open task${open === 1 ? '' : 's'}` : 'Finished a task here';
    }
    case 'sees_all': return person.role === 'owner' ? 'Owner: sees all cases' : 'Admin: sees all cases';
    case 'firm_wide': return 'Firm-wide access';
    default: return 'No access';
  }
}

/** Drops what a limited Member can no longer see after giving a case or task away, without waiting for a refetch. */
export function casesStillVisible(cases: Case[], tasks: Task[], userId: string): Case[] {
  const me: AccessPerson = { userId, role: 'member' };
  return cases.filter(c => caseAccessReason(me, c, tasks, 'own') !== null);
}
