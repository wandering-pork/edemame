import { addYears } from 'date-fns';
import { toLocalISODate } from './dates';

/** Same shape check as api/invite-member.ts: something@something.something. */
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const EARLIEST_DATE = '1900-01-01';
/** Passports last 10 years at most; the extra room avoids rejecting an unusual one. */
const PASSPORT_MAX_YEARS_AHEAD = 20;

export type ClientFieldErrors = Partial<Record<'email' | 'dob' | 'passportExpiry', string>>;

/** True for a real calendar date written YYYY-MM-DD (so not 2026-02-30). */
function isRealISODate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

export function emailError(email: string | undefined): string | undefined {
  const value = email?.trim();
  if (!value) return undefined;
  return EMAIL_PATTERN.test(value) ? undefined : 'Enter a full email address, like name@example.com.';
}

export function dobError(dob: string | undefined, today: Date = new Date()): string | undefined {
  if (!dob) return undefined;
  if (!isRealISODate(dob) || dob < EARLIEST_DATE) return 'Check the date of birth.';
  return dob > toLocalISODate(today) ? "Date of birth can't be in the future." : undefined;
}

/** An expired passport is fine to record; only an impossible date is rejected. */
export function passportExpiryError(expiry: string | undefined, today: Date = new Date()): string | undefined {
  if (!expiry) return undefined;
  const latest = toLocalISODate(addYears(today, PASSPORT_MAX_YEARS_AHEAD));
  return !isRealISODate(expiry) || expiry < EARLIEST_DATE || expiry > latest ? 'Check the passport expiry date.' : undefined;
}

/** Blank fields are allowed; only filled-in values are checked. */
export function validateClientDetails(
  client: { email?: string; dob?: string; passportExpiry?: string },
  today: Date = new Date(),
): ClientFieldErrors {
  const errors: ClientFieldErrors = {};
  const email = emailError(client.email);
  const dob = dobError(client.dob, today);
  const passportExpiry = passportExpiryError(client.passportExpiry, today);
  if (email) errors.email = email;
  if (dob) errors.dob = dob;
  if (passportExpiry) errors.passportExpiry = passportExpiry;
  return errors;
}

/**
 * A spreadsheet date as YYYY-MM-DD. Accepts YYYY-MM-DD and the Australian
 * day-first D/M/YYYY (also with - or .). Anything else is returned unchanged,
 * so validation reports it rather than it being guessed at.
 */
export function normaliseImportedDate(raw: string): string {
  const value = raw.trim();
  const m = value.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : value;
}
