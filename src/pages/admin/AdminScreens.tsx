// Admin console: Accounts, Account detail, AI costs and Alerts. Read-only, aggregates only, plus
// the names and emails of account holders. Never client or case content.
import React, { useCallback, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  adminApi,
  type AccountKind,
  type AdminAccountDetail,
  type AdminAccountRow,
  type AdminAiCosts,
  type AdminAlert,
} from '../../services/adminApi';
import {
  accountLabel,
  featureLabel,
  filterAccounts,
  formatBytes,
  formatCount,
  formatDate,
  formatPercent,
  formatRelative,
  formatUsd,
  isSelfReported,
  num,
  personLabel,
  sortAccounts,
  storageLabel,
  totalsBy,
  totalsByDay,
  utcDay,
  utcMonth,
  type AccountSortKey,
} from '../../lib/adminFormat';
import {
  BarList,
  DayColumns,
  EmptyState,
  ErrorPanel,
  Figure,
  FocalFigure,
  NoUsageYet,
  PageHeader,
  Section,
  SelfReported,
  Skeleton,
  Tag,
  When,
  buttonSecondary,
  focusRing,
  inputClass,
  linkClass,
  panelClass,
  useAdminData,
} from './adminUi';
import { PagedActivityFeed, accountPath } from './AdminActivityScreens';

const MonthPicker: React.FC<{ value: string; onChange: (v: string) => void }> = ({ value, onChange }) => (
  <label className="flex items-center gap-2 text-sm text-ink-soft">
    Month (UTC)
    <input type="month" value={value} max={utcMonth(new Date())} onChange={(e) => e.target.value && onChange(e.target.value)} className={inputClass} />
  </label>
);

const th = 'px-4 py-2.5 font-medium';
const td = 'px-4 py-3';

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------

const ACCOUNT_COLUMNS: { key: AccountSortKey; label: string; numeric?: boolean }[] = [
  { key: 'name', label: 'Account' },
  { key: 'storage_mode', label: 'Storage' },
  { key: 'members', label: 'Members', numeric: true },
  { key: 'cases_opened', label: 'Cases opened', numeric: true },
  { key: 'ai_calls', label: 'AI uses', numeric: true },
  { key: 'ai_cost_usd', label: 'AI cost', numeric: true },
  { key: 'last_active', label: 'Last active' },
];

export const AccountsScreen: React.FC = () => {
  const [month, setMonth] = useState(() => utcMonth(new Date()));
  const [query, setQuery] = useState('');
  const [sortKey, setSortKey] = useState<AccountSortKey>('last_active');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const { data, error, loading, reload } = useAdminData<AdminAccountRow[]>(useCallback(() => adminApi.accounts(month), [month]));

  const rows = useMemo(() => sortAccounts(filterAccounts(data ?? [], query), sortKey, sortDir), [data, query, sortKey, sortDir]);

  const toggleSort = (key: AccountSortKey) => {
    if (key === sortKey) setSortDir(sortDir === 'asc' ? 'desc' : 'asc');
    else { setSortKey(key); setSortDir(key === 'name' || key === 'storage_mode' ? 'asc' : 'desc'); }
  };

  return (
    <div>
      <PageHeader
        title="Accounts"
        description="Firms, and people working on their own. Usage figures are for the month you pick."
        actions={
          <>
            <input type="search" aria-label="Search accounts by name or email" placeholder="Search name or email" value={query} onChange={(e) => setQuery(e.target.value)} className={`${inputClass} w-56`} />
            <MonthPicker value={month} onChange={setMonth} />
            <a href={adminApi.accountsCsvUrl(month)} className={buttonSecondary}>Download CSV</a>
          </>
        }
      />
      {loading ? <Skeleton rows={8} label="Loading accounts" /> : error ? <ErrorPanel error={error} onRetry={reload} /> : data && (
        data.length === 0 ? <EmptyState title="No accounts yet">Accounts appear here as soon as someone signs up.</EmptyState> : (
          <div className={`${panelClass} overflow-x-auto`}>
            <table className="w-full text-sm">
              <caption className="sr-only">Accounts, sortable by each column</caption>
              <thead className="border-b border-ink/10 text-[13px] text-ink-soft">
                <tr>
                  {ACCOUNT_COLUMNS.map((c) => (
                    <th key={c.key} scope="col" aria-sort={sortKey === c.key ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'} className={`${th} ${c.numeric ? 'text-right' : 'text-left'}`}>
                      <button type="button" onClick={() => toggleSort(c.key)} className={`inline-flex items-center gap-1 rounded hover:text-ink ${focusRing}`}>
                        {c.label}
                        <span aria-hidden="true" className={sortKey === c.key ? 'text-ink' : 'text-transparent'}>{sortDir === 'asc' ? '↑' : '↓'}</span>
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-ink/[0.07]">
                {rows.map((r) => (
                  <tr key={`${r.account_kind}:${r.account_id}`} className="hover:bg-paper/60">
                    <td className={td}>
                      <Link to={accountPath(r.account_kind, r.account_id)} className={`block rounded ${focusRing}`}>
                        <span className="block font-medium text-ink hover:underline">
                          {accountLabel(r.account_kind, r.account_id, r.firm_name, r.storage_mode, { name: r.holder_name, email: r.holder_email })}
                        </span>
                        <span className="block text-xs text-ink-faint">
                          {r.account_kind === 'firm' ? `Firm${r.holder_email ? `, created by ${r.holder_email}` : ''}` : `Solo${r.holder_name && r.holder_email ? `, ${r.holder_email}` : ''}`}
                        </span>
                      </Link>
                    </td>
                    <td className={`${td} text-ink-soft`}>
                      <span className="inline-flex items-center gap-1.5">{storageLabel(r.storage_mode)}{isSelfReported(r.storage_mode) && <SelfReported />}</span>
                    </td>
                    <td className={`${td} text-right tabular-nums`}>{r.members === null ? <span className="text-ink-faint">n/a</span> : formatCount(r.members)}</td>
                    <td className={`${td} text-right tabular-nums`}>{formatCount(r.cases_opened)}</td>
                    <td className={`${td} text-right tabular-nums`}>{formatCount(r.ai_calls)}</td>
                    <td className={`${td} text-right tabular-nums`}>{formatUsd(r.ai_cost_usd)}{num(r.ai_calls_unpriced) > 0 && <span title="Some calls weren't priced, so this is a lower bound">+</span>}</td>
                    <td className={`${td} text-ink-soft`}><When value={r.last_active} /></td>
                  </tr>
                ))}
                {rows.length === 0 && (
                  <tr><td colSpan={ACCOUNT_COLUMNS.length} className="px-4 py-8 text-center text-ink-soft">No accounts match &ldquo;{query}&rdquo;.</td></tr>
                )}
              </tbody>
            </table>
            <p className="border-t border-ink/10 px-4 py-2.5 text-xs text-ink-faint">
              {rows.length} of {data.length} accounts. A &ldquo;+&rdquo; after a cost means some calls weren&rsquo;t priced, so the cost is a lower bound.
            </p>
          </div>
        )
      )}
    </div>
  );
};

// ---------------------------------------------------------------------------
// Account detail (/admin/accounts/:kind/:id)
// ---------------------------------------------------------------------------

export const AccountDetailRoute: React.FC = () => {
  const { kind, id } = useParams();
  if ((kind !== 'firm' && kind !== 'user') || !id) {
    return <EmptyState title="That account link isn't valid"><Link to="/admin/accounts" className={linkClass}>See all accounts</Link></EmptyState>;
  }
  return <AccountDetailScreen kind={kind} id={id} />;
};

const AccountDetailScreen: React.FC<{ kind: AccountKind; id: string }> = ({ kind, id }) => {
  const { data, error, loading, reload } = useAdminData<AdminAccountDetail | null>(useCallback(() => adminApi.account(kind, id), [kind, id]));
  const latestMode = data?.monthly[0]?.storage_mode ?? (kind === 'firm' ? 'cloud' : null);
  const solo = data?.people[0];
  const title = data
    ? accountLabel(data.account_kind, data.account_id, data.firm_name, latestMode, { name: solo?.full_name, email: solo?.email })
    : 'Account';
  const back = <Link to="/admin/accounts" className={linkClass}>All accounts</Link>;

  if (loading) return <div><PageHeader title="Account" back={back} /><Skeleton rows={6} label="Loading account" /></div>;
  if (error) return <div><PageHeader title="Account" back={back} /><ErrorPanel error={error} onRetry={reload} /></div>;
  if (!data) return <div><PageHeader title="Account" back={back} /><EmptyState title="No such account">It may have been deleted.</EmptyState></div>;

  const thisMonth = data.monthly[0];

  return (
    <div>
      <PageHeader
        title={title}
        back={back}
        description={
          <span className="inline-flex flex-wrap items-center gap-2">
            {data.account_kind === 'firm' ? 'Firm' : 'Solo account'}, {storageLabel(latestMode)}
            {isSelfReported(latestMode) && <SelfReported />}
            <span className="font-mono text-xs text-ink-faint">{data.account_id}</span>
          </span>
        }
      />

      <div className="space-y-12">
        <div className="grid grid-cols-2 gap-x-6 gap-y-6 sm:grid-cols-4">
          <Figure label="Last active" value={data.last_active ? formatRelative(data.last_active) : 'Not yet'} detail={data.last_active ? formatDate(data.last_active) : undefined} />
          <Figure label="Active members" value={data.members === null ? '1' : formatCount(data.members)} />
          <Figure label="AI uses, 30 days" value={data.ai_turns_30d ? formatCount(data.ai_turns_30d.turns) : '0'} detail={data.ai_turns_30d ? `${formatCount(data.ai_turns_30d.limit_hits)} hit a limit, ${formatCount(data.ai_turns_30d.errors)} ${num(data.ai_turns_30d.errors) === 1 ? 'error' : 'errors'}` : undefined} />
          <Figure label="AI cost this month" value={thisMonth ? formatUsd(thisMonth.ai_cost_usd) : '$0.00'} />
        </div>

        <Section title="People" note={data.account_kind === 'firm' ? 'Everyone in this firm, owners first' : undefined}>
          {data.people.length === 0 ? <EmptyState title="No members" /> : (
            <div className={`${panelClass} overflow-x-auto`}>
              <table className="w-full text-sm">
                <thead className="border-b border-ink/10 text-left text-[13px] text-ink-soft">
                  <tr>
                    <th scope="col" className={th}>Person</th>
                    {data.account_kind === 'firm' && <th scope="col" className={th}>Role</th>}
                    <th scope="col" className={th}>Last signed in</th>
                    <th scope="col" className={th}>Signed up</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-ink/[0.07]">
                  {data.people.map((p) => (
                    <tr key={p.user_id}>
                      <td className={td}>
                        <span className="block font-medium text-ink">{personLabel(p.full_name, p.email, p.user_id)}</span>
                        {p.full_name && p.email && <span className="block text-xs text-ink-faint">{p.email}</span>}
                      </td>
                      {data.account_kind === 'firm' && (
                        <td className={`${td} text-ink-soft`}>
                          <span className="inline-flex items-center gap-1.5 capitalize">{p.role ?? 'member'}{p.status === 'disabled' && <Tag tone="bad">Disabled</Tag>}</span>
                        </td>
                      )}
                      <td className={`${td} text-ink-soft`}><When value={p.last_sign_in_at} /></td>
                      <td className={`${td} text-ink-soft`}><When value={p.signed_up_at} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Section>

        <Section title="Recent activity">
          <PagedActivityFeed kind={data.account_kind} id={data.account_id} pageSize={20} showAccount={false} />
        </Section>

        <div className="grid gap-10 lg:grid-cols-2">
          <Section title="AI cost by feature" note="Last 30 days">
            {data.ai_by_feature_30d.length === 0 ? <EmptyState title="No AI use in the last 30 days" /> : (
              <BarList caption="AI cost by feature, last 30 days" rows={data.ai_by_feature_30d.map((f) => ({
                label: featureLabel(f.feature),
                value: num(f.cost_usd),
                display: `${formatUsd(f.cost_usd)}, ${formatCount(f.calls)} uses`,
              }))} />
            )}
          </Section>

          {data.account_kind === 'firm' ? (
            <Section title="What the firm holds" note={data.latest_snapshot ? `Counted on the server on ${data.latest_snapshot.as_of}` : undefined}>
              {!data.latest_snapshot ? <EmptyState title="No count yet">The daily count runs at 17:00 UTC on production.</EmptyState> : (
                <>
                  <dl className="grid grid-cols-2 gap-x-6 gap-y-4 text-sm sm:grid-cols-4">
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
                      <div key={k}><dt className="text-[13px] text-ink-soft">{k}</dt><dd className="mt-0.5 font-semibold tabular-nums text-ink">{v}</dd></div>
                    ))}
                  </dl>
                  {Object.keys(data.latest_snapshot.cases_by_visa ?? {}).length > 0 && (
                    <div className="mt-6">
                      <p className="mb-2 text-[13px] font-medium text-ink-soft">Cases by visa subclass</p>
                      <BarList caption="Cases by visa subclass" rows={Object.entries(data.latest_snapshot.cases_by_visa).sort((a, b) => num(b[1]) - num(a[1])).map(([visa, n]) => ({
                        label: visa, value: num(n), display: formatCount(n),
                      }))} />
                    </div>
                  )}
                </>
              )}
            </Section>
          ) : (
            <Section title="What they hold" note="Reported by their browser when they last opened the app">
              {!data.self_reported?.counts ? <EmptyState title="Nothing reported yet">Local Storage accounts report counts once a day when they open the app.</EmptyState> : (
                <dl className="grid grid-cols-2 gap-x-6 gap-y-4 text-sm sm:grid-cols-4">
                  {Object.entries(data.self_reported.counts).map(([k, v]) => (
                    <div key={k}><dt className="text-[13px] capitalize text-ink-soft">{k.replace(/_/g, ' ')}</dt><dd className="mt-0.5 font-semibold tabular-nums text-ink">{formatCount(v)}</dd></div>
                  ))}
                  <div><dt className="text-[13px] text-ink-soft">Reported</dt><dd className="mt-0.5 text-ink"><When value={data.self_reported.reported_at} /></dd></div>
                </dl>
              )}
            </Section>
          )}
        </div>

        <Section title="Usage by month" note={isSelfReported(latestMode) ? 'Local Storage figures are self-reported by the browser.' : 'Last 12 months, newest first'}>
          {data.monthly.length === 0 ? <NoUsageYet what="usage" /> : (
            <div className={`${panelClass} overflow-x-auto`}>
              <table className="w-full text-sm">
                <thead className="border-b border-ink/10 text-[13px] text-ink-soft">
                  <tr>
                    {['Month', 'Storage', 'Active people', 'Cases opened', 'Cases closed', 'Clients added', 'AI uses', 'AI failures', 'AI cost'].map((h, i) => (
                      <th key={h} scope="col" className={`${th} ${i < 2 ? 'text-left' : 'text-right'}`}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-ink/[0.07] tabular-nums">
                  {data.monthly.map((m) => (
                    <tr key={m.month}>
                      <td className={td}>{new Date(`${m.month.slice(0, 7)}-01T00:00:00Z`).toLocaleDateString('en-AU', { month: 'short', year: 'numeric', timeZone: 'UTC' })}</td>
                      <td className={`${td} text-ink-soft`}>{storageLabel(m.storage_mode)}</td>
                      <td className={`${td} text-right`}>{formatCount(m.active_users)}</td>
                      <td className={`${td} text-right`}>{formatCount(m.cases_opened)}</td>
                      <td className={`${td} text-right`}>{formatCount(m.cases_closed)}</td>
                      <td className={`${td} text-right`}>{formatCount(m.clients_created)}</td>
                      <td className={`${td} text-right`}>{formatCount(m.ai_calls)}</td>
                      <td className={`${td} text-right ${num(m.ai_failures) > 0 ? 'text-red-700' : ''}`}>{formatCount(m.ai_failures)}</td>
                      <td className={`${td} text-right`}>{formatUsd(m.ai_cost_usd)}{num(m.ai_calls_unpriced) > 0 ? '+' : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Section>
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// AI costs
// ---------------------------------------------------------------------------

export const AiCostsScreen: React.FC = () => {
  const [from, setFrom] = useState(() => utcDay(new Date(), -29));
  const [to, setTo] = useState(() => utcDay(new Date()));
  const { data, error, loading, reload } = useAdminData<AdminAiCosts>(useCallback(() => adminApi.aiCosts(from, to), [from, to]));

  const days = useMemo(() => totalsByDay(data?.daily ?? []), [data]);
  const byFeature = useMemo(() => totalsBy(data?.daily ?? [], 'feature'), [data]);
  const byModel = useMemo(() => totalsBy(data?.daily ?? [], 'model'), [data]);

  return (
    <div>
      <PageHeader
        title="AI costs"
        description="What AI features cost, which models answered, and how reliable they were. Days are UTC."
        actions={
          <>
            <label className="flex items-center gap-2 text-sm text-ink-soft">From
              <input type="date" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} className={inputClass} />
            </label>
            <label className="flex items-center gap-2 text-sm text-ink-soft">To
              <input type="date" value={to} min={from} max={utcDay(new Date())} onChange={(e) => e.target.value && setTo(e.target.value)} className={inputClass} />
            </label>
          </>
        }
      />
      {loading ? <Skeleton rows={6} label="Loading AI costs" /> : error ? <ErrorPanel error={error} onRetry={reload} /> : data && (num(data.totals.calls) === 0 ? <NoUsageYet what="AI use" /> : (
        <div className="space-y-12">
          <div className="grid gap-10 lg:grid-cols-[minmax(0,4fr)_minmax(0,8fr)]">
            <div className="space-y-8">
              <FocalFigure
                value={formatUsd(data.totals.cost_usd)}
                label="spent on AI"
                detail={`${formatCount(data.totals.calls)} uses${num(data.totals.unpriced_calls) > 0 ? `, ${formatCount(data.totals.unpriced_calls)} unpriced so this is a lower bound` : ''}`}
              />
              <div className="grid grid-cols-3 gap-6">
                <Figure label="Failed" value={formatPercent(data.totals.failure_rate)} detail={`${formatCount(data.totals.failures)} uses`} tone={num(data.totals.failure_rate) > 0.1 ? 'bad' : 'default'} />
                <Figure label="Fallback model" value={formatPercent(data.totals.fallback_rate)} detail={`${formatCount(data.totals.fallbacks)} uses`} />
                <Figure label="Edie cache hits" value={formatPercent(data.totals.edie_cache_hit_rate)} detail="of input text" />
              </div>
            </div>
            <div>
              <p className="mb-3 text-[13px] font-medium text-ink-soft">Cost per day</p>
              <DayColumns days={days.map((d) => ({ day: d.day, value: d.cost }))} caption="AI cost per day" valueLabel="Cost (USD)" format={formatUsd} />
            </div>
          </div>
          <div className="grid gap-10 lg:grid-cols-2">
            <Section title="By feature">
              <BarList caption="AI cost by feature" rows={byFeature.map((g) => ({ label: featureLabel(g.key), value: g.cost, display: `${formatUsd(g.cost)}, ${formatCount(g.calls)}` }))} />
            </Section>
            <Section title="By model">
              <BarList caption="AI cost by model" rows={byModel.map((g) => ({ label: g.key, value: g.cost, display: `${formatUsd(g.cost)}, ${formatCount(g.calls)}` }))} />
            </Section>
          </div>
          <Section title="Accounts that cost the most">
            <ol className={`${panelClass} divide-y divide-ink/[0.07]`}>
              {data.top_accounts.map((a, i) => (
                <li key={`${a.account_kind}:${a.account_id}`} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                  <span className="flex min-w-0 items-center gap-3">
                    <span className="w-5 text-right tabular-nums text-ink-faint">{i + 1}</span>
                    <Link to={accountPath(a.account_kind, a.account_id)} className={`truncate ${linkClass}`}>
                      {accountLabel(a.account_kind, a.account_id, a.firm_name)}
                    </Link>
                  </span>
                  <span className="whitespace-nowrap tabular-nums text-ink">{formatUsd(a.cost_usd)} <span className="text-ink-faint">for {formatCount(a.calls)} uses</span></span>
                </li>
              ))}
            </ol>
          </Section>
          <Section title="Daily detail" note="One row per day, feature and model">
            <details className={panelClass}>
              <summary className={`cursor-pointer select-none rounded-xl px-4 py-2.5 text-sm font-medium text-ink ${focusRing}`}>Show {formatCount(data.daily.length)} rows</summary>
              <div className="max-h-96 overflow-auto border-t border-ink/10">
                <table className="w-full text-xs">
                  <thead className="sticky top-0 bg-white text-ink-soft">
                    <tr>{['Day', 'Feature', 'Model', 'Uses', 'Failed', 'Input tokens', 'Cached', 'Output', 'Cost'].map((h, i) => (
                      <th key={h} scope="col" className={`px-3 py-2 font-medium ${i < 3 ? 'text-left' : 'text-right'}`}>{h}</th>
                    ))}</tr>
                  </thead>
                  <tbody className="divide-y divide-ink/[0.06] tabular-nums">
                    {[...data.daily].reverse().map((r) => (
                      <tr key={`${r.day}:${r.feature}:${r.model}`}>
                        <td className="px-3 py-1.5">{r.day}</td>
                        <td className="px-3 py-1.5">{featureLabel(r.feature)}</td>
                        <td className="px-3 py-1.5 font-mono">{r.model}</td>
                        <td className="px-3 py-1.5 text-right">{formatCount(r.calls)}</td>
                        <td className="px-3 py-1.5 text-right">{formatCount(r.failures)}</td>
                        <td className="px-3 py-1.5 text-right">{formatCount(r.input_tokens)}</td>
                        <td className="px-3 py-1.5 text-right">{formatCount(r.cached_tokens)}</td>
                        <td className="px-3 py-1.5 text-right">{formatCount(r.output_tokens)}</td>
                        <td className="px-3 py-1.5 text-right">{formatUsd(r.cost_usd)}{num(r.unpriced_calls) > 0 ? '+' : ''}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          </Section>
        </div>
      ))}
    </div>
  );
};

// ---------------------------------------------------------------------------
// Alerts
// ---------------------------------------------------------------------------

const RULE_TEXT: Record<AdminAlert['rule'], string> = {
  ai_cost_spike: 'AI cost today is more than 5 times its daily average',
  local_inactive: "A Local account hasn't opened the app for 14 days or more",
  ai_failure_rate: 'More than 10% of AI uses failed yesterday',
};

function alertDetail(a: AdminAlert): string {
  const d = a.detail ?? {};
  switch (a.rule) {
    case 'ai_cost_spike':
      return `${formatUsd(d.cost_today)} today, against ${formatUsd(d.avg_daily_7d)} a day over the last week.`;
    case 'local_inactive':
      return `Last opened ${formatCount(d.days_since)} days ago (${formatDate(typeof d.last_app_opened === 'string' ? d.last_app_opened : null)}, self-reported).`;
    case 'ai_failure_rate':
      return `${formatCount(d.failures)} of ${formatCount(d.calls)} failed on ${String(d.day ?? '')} (${formatPercent(num(d.failure_rate))}).`;
  }
}

export const AlertsScreen: React.FC = () => {
  const { data, error, loading, reload } = useAdminData<AdminAlert[]>(useCallback(() => adminApi.alerts(), []));

  return (
    <div>
      <PageHeader
        title="Alerts"
        description="Checked each time you open this page. Nothing is emailed or sent anywhere yet."
        actions={<button type="button" onClick={reload} className={buttonSecondary}>Check again</button>}
      />
      {loading ? <Skeleton rows={3} label="Checking alerts" /> : error ? <ErrorPanel error={error} onRetry={reload} /> : data && (data.length === 0 ? (
        <EmptyState title="Nothing needs attention">
          The rules: an account&rsquo;s AI cost today is over 5 times its usual day, a Local account has gone quiet for 14 days, or more than 10% of AI uses failed yesterday.
        </EmptyState>
      ) : (
        <ul className="space-y-3">
          {data.map((a, i) => {
            const serious = a.rule !== 'local_inactive';
            return (
              <li key={`${a.rule}:${a.account_id ?? i}`} className={`${panelClass} border-l-4 p-4 ${serious ? 'border-l-red-600' : 'border-l-amber-500'}`}>
                <p className="text-sm font-semibold text-ink">{RULE_TEXT[a.rule] ?? a.rule}</p>
                <p className="mt-1 text-sm text-ink-soft">
                  {a.account_kind && a.account_id && (
                    <>
                      <Link to={accountPath(a.account_kind, a.account_id)} className={linkClass}>
                        {accountLabel(a.account_kind, a.account_id, a.firm_name)}
                      </Link>
                      {': '}
                    </>
                  )}
                  {alertDetail(a)}
                </p>
              </li>
            );
          })}
        </ul>
      ))}
    </div>
  );
};
