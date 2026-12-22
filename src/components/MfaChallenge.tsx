import React, { useState } from 'react';
import { cleanCode, submitCode } from '@/lib/mfa';
import { errorText, inputCls, labelCls, primaryBtn, softText, textBtn } from '@/lib/formStyles';

/** Asks for the six-digit code. Uses Supabase directly, not useAuth, so the admin console can show it too. */
export const MfaChallenge: React.FC<{ onVerified: () => void; onCancel: () => void; cancelLabel?: string }> = ({
  onVerified,
  onCancel,
  cancelLabel = 'Sign out',
}) => {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const problem = await submitCode(code);
    setBusy(false);
    if (problem) {
      setError(problem);
      setCode('');
      return;
    }
    onVerified();
  };

  return (
    <form onSubmit={submit} noValidate>
      <h1 className="font-ibm-sans text-xl font-semibold text-ink dark:text-plate-ink">Enter your sign-in code</h1>
      <p className={`${softText} mt-1 mb-5`}>Open your authenticator app and enter the six-digit code for Edamame.</p>
      <label htmlFor="mfa-code" className={labelCls}>Six-digit code</label>
      <input
        id="mfa-code"
        inputMode="numeric"
        autoComplete="one-time-code"
        autoFocus
        value={code}
        onChange={e => setCode(cleanCode(e.target.value))}
        aria-describedby={error ? 'mfa-code-error' : undefined}
        aria-invalid={!!error}
        className={`${inputCls} text-center text-lg tracking-[0.3em] tabular-nums`}
      />
      {error && <p id="mfa-code-error" role="alert" className={`${errorText} mt-2`}>{error}</p>}
      <button type="submit" disabled={busy || code.length !== 6} className={`${primaryBtn} w-full mt-4`}>
        {busy ? 'Checking…' : 'Continue'}
      </button>
      <div className="flex justify-between items-center mt-4 gap-3">
        <span className={softText}>Lost your phone? Contact Edamame support.</span>
        <button type="button" onClick={onCancel} className={`${textBtn} shrink-0`}>{cancelLabel}</button>
      </div>
    </form>
  );
};
