// The admin console's screens (see AdminConsole.tsx). Read-only, aggregates only.
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AdminApiError,
  adminApi,
  type AdminAccountDetail,
  type AdminAccountRow,
  type AdminAiCosts,
  type AdminAlert,
  type AdminOverview,
} from '../../services/adminApi';
import {
  accountLabel,
  filterAccounts,
  formatBytes,
  formatCount,
  formatDate,
  formatPercent,
  formatUsd,
  isSelfReported,
  num,
  sortAccounts,
  totalsBy,
  totalsByDay,
  utcDay,
  utcMonth,
  type AccountSortKey,
} from '../../lib/adminFormat';
import type { AccountRef } from './AdminConsole';

interface SessionProps { onSessionExpired: () => void }

// ---------------------------------------------------------------------------
// Shared bits
// ---------------------------------------------------------------------------

function useAdminData<T>(load: () => Promise<T>, onSessionExpired: () => void) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<AdminApiError | null>(null);
  const [loading, setLoading] = useState(true);

  const run = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await load());
    } catch (err) {
      const e = err instanceof AdminApiError ? err : new AdminApiError(0, err instanceof Error ? err.message : 'Something went wrong.');
      if (e.status === 401) {
        onSessionExpired();
        return;
      }
      setData(null);
      setError(e);
    } finally {
      setLoading(false);
    }
  }, [load, onSessionExpired]);

  useEffect(() => { void run(); }, [run]);
  return { data, error, loading, reload: run };
}

const ScreenTitle: React.FC<{ title: string; children?: React.ReactNode }> = ({ title, children }) => (
  <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
    <h1 className="font-display text-2xl text-ink">{title}</h1>
    {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
  </div>
);

const ErrorPanel: React.FC<{ error: AdminApiError; onRetry: () => void }> = ({ error, onRetry }) => (
  <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm" role="alert">
    <p className="font-semibold text-ink">{error.code === 'not_migrated' ? 'No data yet' : "Couldn't load this report"}</p>
    <p className="mt-1 text-ink-soft">{error.message}</p>
    {(error.code || error.detail) && (
      <p className="mt-1 font-mono text-xs text-ink-faint">
        {error.status ? `HTTP ${error.status}` : ''}{error.code ? ` · ${error.code}` : ''}{error.detail ? ` · ${error.detail}` : ''}
      </p>
    )}
    <button type="button" onClick={onRetry} className="mt-3 rounded-lg border border-amber-400 px-3 py-1 text-xs font-semibold text-ink hover:bg-amber-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-edamame-700">
      Retry
    </button>
  </div>
);

const Loading: React.FC = () => <p className="text-sm text-ink-soft">Loading…</p>;
const Empty: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <p className="rounded-xl border border-dashed border-paper-2 bg-white p-6 text-center text-sm text-ink-soft">{children}</p>
);

const Card: React.FC<{ title?: string; note?: string; children: React.ReactNode; className?: string }> = ({ title, note, children, className = '' }) => (
  <section className={`rounded-xl border border-paper-2 bg-white p-5 ${className}`}>
    {title && <h2 className="text-sm font-semibold text-ink">{title}</h2>}
    {note && <p className="mt-0.5 text-xs text-ink-faint">{note}</p>}
    <div className={title ? 'mt-3' : ''}>{children}</div>
  </section>
);

const Stat: React.FC<{ label: string; value: string; sub?: string }> = ({ label, value, sub }) => (
  <div className="rounded-xl border border-paper-2 bg-white p-4">
    <p className="text-xs font-medium uppercase tracking-wide text-ink-faint">{label}</p>
    <p className="mt-1 font-display text-2xl text-ink">{value}</p>
    {sub && <p className="mt-0.5 text-xs text-ink-soft">{sub}</p>}
  </div>
);

const SelfReported: React.FC = () => (
  <span title="Local Storage numbers come from the browser and can be missing or duplicated" className="ml-1 rounded bg-paper-2 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-ink-soft">
    self-reported
  </span>
);

/** A labelled horizontal bar list (CSS only). */
const BarList: React.FC<{ rows: { label: string; value: number; display: string }[] }> = ({ rows }) => {
  const max = Math.max(0, ...rows.map((r) => r.value));
  return (
    <ul className="space-y-2">
      {rows.map((r) => (
        <li key={r.label} className="grid grid-cols-[10rem_1fr_6rem] items-center gap-3 text-sm">
          <span className="truncate text-ink-soft" title={r.label}>{r.label}</span>
          <span className="h-2.5 rounded-full bg-paper">
            <span className="block h-2.5 rounded-full bg-edamame-500" style={{ width: max > 0 ? `${Math.max(2, (r.value / max) * 100)}%` : '0%' }} />
          </span>
          <span className="text-right font-mono text-xs text-ink">{r.display}</span>
        </li>
      ))}
    </ul>
  );
};

/** Daily cost columns (CSS only). */
const DailyBars: React.FC<{ days: { day: string; cost: number; calls: number }[] }> = ({ days }) => {
  const max = Math.max(0, ...days.map((d) => d.cost));
  return (
    <div>
      <div className="flex h-32 items-end gap-0.5" role="img" aria-label="AI cost per day">
        {days.map((d) => (
          <div
            key={d.day}
            title={`${d.day}: ${formatUsd(d.cost)} · ${formatCount(d.calls)} calls`}
            className="flex-1 rounded-t bg-edamame-500 hover:bg-edamame-700"
            style={{ height: max > 0 ? `${Math.max(2, (d.cost / max) * 100)}%` : '2%' }}
          />
        ))}
      </div>
      {days.length > 0 && (
        <div className="mt-1 flex justify-between font-mono text-[10px] text-ink-faint">
          <span>{days[0].day}</span>
          <span>{days[days.length - 1].day}</span>
        </div>
      )}
    </div>
  );
};

const inputClass = 'rounded-lg border border-paper-2 bg-white px-2 py-1 text-sm text-ink focus:border-edamame-500 focus:outline-none focus:ring-2 focus:ring-edamame-200';
const linkButton = 'text-left text-edamame-800 underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-edamame-700';

const MonthPicker: React.FC<{ value: string; onChange: (v: string) => void }> = ({ value, onChange }) => (
  <label className="flex items-center gap-2 text-sm text-ink-soft">
    Month
    <input type="month" value={value} max={utcMonth(new Date())} onChange={(e) => e.target.value && onChange(e.target.value)} className={inputClass} />
  </label>
);

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------

export const OverviewScreen: React.FC<SessionProps> = ({ onSessionExpired }) => {
  const [month, setMonth] = useState(() => utcMonth(new Date()));
  const load = useCallback(() => adminApi.overview(month), [month]);
  const { data, error, loading, reload } = useAdminData<AdminOverview>(load, onSessionExpired);

  return (
    <div>
      <ScreenTitle title="Overview"><MonthPicker value={month} onChange={setMonth} /></ScreenTitle>
      {loading && <Loading />}
      {error && <ErrorPanel error={error} onRetry={reload} />}
      {data && !loading && (
        <>
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <Stat label="Active users (month)" value={formatCount(data.mau)} sub={`${formatCount(data.mau_local)} local · ${formatCount(data.mau_cloud)} cloud`} />
            <Stat label="Sign-ups" value={formatCount(data.signups)} sub="new logins created this month" />
            <Stat label="AI spend" value={formatUsd(data.ai_cost_usd)} sub={`last month ${formatUsd(data.ai_cost_usd_last_month)}`} />
            <Stat label="AI cost per active user" value={data.cost_per_active_user === null ? '—' : formatUsd(data.cost_per_active_user)} />
            <Stat label="Accounts with activity" value={formatCount(data.active_accounts)} sub={`${formatCount(data.firms_total)} firms in total`} />
            <Stat label="Cases opened" value={formatCount(data.cases_opened)} />
            <Stat label="AI calls" value={formatCount(data.ai_calls)} sub={`${formatCount(data.ai_failures)} failed · last month ${formatCount(data.ai_calls_last_month)}`} />
            <Stat label="Unpriced AI calls" value={formatCount(data.ai_calls_unpriced)} sub={num(data.ai_calls_unpriced) > 0 ? 'spend is a lower bound' : 'all calls priced'} />
          </div>
          <Card className="mt-6" title="Local vs cloud active users" note="Someone who used both modes counts in both. Local numbers are self-reported.">
            <BarList rows={[
              { label: 'Local Storage', value: num(data.mau_local), display: formatCount(data.mau_local) },
              { label: 'Cloud Storage', value: num(data.mau_cloud), display: formatCount(data.mau_cloud) },
            ]} />
          </Card>
          {num(data.mau) === 0 && num(data.ai_calls) === 0 && (
            <div className="mt-6"><Empty>No usage recorded for this month yet.</Empty></div>
          )}
        </>
      )}
    </div>
  );
};

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------

const ACCOUNT_COLUMNS: { key: AccountSortKey; label: string; numeric?: boolean }[] = [
  { key: 'name', label: 'Account' },
  { key: 'storage_mode', label: 'Storage' },
  { key: 'members', label: 'Members', numeric: true },
  { key: 'cases_opened', label: 'Cases opened', numeric: true },
  { key: 'ai_calls', label: 'AI calls', numeric: true },
  { key: 'ai_cost_usd', label: 'AI cost', numeric: true },
  { key: 'last_active', label: 'Last active' },
];

export const AccountsScreen: React.FC<SessionProps & { onOpen: (a: AccountRef) => void }> = ({ onOpen, onSessionExpired }) => {
  const [month, setMonth] = useState(() => utcMonth(new Date()));
  const [query, setQuery] = useState('');
  const [sortKey, setSortKey] = useState<AccountSortKey>('ai_cost_usd');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const load = useCallback(() => adminApi.accounts(month), [month]);
  const { data, error, loading, reload } = useAdminData<AdminAccountRow[]>(load, onSessionExpired);

  const rows = useMemo(() => sortAccounts(filterAccounts(data ?? [], query), sortKey, sortDir), [data, query, sortKey, sortDir]);

  const toggleSort = (key: AccountSortKey) => {
    if (key === sortKey) setSortDir(sortDir === 'asc' ? 'desc' : 'asc');
    else { setSortKey(key); setSortDir(key === 'name' || key === 'storage_mode' ? 'asc' : 'desc'); }
  };

  return (
    <div>
      <ScreenTitle title="Accounts">
        <input type="search" aria-label="Search accounts by name" placeholder="Search by name or id" value={query} onChange={(e) => setQuery(e.target.value)} className={`${inputClass} w-56`} />
        <MonthPicker value={month} onChange={setMonth} />
        <a href={adminApi.accountsCsvUrl(month)} className="rounded-lg border border-paper-2 bg-white px-3 py-1 text-sm font-medium text-ink hover:bg-paper-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-edamame-700">
          Export CSV
        </a>
      </ScreenTitle>
      {loading && <Loading />}
      {error && <ErrorPanel error={error} onRetry={reload} />}
      {data && !loading && (data.length === 0 ? <Empty>No accounts yet.</Empty> : (
        <div className="overflow-x-auto rounded-xl border border-paper-2 bg-white">
          <table className="w-full text-sm">
            <thead className="border-b border-paper-2 bg-paper text-xs text-ink-soft">
              <tr>
                {ACCOUNT_COLUMNS.map((c) => (
                  <th key={c.key} scope="col" aria-sort={sortKey === c.key ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'} className={`px-3 py-2 font-semibold ${c.numeric ? 'text-right' : 'text-left'}`}>
                    <button type="button" onClick={() => toggleSort(c.key)} className="hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-edamame-700">
                      {c.label}{sortKey === c.key ? (sortDir === 'asc' ? ' ▲' : ' ▼') : ''}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={`${r.account_kind}:${r.account_id}`} className="border-b border-paper last:border-0 hover:bg-paper/60">
                  <td className="px-3 py-2">
                    <button type="button" onClick={() => onOpen({ kind: r.account_kind, id: r.account_id })} className={linkButton}>
                      {accountLabel(r.account_kind, r.account_id, r.firm_name, r.storage_mode)}
                    </button>
                    <span className="ml-2 text-xs text-ink-faint">{r.account_kind === 'firm' ? 'firm' : 'solo'}</span>
                  </td>
                  <td className="px-3 py-2 text-ink-soft">{r.storage_mode ?? '—'}{isSelfReported(r.storage_mode) && <SelfReported />}</td>
                  <td className="px-3 py-2 text-right font-mono">{r.members === null ? '—' : formatCount(r.members)}</td>
                  <td className="px-3 py-2 text-right font-mono">{formatCount(r.cases_opened)}</td>
                  <td className="px-3 py-2 text-right font-mono">{formatCount(r.ai_calls)}</td>
                  <td className="px-3 py-2 text-right font-mono">{formatUsd(r.ai_cost_usd)}{num(r.ai_calls_unpriced) > 0 ? '+' : ''}</td>
                  <td className="px-3 py-2 font-mono text-xs text-ink-soft">{formatDate(r.last_active)}</td>
                </tr>
              ))}
              {rows.length === 0 && (
                <tr><td colSpan={ACCOUNT_COLUMNS.length} className="px-3 py-6 text-center text-ink-soft">No accounts match “{query}”.</td></tr>
              )}
            </tbody>
          </table>
          <p className="border-t border-paper-2 px-3 py-2 text-xs text-ink-faint">
            {rows.length} of {data.length} accounts. “+” after a cost means some calls weren't priced, so the cost is a lower bound.
          </p>
        </div>
      ))}
    </div>
  );
};

// ---------------------------------------------------------------------------
// Account detail
// ---------------------------------------------------------------------------

export const AccountDetailScreen: React.FC<SessionProps & { account: AccountRef; onBack: () => void }> = ({ account, onBack, onSessionExpired }) => {
  const load = useCallback(() => adminApi.account(account.kind, account.id), [account.kind, account.id]);
  const { data, error, loading, reload } = useAdminData<AdminAccountDetail | null>(load, onSessionExpired);
  const latestMode = data?.monthly[0]?.storage_mode ?? (account.kind === 'firm' ? 'cloud' : 'local');

  return (
    <div>
      <button type="button" onClick={onBack} className={`${linkButton} mb-3 text-sm`}>← Back</button>
      <ScreenTitle title={data ? accountLabel(data.account_kind, data.account_id, data.firm_name, latestMode) : 'Account'}>
        <span className="font-mono text-xs text-ink-faint">{account.kind} · {account.id}</span>
      </ScreenTitle>
      {loading && <Loading />}
      {error && <ErrorPanel error={error} onRetry={reload} />}
      {data && !loading && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <Stat label="Kind" value={data.account_kind === 'firm' ? 'Firm' : 'Solo'} sub={latestMode} />
            <Stat label="Active members" value={data.members === null ? '—' : formatCount(data.members)} />
            <Stat label="Last active" value={formatDate(data.last_active)} />
            <Stat
              label="AI turns (30 days)"
              value={data.ai_turns_30d ? formatCount(data.ai_turns_30d.turns) : '—'}
              sub={data.ai_turns_30d ? `${formatCount(data.ai_turns_30d.limit_hits)} limit hits · ${formatCount(data.ai_turns_30d.errors)} errors` : undefined}
            />
          </div>

          <Card title="Usage by month" note={isSelfReported(latestMode) ? 'Local Storage figures are self-reported by the browser.' : undefined}>
            {data.monthly.length === 0 ? <Empty>No usage recorded in the last 12 months.</Empty> : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="text-xs text-ink-soft">
                    <tr>
                      {['Month', 'Storage', 'Active users', 'Cases opened', 'Cases closed', 'Clients added', 'AI calls', 'AI failures', 'AI cost'].map((h, i) => (
                        <th key={h} scope="col" className={`px-2 py-1 font-semibold ${i < 2 ? 'text-left' : 'text-right'}`}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {data.monthly.map((m) => (
                      <tr key={m.month} className="border-t border-paper">
                        <td className="px-2 py-1 font-mono text-xs">{m.month.slice(0, 7)}</td>
                        <td className="px-2 py-1 text-ink-soft">{m.storage_mode}{isSelfReported(m.storage_mode) && <SelfReported />}</td>
                        <td className="px-2 py-1 text-right font-mono">{formatCount(m.active_users)}</td>
                        <td className="px-2 py-1 text-right font-mono">{formatCount(m.cases_opened)}</td>
                        <td className="px-2 py-1 text-right font-mono">{formatCount(m.cases_closed)}</td>
                        <td className="px-2 py-1 text-right font-mono">{formatCount(m.clients_created)}</td>
                        <td className="px-2 py-1 text-right font-mono">{formatCount(m.ai_calls)}</td>
                        <td className="px-2 py-1 text-right font-mono">{formatCount(m.ai_failures)}</td>
                        <td className="px-2 py-1 text-right font-mono">{formatUsd(m.ai_cost_usd)}{num(m.ai_calls_unpriced) > 0 ? '+' : ''}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <Card title="AI cost by feature" note="Last 30 days">
            {data.ai_by_feature_30d.length === 0 ? <Empty>No AI calls in the last 30 days.</Empty> : (
              <BarList rows={data.ai_by_feature_30d.map((f) => ({
                label: f.feature,
                value: num(f.cost_usd),
                display: `${formatUsd(f.cost_usd)} · ${formatCount(f.calls)}`,
              }))} />
            )}
          </Card>

          {data.account_kind === 'firm' ? (
            <Card title="Latest snapshot" note={data.latest_snapshot ? `Counted on the server, as of ${data.latest_snapshot.as_of}` : undefined}>
              {!data.latest_snapshot ? <Empty>No snapshot yet (the daily snapshot runs at 17:00 UTC).</Empty> : (
                <>
                  <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm md:grid-cols-4">
                    {([
                      ['Cases', formatCount(data.latest_snapshot.cases_total)],
                      ['Open / closed', `${formatCount(data.latest_snapshot.cases_open)} / ${formatCount(data.latest_snapshot.cases_closed)}`],
                      ['Clients', formatCount(data.latest_snapshot.clients_total)],
                      ['Tasks', formatCount(data.latest_snapshot.tasks_total)],
                      ['Custom templates', formatCount(data.latest_snapshot.custom_templates_total)],
                      ['Files', formatCount(data.latest_snapshot.files_total)],
                      ['Storage used', formatBytes(data.latest_snapshot.file_bytes_total)],
                      ['Active members', formatCount(data.latest_snapshot.active_members)],
                    ] as const).map(([k, v]) => (
                      <div key={k}><dt className="text-xs text-ink-faint">{k}</dt><dd className="font-mono">{v}</dd></div>
                    ))}
                  </dl>
                  {Object.keys(data.latest_snapshot.cases_by_visa ?? {}).length > 0 && (
                    <div className="mt-4">
                      <p className="mb-2 text-xs text-ink-faint">Cases by visa subclass</p>
                      <BarList rows={Object.entries(data.latest_snapshot.cases_by_visa).sort((a, b) => num(b[1]) - num(a[1])).map(([visa, n]) => ({
                        label: visa, value: num(n), display: formatCount(n),
                      }))} />
                    </div>
                  )}
                </>
              )}
            </Card>
          ) : (
            <Card title="Latest counts" note="Self-reported by the browser when the app was opened">
              {!data.self_reported?.counts ? <Empty>No counts reported yet.</Empty> : (
                <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm md:grid-cols-4">
                  {Object.entries(data.self_reported.counts).map(([k, v]) => (
                    <div key={k}><dt className="text-xs text-ink-faint">{k.replace(/_/g, ' ')}</dt><dd className="font-mono">{formatCount(v)}</dd></div>
                  ))}
                  <div><dt className="text-xs text-ink-faint">reported</dt><dd className="font-mono">{formatDate(data.self_reported.reported_at)}</dd></div>
                </dl>
              )}
            </Card>
          )}
        </div>
      )}
      {!loading && !error && data === null && <Empty>No such account.</Empty>}
    </div>
  );
};

// ---------------------------------------------------------------------------
// AI costs
// ---------------------------------------------------------------------------

export const AiCostsScreen: React.FC<SessionProps & { onOpen: (a: AccountRef) => void }> = ({ onOpen, onSessionExpired }) => {
  const [from, setFrom] = useState(() => utcDay(new Date(), -29));
  const [to, setTo] = useState(() => utcDay(new Date()));
  const load = useCallback(() => adminApi.aiCosts(from, to), [from, to]);
  const { data, error, loading, reload } = useAdminData<AdminAiCosts>(load, onSessionExpired);

  const days = useMemo(() => totalsByDay(data?.daily ?? []), [data]);
  const byFeature = useMemo(() => totalsBy(data?.daily ?? [], 'feature'), [data]);
  const byModel = useMemo(() => totalsBy(data?.daily ?? [], 'model'), [data]);

  return (
    <div>
      <ScreenTitle title="AI costs">
        <label className="flex items-center gap-2 text-sm text-ink-soft">From
          <input type="date" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} className={inputClass} />
        </label>
        <label className="flex items-center gap-2 text-sm text-ink-soft">To
          <input type="date" value={to} min={from} max={utcDay(new Date())} onChange={(e) => e.target.value && setTo(e.target.value)} className={inputClass} />
        </label>
      </ScreenTitle>
      {loading && <Loading />}
      {error && <ErrorPanel error={error} onRetry={reload} />}
      {data && !loading && (num(data.totals.calls) === 0 ? <Empty>No AI calls between {data.from} and {data.to}.</Empty> : (
        <div className="space-y-6">
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <Stat label="AI spend" value={formatUsd(data.totals.cost_usd)} sub={`${formatCount(data.totals.calls)} calls${num(data.totals.unpriced_calls) > 0 ? ` · ${formatCount(data.totals.unpriced_calls)} unpriced` : ''}`} />
            <Stat label="Edie cache hit rate" value={formatPercent(data.totals.edie_cache_hit_rate)} sub="cached ÷ input tokens" />
            <Stat label="Failure rate" value={formatPercent(data.totals.failure_rate)} sub={`${formatCount(data.totals.failures)} failed`} />
            <Stat label="Fallback rate" value={formatPercent(data.totals.fallback_rate)} sub={`${formatCount(data.totals.fallbacks)} answered by the fallback model`} />
          </div>
          <Card title="Cost per day"><DailyBars days={days} /></Card>
          <div className="grid gap-6 lg:grid-cols-2">
            <Card title="By feature">
              <BarList rows={byFeature.map((g) => ({ label: g.key, value: g.cost, display: `${formatUsd(g.cost)} · ${formatCount(g.calls)}` }))} />
            </Card>
            <Card title="By model">
              <BarList rows={byModel.map((g) => ({ label: g.key, value: g.cost, display: `${formatUsd(g.cost)} · ${formatCount(g.calls)}` }))} />
            </Card>
          </div>
          <Card title="Top 10 accounts by AI cost">
            <ol className="space-y-1 text-sm">
              {data.top_accounts.map((a, i) => (
                <li key={`${a.account_kind}:${a.account_id}`} className="flex items-center justify-between gap-3 border-b border-paper py-1 last:border-0">
                  <span className="flex items-center gap-2">
                    <span className="w-5 text-right font-mono text-xs text-ink-faint">{i + 1}</span>
                    <button type="button" onClick={() => onOpen({ kind: a.account_kind, id: a.account_id })} className={linkButton}>
                      {accountLabel(a.account_kind, a.account_id, a.firm_name)}
                    </button>
                  </span>
                  <span className="font-mono text-xs">{formatUsd(a.cost_usd)} · {formatCount(a.calls)} calls</span>
                </li>
              ))}
            </ol>
          </Card>
          <Card title="Daily detail" note="One row per day, feature and model">
            <div className="max-h-96 overflow-auto">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-white text-ink-soft">
                  <tr>{['Day', 'Feature', 'Model', 'Calls', 'Failures', 'Input tokens', 'Cached', 'Output', 'Cost'].map((h, i) => (
                    <th key={h} scope="col" className={`px-2 py-1 font-semibold ${i < 3 ? 'text-left' : 'text-right'}`}>{h}</th>
                  ))}</tr>
                </thead>
                <tbody className="font-mono">
                  {[...data.daily].reverse().map((r) => (
                    <tr key={`${r.day}:${r.feature}:${r.model}`} className="border-t border-paper">
                      <td className="px-2 py-1">{r.day}</td>
                      <td className="px-2 py-1">{r.feature}</td>
                      <td className="px-2 py-1">{r.model}</td>
                      <td className="px-2 py-1 text-right">{formatCount(r.calls)}</td>
                      <td className="px-2 py-1 text-right">{formatCount(r.failures)}</td>
                      <td className="px-2 py-1 text-right">{formatCount(r.input_tokens)}</td>
                      <td className="px-2 py-1 text-right">{formatCount(r.cached_tokens)}</td>
                      <td className="px-2 py-1 text-right">{formatCount(r.output_tokens)}</td>
                      <td className="px-2 py-1 text-right">{formatUsd(r.cost_usd)}{num(r.unpriced_calls) > 0 ? '+' : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      ))}
    </div>
  );
};

// ---------------------------------------------------------------------------
// Alerts
// ---------------------------------------------------------------------------

const RULE_TEXT: Record<AdminAlert['rule'], string> = {
  ai_cost_spike: 'AI cost today is over 5× its 7-day average',
  local_inactive: 'Local account hasn’t opened the app for 14+ days',
  ai_failure_rate: 'AI failure rate over 10% yesterday',
};

function alertDetail(a: AdminAlert): string {
  const d = a.detail ?? {};
  switch (a.rule) {
    case 'ai_cost_spike':
      return `${formatUsd(d.cost_today)} today vs ${formatUsd(d.avg_daily_7d)} a day on average`;
    case 'local_inactive':
      return `Last opened ${formatDate(typeof d.last_app_opened === 'string' ? d.last_app_opened : null)} (${formatCount(d.days_since)} days ago, self-reported)`;
    case 'ai_failure_rate':
      return `${formatCount(d.failures)} of ${formatCount(d.calls)} calls failed on ${String(d.day ?? '')} (${formatPercent(num(d.failure_rate))})`;
  }
}

export const AlertsScreen: React.FC<SessionProps & { onOpen: (a: AccountRef) => void }> = ({ onOpen, onSessionExpired }) => {
  const load = useCallback(() => adminApi.alerts(), []);
  const { data, error, loading, reload } = useAdminData<AdminAlert[]>(load, onSessionExpired);

  return (
    <div>
      <ScreenTitle title="Alerts">
        <button type="button" onClick={reload} className="rounded-lg border border-paper-2 bg-white px-3 py-1 text-sm font-medium text-ink hover:bg-paper-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-edamame-700">Refresh</button>
      </ScreenTitle>
      <p className="mb-4 text-sm text-ink-soft">Checked when you open this page. No notifications are sent.</p>
      {loading && <Loading />}
      {error && <ErrorPanel error={error} onRetry={reload} />}
      {data && !loading && (data.length === 0 ? <Empty>Nothing needs attention.</Empty> : (
        <ul className="space-y-3">
          {data.map((a, i) => (
            <li key={`${a.rule}:${a.account_id ?? i}`} className={`rounded-xl border bg-white p-4 ${a.rule === 'local_inactive' ? 'border-paper-2' : 'border-red-200'}`}>
              <p className="text-sm font-semibold text-ink">{RULE_TEXT[a.rule] ?? a.rule}</p>
              <p className="mt-1 text-sm text-ink-soft">
                {a.account_kind && a.account_id ? (
                  <>
                    <button type="button" onClick={() => onOpen({ kind: a.account_kind!, id: a.account_id! })} className={linkButton}>
                      {accountLabel(a.account_kind, a.account_id, a.firm_name)}
                    </button>
                    {' · '}
                  </>
                ) : null}
                {alertDetail(a)}
              </p>
            </li>
          ))}
        </ul>
      ))}
    </div>
  );
};
