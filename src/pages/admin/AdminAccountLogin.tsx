import React, { useCallback, useEffect, useState } from 'react';
import { LogoBrand } from '../../components/LogoBrand';
import { MfaChallenge } from '../../components/MfaChallenge';
import { mapAuthError } from '../../lib/authErrors';
import { needsCode } from '../../lib/mfa';
import { supabase } from '../../lib/supabaseClient';
import { AdminApiError, adminApi } from '../../services/adminApi';
import { focusRing, inputClass } from './adminUi';

type Step = 'checking' | 'password' | 'code' | 'refused';

/**
 * Admin sign-in with the person's own Edamame account and two-step code (ADMIN_EMAILS is set). If
 * they're already signed in to Edamame in this browser, it goes straight through.
 */
export const AdminAccountLogin: React.FC<{ onSignedIn: () => void }> = ({ onSignedIn }) => {
  const [step, setStep] = useState<Step>('checking');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [needsSetup, setNeedsSetup] = useState(false);

  const proceed = useCallback(async () => {
    setError('');
    setNeedsSetup(false);
    const { data } = await supabase.auth.getSession();
    const session = data.session;
    if (!session) return setStep('password');
    setEmail(session.user.email ?? '');
    try {
      if (await needsCode(session.access_token)) return setStep('code');
      await adminApi.loginWithSession(session.access_token);
      onSignedIn();
    } catch (err) {
      setNeedsSetup(err instanceof AdminApiError && err.code === 'mfa_required');
      setError(err instanceof AdminApiError ? err.message : "Couldn't sign in. Check your connection and try again.");
      setStep('refused');
    }
  }, [onSignedIn]);

  useEffect(() => { void proceed(); }, [proceed]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    const { error: failed } = await supabase.auth.signInWithPassword({ email, password });
    setBusy(false);
    if (failed) return setError(mapAuthError(failed.message, 'sign-in') ?? "Couldn't sign in.");
    setPassword('');
    await proceed();
  };

  const useAnother = async () => {
    await supabase.auth.signOut({ scope: 'local' });
    setEmail('');
    setError('');
    setStep('password');
  };

  const button = `mt-6 h-10 w-full rounded-lg bg-ink text-sm font-semibold text-paper hover:bg-ink/85 disabled:opacity-60 ${focusRing}`;
  return (
    <div className="mx-auto mt-20 max-w-sm rounded-xl border border-ink/10 bg-white p-8">
      <LogoBrand size={120} />
      {step !== 'code' && (
        <>
          <h1 className="mt-6 font-serif text-2xl font-semibold tracking-tight text-ink">Admin console</h1>
          <p className="mt-1 text-sm text-ink-soft">For the Edamame team. Sign in with your own Edamame account.</p>
        </>
      )}
      {step === 'checking' && <p role="status" className="mt-6 text-sm text-ink-soft">Checking your account…</p>}
      {step === 'code' && (
        <div className="mt-6">
          <MfaChallenge onVerified={() => { setStep('checking'); void proceed(); }} onCancel={() => void useAnother()} cancelLabel="Use another account" />
        </div>
      )}
      {step === 'refused' && (
        <>
          <p className="mt-6 text-sm text-ink">Signed in as {email}.</p>
          <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>
          {needsSetup && <a href="/settings" className={`mt-3 inline-block rounded text-sm font-semibold underline ${focusRing}`}>Open Settings</a>}
          <button type="button" onClick={() => { setStep('checking'); void proceed(); }} className={button}>Try again</button>
          <button type="button" onClick={useAnother} className={`mt-3 w-full rounded text-sm text-ink-soft underline ${focusRing}`}>Use another account</button>
        </>
      )}
      {step === 'password' && (
        <form onSubmit={submit} aria-describedby={error ? 'admin-login-error' : undefined}>
          <div className="mt-6 grid gap-2">
            <label className="text-sm font-medium text-ink" htmlFor="admin-email">Email</label>
            <input id="admin-email" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} className={`${inputClass} w-full`} required />
          </div>
          <div className="mt-4 grid gap-2">
            <label className="text-sm font-medium text-ink" htmlFor="admin-account-password">Password</label>
            <input id="admin-account-password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} className={`${inputClass} w-full`} required />
          </div>
          {error && <p id="admin-login-error" className="mt-3 text-sm text-red-700" role="alert">{error}</p>}
          <button type="submit" disabled={busy} className={button}>{busy ? 'Signing in…' : 'Sign in'}</button>
        </form>
      )}
    </div>
  );
};
