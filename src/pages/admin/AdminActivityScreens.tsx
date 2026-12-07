// Admin console: Overview, People and Activity, plus the pieces they share (the setup path, the
// activity feed). Read-only. Names and emails shown here are account holders, never clients.
import React, { useCallback, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  adminApi,
  type AccountKind,
  type AdminActivityRow,
  type AdminEngagement,
  type AdminFunnel,
  type AdminOverview,
  type AdminPerson,
} from '../../services/adminApi';
import {
  ACTION_LABELS,
  areaLabel,
  describeEvent,
  featureLabel,
  filterPeople,
  formatCount,
  formatPercent,
  formatUsd,
  latest,
  num,
  personLabel,
  setupSteps,
  stepConversion,
  storageLabel,
  utcDay,
  utcMonth,
  type PeopleSegment,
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
  Segmented,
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

export const accountPath = (kind: AccountKind, id: string) => `/admin/accounts/${kind}/${id}`;

/** Where a person's row links: their firm's account, or their solo account. */
function personAccountPath(p: AdminPerson): string {
  return p.firm_id ? accountPath('firm', p.firm_id) : accountPath('user', p.user_id);
}

// ---------------------------------------------------------------------------
// The setup path: the console's signature. Same idea as a case's stage path in the app: a
// journey with stations. On Overview it's the funnel; in People each row carries a small one.
// ---------------------------------------------------------------------------

export const SetupPath: React.FC<{ funnel: AdminFunnel }> = ({ funnel }) => {
  const steps = funnel.steps;
  const first = num(steps[0]?.count);
  return (
    <div>
      <ol className="grid gap-6 sm:grid-cols-4 lg:grid-cols-7 lg:gap-0">
        {steps.map((s, i) => {
          const count = num(s.count);
          const prev = i === 0 ? null : num(steps[i - 1].count);
          const conv = stepConversion(count, prev);
          const share = first > 0 ? count / first : 0;
          return (
            <li key={s.key} className="relative lg:pr-4">
              {/* the track: a line through the station, thicker where more people got this far */}
              <div className="mb-3 flex items-center" aria-hidden="true">
                <span className={`relative z-10 h-3 w-3 flex-shrink-0 rounded-full border-2 ${count > 0 ? 'border-edamame-700 bg-edamame-600' : 'border-ink/25 bg-white'}`} />
                {i < steps.length - 1 && (
                  <span className="ml-1 hidden h-[3px] flex-1 rounded-full bg-ink/10 lg:block">
                    <span className="block h-full rounded-full bg-edamame-600/70" style={{ width: `${Math.round(share * 100)}%` }} />
                  </span>
                )}
              </div>
              <p className="font-serif text-[30px] font-semibold leading-none tracking-tight tabular-nums text-ink">{formatCount(count)}</p>
              <p className="mt-1.5 text-[13px] font-medium leading-snug text-ink">{s.label}</p>
              <p className="mt-0.5 text-xs tabular-nums text-ink-faint">
                {i === 0
                  ? 'everyone in this group'
                  : s.key === 'returned'
                    ? `${formatPercent(share)} of everyone`
                    : conv === null ? '' : `${formatPercent(conv)} of the step before`}
              </p>
            </li>
          );
        })}
      </ol>
      <p className="mt-5 text-xs text-ink-faint">
        Storage: {formatCount(funnel.storage.local)} Local, {formatCount(funnel.storage.cloud)} Cloud
        ({formatCount(funnel.storage.cloud_with_firm)} with a firm). Counts include activity from before usage tracking, worked out from existing records.
      </p>
    </div>
  );
};

/** A person's own setup path, as six small stations. */
export const SetupMarkers: React.FC<{ person: AdminPerson }> = ({ person }) => {
  const steps = setupSteps(person);
  const done = steps.filter((s) => s.done);
  const next = steps.find((s) => !s.done);
  const summary = `${done.length} of ${steps.length} setup steps. ${next ? `Next: ${next.label.toLowerCase()}.` : 'All done.'}`;
  return (
    <span role="img" aria-label={summary} title={steps.map((s) => `${s.done ? 'Done' : 'Not yet'}: ${s.label}`).join('\n')} className="inline-flex items-center">
      {steps.map((s, i) => (
        <React.Fragment key={s.key}>
          {i > 0 && <span className={`h-px w-2 ${s.done && steps[i - 1].done ? 'bg-edamame-600' : 'bg-ink/15'}`} />}
          <span className={`h-2 w-2 rounded-full ${s.done ? 'bg-edamame-600' : 'border border-ink/25 bg-white'}`} />
        </React.Fragment>
      ))}
    </span>
  );
};

// ---------------------------------------------------------------------------
// The activity feed (Activity screen, Overview, Account detail)
// ---------------------------------------------------------------------------

export const ActivityFeed: React.FC<{ rows: AdminActivityRow[]; showAccount?: boolean }> = ({ rows, showAccount = true }) => (
  <ol className={`${panelClass} divide-y divide-ink/[0.07]`}>
    {rows.map((r) => (
      <li key={r.event_id} className="grid grid-cols-[6.5rem_1fr] items-baseline gap-3 px-4 py-2.5 text-sm sm:grid-cols-[7.5rem_1fr_auto]">
        <When value={r.occurred_at} className="text-xs text-ink-faint" />
        <p className="min-w-0 text-ink">
          <span className="font-medium">{personLabel(r.user_name, r.user_email, r.user_id)}</span>{' '}
          <span className={r.type === 'ai_call' && r.ok === false ? 'text-red-700' : 'text-ink-soft'}>{describeEvent(r)}</span>
          {showAccount && r.account_kind === 'firm' && (
            <>
              <span className="text-ink-faint"> in </span>
              <Link to={accountPath(r.account_kind, r.account_id)} className={linkClass}>{r.firm_name || 'an unnamed firm'}</Link>
            </>
          )}
        </p>
        <span className="col-start-2 flex items-center gap-1.5 sm:col-start-auto">
          {r.storage_mode === 'local' && <Tag>Local</Tag>}
          {r.type === 'ai_call' && r.cost_usd !== null && <span className="text-xs tabular-nums text-ink-faint">{formatUsd(r.cost_usd)}</span>}
        </span>
      </li>
    ))}
  </ol>
);

/** Paged feed: newest first, "Show older" fetches the next page. */
export const PagedActivityFeed: React.FC<{ kind?: AccountKind; id?: string; pageSize?: number; showAccount?: boolean }> = ({ kind, id, pageSize = 50, showAccount = true }) => {
  const load = useCallback(() => adminApi.activity({ limit: pageSize, kind, id }), [pageSize, kind, id]);
  const { data, error, loading, reload } = useAdminData<AdminActivityRow[]>(load);
  const [older, setOlder] = useState<AdminActivityRow[]>([]);
  const [olderLoading, setOlderLoading] = useState(false);
  const [olderError, setOlderError] = useState('');
  const [exhausted, setExhausted] = useState(false);

  const rows = useMemo(() => [...(data ?? []), ...older], [data, older]);

  const showOlder = async () => {
    const last = rows[rows.length - 1];
    if (!last) return;
    setOlderLoading(true);
    setOlderError('');
    try {
      const next = await adminApi.activity({ limit: pageSize, before: last.occurred_at, beforeId: last.event_id, kind, id });
      setOlder((prev) => [...prev, ...next]);
      if (next.length < pageSize) setExhausted(true);
    } catch (err) {
      setOlderError(err instanceof Error ? err.message : "Couldn't load older activity.");
    } finally {
      setOlderLoading(false);
    }
  };

  if (loading) return <Skeleton rows={6} label="Loading activity" />;
  if (error) return <ErrorPanel error={error} onRetry={reload} />;
  if (rows.length === 0) return <NoUsageYet />;
  return (
    <div>
      <ActivityFeed rows={rows} showAccount={showAccount} />
      <div className="mt-3 flex items-center gap-3">
        {!exhausted && (data?.length ?? 0) >= pageSize && (
          <button type="button" onClick={showOlder} disabled={olderLoading} className={buttonSecondary}>
            {olderLoading ? 'Loading…' : 'Show older'}
          </button>
        )}
        {olderError && <p role="alert" className="text-sm text-red-700">{olderError}</p>}
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------

export const OverviewScreen: React.FC = () => {
  const month = useMemo(() => utcMonth(new Date()), []);
  const to = useMemo(() => utcDay(new Date()), []);
  const from = useMemo(() => utcDay(new Date(), -29), []);

  const overview = useAdminData<AdminOverview>(useCallback(() => adminApi.overview(month), [month]));
  const engagement = useAdminData<AdminEngagement>(useCallback(() => adminApi.engagement(from, to), [from, to]));
  const funnel = useAdminData<AdminFunnel>(useCallback(() => adminApi.funnel(), []));
  const recent = useAdminData<AdminActivityRow[]>(useCallback(() => adminApi.activity({ limit: 8 }), []));

  const o = overview.data;
  const e = engagement.data;
  const spendDelta = o ? num(o.ai_cost_usd) - num(o.ai_cost_usd_last_month) : 0;
  const monthName = new Date(`${month}-01T00:00:00Z`).toLocaleDateString('en-AU', { month: 'long', timeZone: 'UTC' });

  return (
    <div>
      <PageHeader title="Overview" description={`${monthName} so far, and the last 30 days. Days and months are UTC.`} />

      <div className="space-y-12">
        {overview.loading || engagement.loading ? (
          <Skeleton rows={4} label="Loading overview" />
        ) : overview.error ? (
          <ErrorPanel error={overview.error} onRetry={overview.reload} />
        ) : o && (
          <div className="grid gap-10 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
            <div className="space-y-8">
              <FocalFigure
                value={formatCount(e?.active_people ?? o.mau)}
                label="people active in the last 30 days"
                detail={`${formatCount(o.mau)} this month: ${formatCount(o.mau_local)} on Local, ${formatCount(o.mau_cloud)} on Cloud`}
              />
              <div className="grid grid-cols-2 gap-x-6 gap-y-6 sm:grid-cols-3">
                <Figure label="Signed up this month" value={formatCount(o.signups)} detail={`${formatCount(o.firms_total)} firms in total`} />
                <Figure label="Cases opened" value={formatCount(o.cases_opened)} detail="this month" />
                <Figure
                  label="AI spend"
                  value={formatUsd(o.ai_cost_usd)}
                  detail={`${spendDelta >= 0 ? 'up' : 'down'} ${formatUsd(Math.abs(spendDelta))} on last month${num(o.ai_calls_unpriced) > 0 ? ', some calls unpriced' : ''}`}
                />
              </div>
            </div>
            <div>
              <p className="mb-3 text-[13px] font-medium text-ink-soft">People active each day</p>
              {e && e.daily.some((d) => num(d.active_people) > 0) ? (
                <DayColumns
                  days={e.daily.map((d) => ({ day: d.day, value: num(d.active_people) }))}
                  caption="People active each day, last 30 days"
                  valueLabel="People active"
                  format={(n) => formatCount(n)}
                />
              ) : (
                <NoUsageYet />
              )}
            </div>
          </div>
        )}

        <Section title="How far people get" note="Everyone who has signed up. Each station counts people who got at least that far.">
          {funnel.loading ? <Skeleton rows={3} label="Loading setup funnel" /> : funnel.error ? <ErrorPanel error={funnel.error} onRetry={funnel.reload} /> : funnel.data && (
            num(funnel.data.steps[0]?.count) === 0 ? <EmptyState title="Nobody has signed up yet" /> : <SetupPath funnel={funnel.data} />
          )}
          <p className="mt-3 text-sm"><Link to="/admin/people" className={linkClass}>See each person</Link></p>
        </Section>

        <Section title="Latest activity" actions={<Link to="/admin/activity" className={`text-sm ${linkClass}`}>All activity</Link>}>
          {recent.loading ? <Skeleton rows={5} label="Loading activity" /> : recent.error ? <ErrorPanel error={recent.error} onRetry={recent.reload} /> : (
            recent.data && recent.data.length > 0 ? <ActivityFeed rows={recent.data} /> : <NoUsageYet />
          )}
        </Section>
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// People
// ---------------------------------------------------------------------------

const SEGMENTS: readonly { value: PeopleSegment; label: string }[] = [
  { value: 'all', label: 'Everyone' },
  { value: 'active', label: 'Active, 30 days' },
  { value: 'stuck', label: 'No case yet' },
  { value: 'unconfirmed', label: 'Email not confirmed' },
];

export const PeopleScreen: React.FC = () => {
  const { data, error, loading, reload } = useAdminData<AdminPerson[]>(useCallback(() => adminApi.people(), []));
  const [query, setQuery] = useState('');
  const [segment, setSegment] = useState<PeopleSegment>('all');
  const rows = useMemo(() => filterPeople(data ?? [], query, segment), [data, query, segment]);

  return (
    <div>
      <PageHeader
        title="People"
        description="Everyone with an Edamame account, how far they've got, and when they were last around."
        actions={
          <input
            type="search"
            aria-label="Search people by name, email or firm"
            placeholder="Search name, email or firm"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className={`${inputClass} w-64`}
          />
        }
      />
      <div className="mb-4">
        <Segmented label="Show" value={segment} options={SEGMENTS} onChange={setSegment} />
      </div>

      {loading ? <Skeleton rows={8} label="Loading people" /> : error ? <ErrorPanel error={error} onRetry={reload} /> : data && (
        data.length === 0 ? <EmptyState title="Nobody has signed up yet" /> : (
          <div className={`${panelClass} overflow-x-auto`}>
            <table className="w-full text-sm">
              <caption className="sr-only">People, most recently active first</caption>
              <thead className="border-b border-ink/10 text-left text-[13px] text-ink-soft">
                <tr>
                  <th scope="col" className="px-4 py-2.5 font-medium">Person</th>
                  <th scope="col" className="px-4 py-2.5 font-medium">Account</th>
                  <th scope="col" className="px-4 py-2.5 font-medium">Setup</th>
                  <th scope="col" className="px-4 py-2.5 text-right font-medium">Active days</th>
                  <th scope="col" className="px-4 py-2.5 text-right font-medium">AI uses</th>
                  <th scope="col" className="px-4 py-2.5 font-medium">Last seen</th>
                  <th scope="col" className="px-4 py-2.5 font-medium">Signed up</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink/[0.07]">
                {rows.map((p) => (
                  <tr key={p.user_id} className="align-top hover:bg-paper/60">
                    <td className="px-4 py-3">
                      <Link to={personAccountPath(p)} className={`block ${focusRing} rounded`}>
                        <span className="block font-medium text-ink hover:underline">{personLabel(p.full_name, p.email, p.user_id)}</span>
                        {p.full_name && p.email && <span className="block text-xs text-ink-faint">{p.email}</span>}
                      </Link>
                      <span className="mt-1 flex flex-wrap gap-1">
                        {!p.email_confirmed && <Tag tone="warn">Email not confirmed</Tag>}
                        {p.invited && <Tag>Invited</Tag>}
                        {p.tracking_opted_out && <Tag title="Turned off usage counts in Settings, so their app activity isn't recorded">Counts off</Tag>}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <span className="block text-ink">{p.firm_name ?? (p.onboarded ? 'Solo' : 'No account set up')}</span>
                      <span className="block text-xs text-ink-faint">
                        {storageLabel(p.storage_mode)}
                        {p.firm_role ? `, ${p.firm_role}` : ''}
                        {num(p.firm_count) > 1 ? `, in ${p.firm_count} firms` : ''}
                      </span>
                    </td>
                    <td className="px-4 py-3"><SetupMarkers person={p} /></td>
                    <td className="px-4 py-3 text-right tabular-nums text-ink">{formatCount(p.days_active_30d)}<span className="text-ink-faint"> / 30</span></td>
                    <td className="px-4 py-3 text-right tabular-nums text-ink">{formatCount(p.ai_calls_30d)}</td>
                    <td className="px-4 py-3 text-ink-soft"><When value={latest(p.last_sign_in_at, p.last_event_at)} /></td>
                    <td className="px-4 py-3 text-ink-soft"><When value={p.signed_up_at} /></td>
                  </tr>
                ))}
                {rows.length === 0 && (
                  <tr><td colSpan={7} className="px-4 py-8 text-center text-ink-soft">Nobody matches. Try another search or show everyone.</td></tr>
                )}
              </tbody>
            </table>
            <p className="border-t border-ink/10 px-4 py-2.5 text-xs text-ink-faint">
              {rows.length} of {data.length} people. Active days and AI uses cover the last 30 days. Setup markers, left to right: confirmed email, chose storage, added a client, opened a case, used AI, came back another day.
            </p>
          </div>
        )
      )}
    </div>
  );
};

// ---------------------------------------------------------------------------
// Activity
// ---------------------------------------------------------------------------

type RangeKey = '7' | '30' | '90';
const RANGES: readonly { value: RangeKey; label: string }[] = [
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
];

export const ActivityScreen: React.FC = () => {
  const [range, setRange] = useState<RangeKey>('30');
  const to = useMemo(() => utcDay(new Date()), []);
  const from = useMemo(() => utcDay(new Date(), -(Number(range) - 1)), [range]);
  const { data, error, loading, reload } = useAdminData<AdminEngagement>(useCallback(() => adminApi.engagement(from, to), [from, to]));

  return (
    <div>
      <PageHeader
        title="Activity"
        description="What people do in the app: which areas they open, which AI features they use, and every recorded event."
        actions={<Segmented label="Period" value={range} options={RANGES} onChange={setRange} />}
      />
      <div className="space-y-12">
        {loading ? <Skeleton rows={5} label="Loading activity summary" /> : error ? <ErrorPanel error={error} onRetry={reload} /> : data && (
          num(data.active_people) === 0 ? <NoUsageYet /> : (
            <>
              <div className="grid gap-10 lg:grid-cols-[minmax(0,4fr)_minmax(0,8fr)]">
                <FocalFigure
                  value={formatCount(data.active_people)}
                  label={`people active in the last ${range} days`}
                  detail={`${formatCount(data.daily.reduce((s, d) => s + num(d.events), 0))} events recorded`}
                />
                <DayColumns
                  days={data.daily.map((d) => ({ day: d.day, value: num(d.active_people) }))}
                  caption={`People active each day, last ${range} days`}
                  valueLabel="People active"
                  format={(n) => formatCount(n)}
                />
              </div>
              <div className="grid gap-10 lg:grid-cols-2">
                <Section title="Areas opened" note="Page views, and how many different people">
                  {data.pages.length === 0 ? <EmptyState title="No page views yet">Page views are recorded from this release on.</EmptyState> : (
                    <BarList caption="Areas opened" rows={data.pages.map((p) => ({ label: areaLabel(p.page), value: num(p.views), display: `${formatCount(p.views)} by ${formatCount(p.people)}` }))} />
                  )}
                </Section>
                <Section title="AI features used" note="Calls, and how many different people">
                  {data.features.length === 0 ? <EmptyState title="No AI use in this period" /> : (
                    <BarList caption="AI features used" rows={data.features.map((f) => ({ label: featureLabel(f.feature), value: num(f.calls), display: `${formatCount(f.calls)} by ${formatCount(f.people)}` }))} />
                  )}
                </Section>
              </div>
              {data.actions.length > 0 && (
                <Section title="Work done">
                  <div className="grid grid-cols-2 gap-6 sm:grid-cols-4">
                    {data.actions.map((a) => (
                      <Figure key={a.type} label={ACTION_LABELS[a.type] ?? a.type} value={formatCount(a.count)} detail={`by ${formatCount(a.people)} ${num(a.people) === 1 ? 'person' : 'people'}`} />
                    ))}
                  </div>
                </Section>
              )}
            </>
          )
        )}

        <Section title="Every event" note="Newest first. Times are shown in your time zone.">
          <PagedActivityFeed />
        </Section>
      </div>
    </div>
  );
};
