import { differenceInCalendarDays, startOfDay } from 'date-fns';
import type { Client, Deadline, DeadlineKind, VisaGrant } from '../types';
import { currentVisas } from './visaGrants';
import { displaySubclassCode } from './visaTypes';

/** Human-readable labels shared by every deadline control in the UI. */
export const DEADLINE_KIND_LABELS: Record<DeadlineKind, string> = {
  visa_expiry: 'Visa expiry',
  passport_expiry: 'Passport expiry',
  s56_response: 's56 response',
  s57_response: 's57 response',
  nomination_validity: 'Nomination validity',
  invitation_window: 'Invitation window',
  review_application: 'Last day to apply for review',
  other: 'Other',
};

export const DEADLINE_KIND_ORDER: DeadlineKind[] = [
  's56_response', 's57_response', 'review_application', 'invitation_window', 'nomination_validity', 'visa_expiry', 'passport_expiry', 'other',
];

/**
 * Days until (negative if past) a deadline's due date, relative to `today`.
 * Computed on local calendar fields (see `lib/dates.ts`'s note on the UTC
 * pitfall) via `date-fns`'s calendar-day diff rather than millisecond math.
 */
export function daysLeft(d: Pick<Deadline, 'dueDate'>, today: Date): number {
  return differenceInCalendarDays(startOfDay(new Date(`${d.dueDate}T00:00:00`)), startOfDay(today));
}

export type DeadlineUrgency = 'none' | 'soon' | 'urgent' | 'critical';

/**
 * `none` (>14 days) · `soon` (≤14) · `urgent` (≤7) · `critical` (≤2 or past).
 * Independent of `status` — callers that only care about open deadlines
 * filter on `status === 'open'` themselves (see `deadlineAttentionItemsFor`,
 * `buildDeadlineAlerts`).
 */
export function urgency(d: Pick<Deadline, 'dueDate'>, today: Date): DeadlineUrgency {
  const days = daysLeft(d, today);
  if (days <= 2) return 'critical';
  if (days <= 7) return 'urgent';
  if (days <= 14) return 'soon';
  return 'none';
}

/**
 * Ranking used for "rank by consequence, not age": lower number = more
 * consequential = sorts first. s56/s57 response windows (statutory, missing
 * one can void the application) outrank an invitation window, which outranks
 * nomination validity, then visa expiry, then passport expiry, then
 * everything else.
 */
const CONSEQUENCE_WEIGHT: Record<DeadlineKind, number> = {
  review_application: 0,
  s56_response: 0,
  s57_response: 0,
  invitation_window: 1,
  nomination_validity: 2,
  visa_expiry: 3,
  passport_expiry: 4,
  other: 5,
};

export function consequenceWeight(kind: DeadlineKind): number {
  return CONSEQUENCE_WEIGHT[kind] ?? CONSEQUENCE_WEIGHT.other;
}

/**
 * The virtual passport-expiry deadline for one client, derived from
 * `Client.passportExpiry` — never stored, computed at display time (the same
 * pattern as `lib/autoLink.ts`'s auto-link recalculation). `null` when the
 * client has no passport expiry on file.
 */
export function passportDeadlineFor(client: Pick<Client, 'id' | 'passportExpiry'>): Deadline | null {
  if (!client.passportExpiry) return null;
  return {
    id: `passport:${client.id}`,
    kind: 'passport_expiry',
    title: 'Passport expiry',
    dueDate: client.passportExpiry,
    clientId: client.id,
    status: 'open',
    createdAt: '',
  };
}

/** How long an expired visa keeps showing as overdue before it drops off (it stays in Clients > Visa expiries). */
const EXPIRED_VISA_SHOWN_DAYS = 14;

/**
 * The virtual visa-expiry deadline for a visa a client holds, computed from
 * `VisaGrant.expiresOn` like the passport one. Linked to the client, not the
 * case it was granted on: that case is closed, and the reminder outlives it.
 */
export function visaDeadlineFor(grant: VisaGrant, clientName: string | undefined, today: Date): Deadline | null {
  if (!grant.expiresOn) return null;
  if (daysLeft({ dueDate: grant.expiresOn }, today) < -EXPIRED_VISA_SHOWN_DAYS) return null;
  const visa = `${displaySubclassCode(grant.visaSubclass)} visa expiry`;
  return {
    id: `visa:${grant.id}`,
    kind: 'visa_expiry',
    title: clientName ? `${clientName}: ${visa}` : visa,
    dueDate: grant.expiresOn,
    clientId: grant.clientId,
    status: 'open',
    createdAt: '',
  };
}

/** True for a deadline worked out from a client's record. It can't be edited or resolved, only changed at the source. */
export const isDerivedDeadline = (d: Pick<Deadline, 'id'>): boolean =>
  d.id.startsWith('passport:') || d.id.startsWith('visa:');

/**
 * Merges stored deadlines with the derived ones: each client's passport
 * expiry, and the expiry of the visa they currently hold. A derived one is
 * skipped if the client already has a stored, open deadline of that kind (for
 * a visa: with the same date), so the agent's own record takes precedence.
 */
export function allDeadlines(
  stored: Deadline[],
  clients: (Pick<Client, 'id' | 'passportExpiry'> & { name?: string })[],
  grants: VisaGrant[] = [],
  today: Date = new Date(),
): Deadline[] {
  const open = stored.filter(d => d.status === 'open' && d.clientId);
  const storedPassport = new Set(open.filter(d => d.kind === 'passport_expiry').map(d => d.clientId));
  const storedVisa = new Set(open.filter(d => d.kind === 'visa_expiry').map(d => `${d.clientId}:${d.dueDate}`));
  const clientById = new Map(clients.map(c => [c.id, c]));

  const passports = clients
    .filter(c => !storedPassport.has(c.id))
    .map(passportDeadlineFor)
    .filter((d): d is Deadline => d !== null);
  const visas = currentVisas(grants)
    .filter(g => clientById.has(g.clientId) && !storedVisa.has(`${g.clientId}:${g.expiresOn}`))
    .map(g => visaDeadlineFor(g, clientById.get(g.clientId)?.name, today))
    .filter((d): d is Deadline => d !== null);
  return [...stored, ...passports, ...visas];
}
