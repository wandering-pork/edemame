import { startOfDay, subMonths, parseISO } from 'date-fns';
import type { Deadline, Notification } from '../types';
import { daysLeft } from './deadlines';

/** Thresholds (days remaining) that each get their own alert. */
export const DEADLINE_ALERT_THRESHOLDS = [14, 7, 2] as const;

/**
 * Stable, dedupable id for the "deadline is within N days" notification —
 * `deadline:{id}:{threshold}`. Checked against existing notifications so the
 * same threshold crossing never creates a second alert.
 */
export function deadlineAlertId(deadlineId: string, threshold: number | string, userId?: string): string {
  const id = `deadline:${deadlineId}:${threshold}`;
  // Notification ids are unique across the whole table, so without the person
  // in it only the first firm member to load the app could save the alert.
  return userId ? `${id}:${userId}` : id;
}

/** A visa the client holds: planning the next one takes months, so these also remind 6 and 2 months out. */
const VISA_MONTHS_BEFORE = [6, 2] as const;

/** The reminder a held visa is due right now — only the latest one passed, so a late start doesn't send five at once. */
function visaThresholdDue(d: Deadline, today: Date): number | string | null {
  const days = daysLeft(d, today);
  const passed = [...DEADLINE_ALERT_THRESHOLDS].reverse().find(t => days <= t);
  if (passed !== undefined) return passed;
  const months = [...VISA_MONTHS_BEFORE].reverse().find(m => startOfDay(today) >= subMonths(parseISO(d.dueDate), m));
  return months === undefined ? null : `${months}m`;
}

/**
 * Builds the `Notification`s that should exist but don't yet, for every open
 * deadline that has crossed a 14/7/2-day threshold. Checked on app load —
 * there's no background job (see plan 1D). A deadline that has crossed more
 * than one threshold (e.g. first opened at 3 days left) gets one alert per
 * threshold already crossed, so the history shows each escalation. Overdue
 * deadlines (`daysLeft < 0`) are not alerted here — they surface as "Missed?"
 * in the Deadlines panel instead, which asks the agent to resolve rather than
 * auto-generating more notifications.
 */
export function buildDeadlineAlerts(
  deadlines: Deadline[],
  existingNotifications: Pick<Notification, 'id'>[],
  today: Date,
  userId?: string,
): Notification[] {
  const existingIds = new Set(existingNotifications.map(n => n.id));
  const toCreate: Notification[] = [];

  for (const d of deadlines) {
    if (d.status !== 'open') continue;
    const days = daysLeft(d, today);
    if (days < 0) continue;

    const isHeldVisa = d.id.startsWith('visa:');
    const visaDue = isHeldVisa ? visaThresholdDue(d, today) : null;
    const due: (number | string)[] = isHeldVisa
      ? (visaDue === null ? [] : [visaDue])
      : DEADLINE_ALERT_THRESHOLDS.filter(t => days <= t);

    for (const threshold of due) {
      const id = deadlineAlertId(d.id, threshold, userId);
      if (existingIds.has(id) || existingIds.has(deadlineAlertId(d.id, threshold))) continue;
      toCreate.push({
        id,
        title: isHeldVisa ? 'Visa expiring' : 'Deadline approaching',
        message: `"${d.title}" is due ${days === 0 ? 'today' : `in ${days} day${days === 1 ? '' : 's'}`} (${d.dueDate}).`,
        type: 'warning',
        read: false,
        createdAt: new Date().toISOString(),
      });
    }
  }

  return toCreate;
}
