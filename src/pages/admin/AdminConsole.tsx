// Read-only admin console (docs/plans/admin-console.md). Rendered at /admin by App.tsx OUTSIDE
// AuthProvider and the app shell, and linked from nowhere in the app. It never talks to Supabase
// directly: everything goes through /api/admin/*, which checks the shared-login session cookie
// (api/_lib/adminAuth.ts) and reads aggregates only (counts, ids, firm names; no client data).
import React, { useCallback, useEffect, useState } from 'react';
import { AdminApiError, adminApi, type AccountKind } from '../../services/adminApi';
import { AccountDetailScreen, AccountsScreen, AiCostsScreen, AlertsScreen, OverviewScreen } from './AdminScreens';

type AuthState = 'checking' | 'signed-out' | 'signed-in' | 'unavailable';
type Tab = 'overview' | 'accounts' | 'ai-costs' | 'alerts';
export interface AccountRef { kind: AccountKind; id: string }

const TABS: { id: Tab; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'accounts', label: 'Accounts' },
  { id: 'ai-costs', label: 'AI costs' },
  { id: 'alerts', label: 'Alerts' },
];

/** Keeps the console out of search engines while it's mounted (vercel.json also sends X-Robots-Tag). */
function useNoIndex() {
  useEffect(() => {
    const previousTitle = document.title;
    document.title = 'Edamame admin';
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex, nofollow';
    document.head.appendChild(meta);
    return () => {
      document.title = previousTitle;
      meta.remove();
    };
  }, []);
}

const AdminConsole: React.FC = () => {
  useNoIndex();
  const [auth, setAuth] = useState<AuthState>('checking');
  const [unavailableMessage, setUnavailableMessage] = useState('');
  const [tab, setTab] = useState<Tab>('overview');
  const [account, setAccount] = useState<AccountRef | null>(null);

  const check = useCallback(async () => {
    try {
      await adminApi.me();
      setAuth('signed-in');
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 401) {
        setAuth('signed-out');
      } else {
        setUnavailableMessage(err instanceof Error ? err.message : 'Something went wrong.');
        setAuth('unavailable');
      }
    }
  }, []);

  useEffect(() => { void check(); }, [check]);

  const onSessionExpired = useCallback(() => setAuth('signed-out'), []);

  const signOut = async () => {
    try { await adminApi.logout(); } catch { /* the cookie may already be gone */ }
    setAccount(null);
    setTab('overview');
    setAuth('signed-out');
  };

  if (auth === 'checking') {
    return <Frame><p className="text-sm text-ink-soft">Checking your session…</p></Frame>;
  }
  if (auth === 'unavailable') {
    return (
      <Frame>
        <div className="mx-auto mt-24 max-w-md rounded-2xl border border-amber-300 bg-amber-50 p-6">
          <h1 className="font-display text-xl text-ink">Admin console unavailable</h1>
          <p className="mt-2 text-sm text-ink-soft" role="alert">{unavailableMessage}</p>
          <button type="button" onClick={() => { setAuth('checking'); void check(); }} className="mt-4 rounded-lg bg-edamame-700 px-4 py-2 text-sm font-semibold text-white hover:bg-edamame-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-edamame-700">
            Try again
          </button>
        </div>
      </Frame>
    );
  }
  if (auth === 'signed-out') {
    return <Frame><LoginForm onSignedIn={() => setAuth('signed-in')} /></Frame>;
  }

  return (
    <div className="min-h-screen bg-paper text-ink">
      <header className="flex items-center justify-between border-b border-paper-2 bg-white px-6 py-3">
        <div className="flex items-center gap-3">
          <span className="inline-block h-3 w-3 rounded-full bg-edamame-500" aria-hidden="true" />
          <span className="font-display text-lg">Edamame admin</span>
          <span className="rounded-full bg-paper-2 px-2 py-0.5 text-xs text-ink-soft">read-only</span>
        </div>
        <button type="button" onClick={signOut} className="rounded-lg px-3 py-1.5 text-sm text-ink-soft hover:bg-paper-2 hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-edamame-700">
          Sign out
        </button>
      </header>
      <div className="flex">
        <nav aria-label="Admin sections" className="w-48 shrink-0 border-r border-paper-2 bg-white px-3 py-4">
          <ul className="space-y-1">
            {TABS.map((t) => {
              const active = tab === t.id && !account;
              return (
                <li key={t.id}>
                  <button
                    type="button"
                    aria-current={active ? 'page' : undefined}
                    onClick={() => { setTab(t.id); setAccount(null); }}
                    className={`w-full rounded-lg px-3 py-2 text-left text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-edamame-700 ${
                      active ? 'bg-edamame-50 font-semibold text-edamame-800' : 'text-ink-soft hover:bg-paper hover:text-ink'
                    }`}
                  >
                    {t.label}
                  </button>
                </li>
              );
            })}
          </ul>
        </nav>
        <main className="min-w-0 flex-1 px-8 py-6">
          {account ? (
            <AccountDetailScreen account={account} onBack={() => setAccount(null)} onSessionExpired={onSessionExpired} />
          ) : tab === 'overview' ? (
            <OverviewScreen onSessionExpired={onSessionExpired} />
          ) : tab === 'accounts' ? (
            <AccountsScreen onOpen={setAccount} onSessionExpired={onSessionExpired} />
          ) : tab === 'ai-costs' ? (
            <AiCostsScreen onOpen={setAccount} onSessionExpired={onSessionExpired} />
          ) : (
            <AlertsScreen onOpen={setAccount} onSessionExpired={onSessionExpired} />
          )}
        </main>
      </div>
    </div>
  );
};

const Frame: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="min-h-screen bg-paper px-6 py-10 text-ink">{children}</div>
);

const LoginForm: React.FC<{ onSignedIn: () => void }> = ({ onSignedIn }) => {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await adminApi.login(username, password);
      setPassword('');
      onSignedIn();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed.');
    } finally {
      setBusy(false);
    }
  };

  const inputClass = 'mt-1 w-full rounded-lg border border-paper-2 bg-white px-3 py-2 text-sm text-ink focus:border-edamame-500 focus:outline-none focus:ring-2 focus:ring-edamame-200';

  return (
    <form onSubmit={submit} className="mx-auto mt-24 max-w-sm rounded-2xl border border-paper-2 bg-white p-8 shadow-sm">
      <div className="flex items-center gap-2">
        <span className="inline-block h-3 w-3 rounded-full bg-edamame-500" aria-hidden="true" />
        <h1 className="font-display text-xl">Edamame admin</h1>
      </div>
      <p className="mt-1 text-sm text-ink-soft">Staff only.</p>
      <label className="mt-6 block text-sm font-medium" htmlFor="admin-username">Username</label>
      <input id="admin-username" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} className={inputClass} required />
      <label className="mt-4 block text-sm font-medium" htmlFor="admin-password">Password</label>
      <input id="admin-password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} className={inputClass} required />
      {error && <p className="mt-3 text-sm text-red-700" role="alert">{error}</p>}
      <button type="submit" disabled={busy} className="mt-6 w-full rounded-lg bg-edamame-700 px-4 py-2 text-sm font-semibold text-white hover:bg-edamame-800 disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-edamame-700">
        {busy ? 'Signing in…' : 'Sign in'}
      </button>
    </form>
  );
};

export default AdminConsole;
