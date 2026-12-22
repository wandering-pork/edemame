// Admin console (docs/plans/admin-console.md). Rendered at /admin/* by App.tsx OUTSIDE
// AuthProvider and the app shell, and linked from nowhere in the app. Its data
// all comes through /api/admin/*, which checks the admin session cookie (api/_lib/adminAuth.ts).
// Supabase is used only to sign in, and only when ADMIN_EMAILS is set (AdminAccountLogin). It shows aggregates and account holders (names, emails, firm names),
// never client or case content. Read-only, apart from Rule updates, which writes the platform-wide
// rule changes every firm sees.
//
// Every screen has its own URL (/admin/people, /admin/accounts/firm/<id>, ...), so a refresh keeps
// your place, Back works, and a link to an account can be shared with another admin.
import React, { useCallback, useEffect, useState } from 'react';
import { NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { AdminApiError, adminApi } from '../../services/adminApi';
import { LogoBrand } from '../../components/LogoBrand';
import { AccountDetailRoute, AccountsScreen, AiCostsScreen, AlertsScreen } from './AdminScreens';
import { ActivityScreen, OverviewScreen, PeopleScreen } from './AdminActivityScreens';
import { AdminAccountLogin } from './AdminAccountLogin';
import { RulesScreen } from './AdminRulesScreen';
import { AdminSessionContext, focusRing, inputClass } from './adminUi';

type AuthState = 'checking' | 'signed-out' | 'signed-in' | 'unavailable';

const NAV: { to: string; label: string; end?: boolean }[] = [
  { to: '/admin', label: 'Overview', end: true },
  { to: '/admin/people', label: 'People' },
  { to: '/admin/activity', label: 'Activity' },
  { to: '/admin/accounts', label: 'Accounts' },
  { to: '/admin/ai-costs', label: 'AI costs' },
  { to: '/admin/alerts', label: 'Alerts' },
  { to: '/admin/rules', label: 'Rule updates' },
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
  const [individual, setIndividual] = useState(false);
  const [unavailableMessage, setUnavailableMessage] = useState('');

  const check = useCallback(async () => {
    try {
      setIndividual(!!(await adminApi.me()).email);
      setAuth('signed-in');
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 401) {
        setIndividual(err.code === 'individual_login');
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
    setAuth('signed-out');
  };

  if (auth === 'checking') {
    return <Frame><p role="status" className="mt-24 text-center text-sm text-ink-soft">Checking your session…</p></Frame>;
  }
  if (auth === 'unavailable') {
    return (
      <Frame>
        <div className="mx-auto mt-24 max-w-md rounded-xl border border-amber-300 bg-amber-50 p-6">
          <h1 className="font-serif text-xl font-semibold text-ink">The admin console isn&rsquo;t available</h1>
          <p className="mt-2 text-sm text-ink-soft" role="alert">{unavailableMessage}</p>
          <button type="button" onClick={() => { setAuth('checking'); void check(); }} className={`mt-4 h-9 rounded-lg bg-ink px-4 text-sm font-semibold text-paper hover:bg-ink/85 ${focusRing}`}>
            Try again
          </button>
        </div>
      </Frame>
    );
  }
  if (auth === 'signed-out') {
    return (
      <Frame>
        {individual ? <AdminAccountLogin onSignedIn={() => setAuth('signed-in')} /> : <LoginForm onSignedIn={() => setAuth('signed-in')} />}
      </Frame>
    );
  }

  return (
    <AdminSessionContext.Provider value={{ onSessionExpired }}>
      <div className="min-h-[100dvh] bg-paper text-ink antialiased md:grid md:grid-cols-[13.5rem_minmax(0,1fr)]">
        <aside className="border-b border-ink/10 md:sticky md:top-0 md:flex md:h-[100dvh] md:flex-col md:border-b-0 md:border-r">
          <div className="flex items-center justify-between gap-3 px-5 py-4 md:block md:px-5 md:pb-6 md:pt-6">
            <div>
              <LogoBrand size={112} />
              <p className="mt-1 text-xs font-medium text-ink-soft">Admin</p>
            </div>
            <button type="button" onClick={signOut} className={`rounded-lg px-2 py-1 text-sm text-ink-soft hover:bg-ink/[0.05] hover:text-ink md:hidden ${focusRing}`}>
              Sign out
            </button>
          </div>
          <nav aria-label="Admin sections" className="overflow-x-auto px-3 pb-3 md:flex-1 md:overflow-visible md:pb-0">
            <ul className="flex gap-1 md:flex-col">
              {NAV.map((n) => (
                <li key={n.to}>
                  <NavLink
                    to={n.to}
                    end={n.end}
                    className={({ isActive }) =>
                      `block whitespace-nowrap rounded-lg px-3 py-2 text-sm ${focusRing} ${
                        isActive ? 'bg-ink/[0.07] font-semibold text-ink' : 'text-ink-soft hover:bg-ink/[0.04] hover:text-ink'
                      }`
                    }
                  >
                    {n.label}
                  </NavLink>
                </li>
              ))}
            </ul>
          </nav>
          <div className="hidden border-t border-ink/10 px-5 py-4 md:block">
            <p className="text-xs leading-relaxed text-ink-faint">Shows account holders and usage counts. Never client or case content.</p>
            <button type="button" onClick={signOut} className={`mt-3 rounded-lg text-sm font-medium text-ink-soft hover:text-ink ${focusRing}`}>
              Sign out
            </button>
          </div>
        </aside>
        <main className="min-w-0 px-5 py-8 md:px-10 md:py-10">
          <div className="mx-auto max-w-[1180px]">
            <Routes>
              <Route index element={<OverviewScreen />} />
              <Route path="people" element={<PeopleScreen />} />
              <Route path="activity" element={<ActivityScreen />} />
              <Route path="accounts" element={<AccountsScreen />} />
              <Route path="accounts/:kind/:id" element={<AccountDetailRoute />} />
              <Route path="ai-costs" element={<AiCostsScreen />} />
              <Route path="alerts" element={<AlertsScreen />} />
              <Route path="rules" element={<RulesScreen />} />
              <Route path="*" element={<Navigate to="/admin" replace />} />
            </Routes>
          </div>
        </main>
      </div>
    </AdminSessionContext.Provider>
  );
};

const Frame: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="min-h-[100dvh] bg-paper px-6 py-10 text-ink antialiased">{children}</div>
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
      setError(err instanceof Error ? err.message : "Couldn't sign in.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="mx-auto mt-20 max-w-sm rounded-xl border border-ink/10 bg-white p-8" aria-describedby={error ? 'admin-login-error' : undefined}>
      <LogoBrand size={120} />
      <h1 className="mt-6 font-serif text-2xl font-semibold tracking-tight text-ink">Admin console</h1>
      <p className="mt-1 text-sm text-ink-soft">For the Edamame team.</p>
      <div className="mt-6 grid gap-2">
        <label className="text-sm font-medium text-ink" htmlFor="admin-username">Username</label>
        <input id="admin-username" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} className={`${inputClass} w-full`} required />
      </div>
      <div className="mt-4 grid gap-2">
        <label className="text-sm font-medium text-ink" htmlFor="admin-password">Password</label>
        <input id="admin-password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} className={`${inputClass} w-full`} required />
      </div>
      {error && <p id="admin-login-error" className="mt-3 text-sm text-red-700" role="alert">{error}</p>}
      <button type="submit" disabled={busy} className={`mt-6 h-10 w-full rounded-lg bg-ink text-sm font-semibold text-paper hover:bg-ink/85 active:scale-[0.99] disabled:opacity-60 ${focusRing}`}>
        {busy ? 'Signing in…' : 'Sign in'}
      </button>
    </form>
  );
};

export default AdminConsole;
