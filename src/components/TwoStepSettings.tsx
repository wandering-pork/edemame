import React, { useCallback, useEffect, useState } from 'react';
import {
  cleanCode, finishEnrolment, listAuthenticators, removeAuthenticator, startEnrolment, type Authenticator, type Enrolment,
} from '@/lib/mfa';
import { chip, chipTone, errorText, faintText, inputCls, labelCls, primaryBtn, secondaryBtn, softText, textBtn } from '@/lib/formStyles';

/** Settings → Account: turn two-step sign-in on or off, and add a backup authenticator. */
export const TwoStepSettings: React.FC = () => {
  const [items, setItems] = useState<Authenticator[] | null>(null);
  const [setup, setSetup] = useState<Enrolment | null>(null);
  const [code, setCode] = useState('');
  const [removing, setRemoving] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setItems(await listAuthenticators());
    } catch {
      setError("Couldn't load your two-step sign-in settings. Reload the page to try again.");
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const act = async (work: () => Promise<string | null | void>) => {
    setBusy(true);
    setError(null);
    try {
      const problem = await work();
      if (problem) setError(problem);
    } catch {
      setError("That didn't work. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  const begin = () => act(async () => { setCode(''); setSetup(await startEnrolment()); });
  const finish = (e: React.FormEvent) => {
    e.preventDefault();
    void act(async () => {
      const problem = await finishEnrolment(setup!.factorId, code);
      setCode('');
      if (problem) return problem;
      setSetup(null);
      await load();
    });
  };
  const remove = (id: string) => act(async () => {
    await removeAuthenticator(id);
    setRemoving(null);
    await load();
  });

  const on = !!items?.length;
  return (
    <div className="mt-[18px] pt-4 border-t border-ink/10 dark:border-plate-ink/15">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-[13px] font-bold text-ink dark:text-plate-ink flex items-center gap-2">
            Two-step sign-in
            {items && <span className={`${chip} ${on ? chipTone.good : chipTone.quiet}`}>{on ? 'On' : 'Off'}</span>}
          </h2>
          <p className={`${softText} mt-1`}>
            Asks for a code from an app on your phone as well as your password, so a stolen password isn&rsquo;t enough to open your clients&rsquo; files.
          </p>
        </div>
        {items && !setup && (
          <button type="button" onClick={begin} disabled={busy} className={`${on ? secondaryBtn : primaryBtn} shrink-0`}>
            {on ? 'Add a backup' : 'Turn on'}
          </button>
        )}
      </div>

      {on && (
        <ul className="mt-3 space-y-2">
          {items!.map(a => (
            <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-ink/10 dark:border-plate-ink/15 px-3 py-2">
              <span className="text-[12.5px] font-semibold text-ink dark:text-plate-ink">
                {a.name} <span className={`${faintText} font-normal`}>added {new Date(a.addedAt).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' })}</span>
              </span>
              {removing === a.id ? (
                <span className="flex items-center gap-3">
                  <span className={softText}>{items!.length === 1 ? 'Turn two-step sign-in off?' : 'Remove this one?'}</span>
                  <button type="button" onClick={() => remove(a.id)} disabled={busy} className={`${textBtn} !text-red-600 dark:!text-red-400`}>{items!.length === 1 ? 'Turn off' : 'Remove'}</button>
                  <button type="button" onClick={() => setRemoving(null)} className={textBtn}>Cancel</button>
                </span>
              ) : (
                <button type="button" onClick={() => setRemoving(a.id)} aria-label={`Remove ${a.name}`} className={textBtn}>Remove</button>
              )}
            </li>
          ))}
        </ul>
      )}
      {items?.length === 1 && !setup && (
        <p className={`${faintText} mt-2`}>Add a backup on a second phone or in a password manager. If you lose your only one, you&rsquo;ll need Edamame support to get back in.</p>
      )}

      {setup && (
        <form onSubmit={finish} className="mt-4 rounded-lg border border-ink/15 dark:border-plate-ink/20 p-4 sm:flex gap-5" noValidate>
          <img src={setup.qrCode} alt="QR code for your authenticator app" className="w-40 h-40 bg-white rounded-lg p-2 shrink-0" />
          <div className="min-w-0 flex-1 mt-4 sm:mt-0">
            <p className={softText}>
              1. Scan this with an authenticator app, such as Google Authenticator, Microsoft Authenticator or 1Password. Can&rsquo;t scan it? Enter this key instead:
            </p>
            <code className="block mt-1.5 text-[12px] break-all text-ink dark:text-plate-ink select-all">{setup.secret}</code>
            <label htmlFor="two-step-code" className={`${labelCls} mt-4`}>2. Enter the six-digit code it shows</label>
            <input
              id="two-step-code"
              inputMode="numeric"
              autoComplete="one-time-code"
              value={code}
              onChange={e => setCode(cleanCode(e.target.value))}
              className={`${inputCls} max-w-[160px] tabular-nums tracking-[0.2em]`}
            />
            <div className="flex gap-2 mt-3">
              <button type="submit" disabled={busy || code.length !== 6} className={primaryBtn}>{busy ? 'Checking…' : 'Confirm'}</button>
              <button type="button" onClick={() => { setSetup(null); setError(null); }} className={secondaryBtn}>Cancel</button>
            </div>
          </div>
        </form>
      )}
      {error && <p role="alert" className={`${errorText} mt-3`}>{error}</p>}
    </div>
  );
};
