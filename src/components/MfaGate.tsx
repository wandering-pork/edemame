import React, { useEffect, useState } from 'react';
import { LogoBrand } from '@/components/LogoBrand';
import { MfaChallenge } from '@/components/MfaChallenge';
import { useAuth } from '@/contexts/AuthContext';
import { needsCode } from '@/lib/mfa';

/**
 * Holds back everything behind sign-in until someone with an authenticator app has entered a code.
 * Checked once per signed-in person, not on every token refresh, so the app isn't remounted. If the
 * check itself fails the app is let through: the database still refuses to show anything.
 */
export const MfaGate: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, session, signOut } = useAuth();
  const [state, setState] = useState<'checking' | 'needed' | 'ok'>('checking');
  const token = session?.access_token;
  const userId = user?.id;

  useEffect(() => {
    // Dev offline mode has a user but no session.
    if (!token) {
      setState('ok');
      return;
    }
    let current = true;
    setState('checking');
    needsCode(token)
      .then(needed => { if (current) setState(needed ? 'needed' : 'ok'); })
      .catch(err => {
        console.error('Could not check two-step sign-in:', err);
        if (current) setState('ok');
      });
    return () => { current = false; };
    // Only when the person changes: `token` is renewed about every hour.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  if (state === 'ok') return <>{children}</>;
  return (
    <div className="min-h-screen bg-paper dark:bg-plate flex flex-col items-center justify-center px-4">
      {state === 'checking' ? (
        <div className="w-8 h-8 border-2 border-edamame-500 border-t-transparent rounded-full animate-spin" />
      ) : (
        <div className="w-full max-w-sm">
          <div className="flex justify-center mb-8"><LogoBrand /></div>
          <MfaChallenge onVerified={() => setState('ok')} onCancel={() => void signOut()} />
        </div>
      )}
    </div>
  );
};
