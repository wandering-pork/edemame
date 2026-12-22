import { addMonths, differenceInCalendarDays, parseISO, startOfDay } from 'date-fns';
import type { Case, Client, VisaGrant } from '../types';
import { isCaseClosed } from './caseStage';

/**
 * Conditions offered as one-tap choices when recording a visa. Short labels
 * only: the grant letter is what counts. Wording to be confirmed by a
 * registered agent.
 */
export const COMMON_VISA_CONDITIONS: { code: string; label: string }[] = [
  { code: '8105', label: 'Work limits (student)' },
  { code: '8202', label: 'Stay enrolled and progressing' },
  { code: '8501', label: 'Keep health insurance' },
];

const grantOrder = (g: VisaGrant): string => `${g.grantedOn ?? g.createdAt.slice(0, 10)}|${g.createdAt}`;

/** The visa each client holds now: their most recently granted one. Older ones have been replaced. */
export function currentVisas(grants: VisaGrant[]): VisaGrant[] {
  const latest = new Map<string, VisaGrant>();
  for (const g of grants) {
    const prev = latest.get(g.clientId);
    if (!prev || grantOrder(g) > grantOrder(prev)) latest.set(g.clientId, g);
  }
  return [...latest.values()];
}

export type ExpiryWindow = '3m' | '12m' | 'all';

export interface VisaExpiryRow {
  grant: VisaGrant;
  client: Client;
  /** Negative once expired; null for a visa with no end date. */
  daysLeft: number | null;
  /** An open case for this client, if someone has already started one. */
  openCase?: Case;
}

/**
 * Rows for Clients > Visa expiries, soonest first. The 3- and 12-month views
 * include visas that have already expired, since those are the most urgent;
 * visas with no end date only show under All.
 */
export function visaExpiryRows(
  grants: VisaGrant[],
  clients: Client[],
  cases: Case[],
  window: ExpiryWindow,
  today: Date = new Date(),
): VisaExpiryRow[] {
  const start = startOfDay(today);
  const limit = window === 'all' ? null : addMonths(start, window === '3m' ? 3 : 12);
  const clientById = new Map(clients.map(c => [c.id, c]));
  const rows: VisaExpiryRow[] = [];
  for (const grant of currentVisas(grants)) {
    const client = clientById.get(grant.clientId);
    if (!client) continue;
    const expiry = grant.expiresOn ? parseISO(grant.expiresOn) : null;
    if (limit && (!expiry || expiry > limit)) continue;
    rows.push({
      grant,
      client,
      daysLeft: expiry ? differenceInCalendarDays(expiry, start) : null,
      openCase: cases.find(c => !isCaseClosed(c) && (c.applicantId || c.clientId) === client.id),
    });
  }
  return rows.sort((a, b) => (a.daysLeft ?? Infinity) - (b.daysLeft ?? Infinity) || a.client.name.localeCompare(b.client.name));
}

/** What's wrong with a visa form, or null. */
export function validateVisaGrant(g: { visaSubclass: string; grantedOn?: string; expiresOn?: string; noEndDate: boolean }): string | null {
  if (!g.visaSubclass.trim()) return 'Choose the visa.';
  if (!g.noEndDate && !g.expiresOn) return 'Add the expiry date, or tick "No end date".';
  if (!g.noEndDate && g.grantedOn && g.expiresOn && g.expiresOn < g.grantedOn) return 'The expiry date is before the grant date.';
  return null;
}
