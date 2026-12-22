import { supabase } from './supabaseClient';

/**
 * Two-step sign-in with an authenticator app (Supabase Auth TOTP). The database enforces it too
 * (mfa_satisfied(), supabase/migrations/20261224000000_two_step_sign_in.sql): these helpers only
 * decide which screen to show.
 */
export interface Authenticator {
  id: string;
  name: string;
  addedAt: string;
}

/** Digits only, at most six: codes are often pasted or typed as "123 456". */
export function cleanCode(input: string): string {
  return input.replace(/\D/g, '').slice(0, 6);
}

/** A name that isn't taken yet: Supabase requires them to be unique per person. */
export function nextAuthenticatorName(existing: string[]): string {
  let n = existing.length + 1;
  while (existing.includes(`Authenticator ${n}`)) n++;
  return `Authenticator ${n}`;
}

export function mfaErrorMessage(raw: string | undefined): string {
  if (/invalid totp|invalid.*code|challenge.*expired/i.test(raw ?? '')) {
    return "That code didn't work. Codes change every 30 seconds, so enter the newest one. If it keeps failing, check that your phone sets its time automatically.";
  }
  if (/rate limit|too many/i.test(raw ?? '')) return 'Too many tries. Wait a minute, then try again.';
  return "Couldn't check the code. Check your connection and try again.";
}

/** Whether this session still has to enter a code. Asks the server, so it knows about an app added on another device. */
export async function needsCode(accessToken: string): Promise<boolean> {
  const { data, error } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel(accessToken);
  if (error) throw error;
  return data?.nextLevel === 'aal2' && data.currentLevel !== 'aal2';
}

export async function listAuthenticators(): Promise<Authenticator[]> {
  const { data, error } = await supabase.auth.mfa.listFactors();
  if (error) throw error;
  return data.totp.map((f, i) => ({ id: f.id, name: f.friendly_name || `Authenticator ${i + 1}`, addedAt: f.created_at }));
}

/** Tries the code against each authenticator, so a backup one works without choosing it. Returns an error message, or null when it worked. */
export async function submitCode(code: string): Promise<string | null> {
  try {
    const factors = await listAuthenticators();
    let last: string | undefined;
    for (const f of factors) {
      const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: f.id, code });
      if (!error) return null;
      last = error.message;
    }
    return mfaErrorMessage(last);
  } catch {
    return mfaErrorMessage(undefined);
  }
}

export interface Enrolment {
  factorId: string;
  qrCode: string;
  secret: string;
}

export async function startEnrolment(): Promise<Enrolment> {
  const { data: current, error: listError } = await supabase.auth.mfa.listFactors();
  if (listError) throw listError;
  // A setup that was started and abandoned leaves an unverified entry behind.
  for (const f of current.all) {
    if (f.status === 'unverified') await supabase.auth.mfa.unenroll({ factorId: f.id });
  }
  const { data, error } = await supabase.auth.mfa.enroll({
    factorType: 'totp',
    issuer: 'Edamame',
    friendlyName: nextAuthenticatorName(current.totp.map(f => f.friendly_name ?? '')),
  });
  if (error) throw error;
  return { factorId: data.id, qrCode: data.totp.qr_code, secret: data.totp.secret };
}

export async function finishEnrolment(factorId: string, code: string): Promise<string | null> {
  const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code });
  return error ? mfaErrorMessage(error.message) : null;
}

export async function removeAuthenticator(factorId: string): Promise<void> {
  const { error } = await supabase.auth.mfa.unenroll({ factorId });
  if (error) throw error;
  // The session keeps its old level until its token is renewed.
  await supabase.auth.refreshSession();
}
