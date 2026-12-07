// Shared building blocks for the admin console screens.
//
// Design notes (kept short, see docs/plans/admin-console.md for the why):
// - Calm practice register, not a SaaS dashboard: paper surface, ink text, edamame green only
//   for interactive things and data marks, red only for failures and alerts.
// - Depth: borders only, at low ink opacity. Panels are white on paper; nothing has a shadow.
// - Type: Fraunces (font-serif) for page titles and the one focal figure per screen; Archivo for
//   everything else; tabular figures for numbers; IBM Plex Mono only for ids.
// - Labels are sentence case. Spacing is on a 4px grid: 40px between sections, 12-16px inside.
import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { AdminApiError } from '../../services/adminApi';
import { formatDateTime, formatRelative } from '../../lib/adminFormat';

// ---------------------------------------------------------------------------
// Session + data loading
// ---------------------------------------------------------------------------

export const AdminSessionContext = createContext<{ onSessionExpired: () => void }>({ onSessionExpired: () => {} });

export function useAdminData<T>(load: () => Promise<T>) {
  const { onSessionExpired } = useContext(AdminSessionContext);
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

// ---------------------------------------------------------------------------
// Styles shared as class strings (Tailwind via CDN, so no @apply)
// ---------------------------------------------------------------------------

export const focusRing = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-edamame-700';
export const inputClass = `h-9 rounded-lg border border-ink/15 bg-white px-3 text-sm text-ink placeholder:text-ink-faint focus:border-edamame-600 focus:outline-none focus:ring-2 focus:ring-edamame-500/25`;
export const buttonSecondary = `inline-flex h-9 items-center gap-1.5 rounded-lg border border-ink/15 bg-white px-3 text-sm font-medium text-ink hover:bg-paper-2 active:scale-[0.98] ${focusRing}`;
export const linkClass = `text-left font-medium text-edamame-800 underline-offset-2 hover:underline ${focusRing}`;
export const panelClass = 'rounded-xl border border-ink/10 bg-white';

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

export const PageHeader: React.FC<{ title: string; description?: React.ReactNode; actions?: React.ReactNode; back?: React.ReactNode }> = ({ title, description, actions, back }) => (
  <header className="mb-10">
    {back && <div className="mb-3 text-sm">{back}</div>}
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        <h1 className="font-serif text-[28px] font-semibold leading-tight tracking-tight text-ink [text-wrap:balance]">{title}</h1>
        {description && <p className="mt-1.5 max-w-[68ch] text-sm text-ink-soft">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  </header>
);

/** A titled block of a screen. No box: separated by space, with an optional hairline. */
export const Section: React.FC<{ title: string; note?: React.ReactNode; actions?: React.ReactNode; children: React.ReactNode; className?: string }> = ({ title, note, actions, children, className = '' }) => (
  <section className={className} aria-label={title}>
    <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
      <div>
        <h2 className="text-[15px] font-semibold text-ink">{title}</h2>
        {note && <p className="mt-0.5 text-xs text-ink-faint">{note}</p>}
      </div>
      {actions}
    </div>
    {children}
  </section>
);

/** The one number a screen leads with. */
export const FocalFigure: React.FC<{ value: string; label: string; detail?: React.ReactNode }> = ({ value, label, detail }) => (
  <div>
    <p className="font-serif text-[52px] font-semibold leading-none tracking-tight text-ink tabular-nums">{value}</p>
    <p className="mt-2 text-[15px] font-medium text-ink">{label}</p>
    {detail && <p className="mt-0.5 text-sm text-ink-soft">{detail}</p>}
  </div>
);

/** A supporting figure: smaller, label above. */
export const Figure: React.FC<{ label: string; value: string; detail?: React.ReactNode; tone?: 'default' | 'bad' }> = ({ label, value, detail, tone = 'default' }) => (
  <div className="min-w-0">
    <p className="text-[13px] font-medium text-ink-soft">{label}</p>
    <p className={`mt-1 text-[22px] font-semibold leading-tight tabular-nums ${tone === 'bad' ? 'text-red-700' : 'text-ink'}`}>{value}</p>
    {detail && <p className="mt-0.5 text-xs text-ink-faint">{detail}</p>}
  </div>
);

// ---------------------------------------------------------------------------
// States
// ---------------------------------------------------------------------------

export const ErrorPanel: React.FC<{ error: AdminApiError; onRetry: () => void }> = ({ error, onRetry }) => (
  <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm" role="alert">
    <p className="font-semibold text-ink">{error.code === 'not_migrated' ? 'This report needs a database update' : "Couldn't load this report"}</p>
    <p className="mt-1 text-ink-soft">{error.message}</p>
    {(error.status || error.code || error.detail) && (
      <p className="mt-1 font-mono text-xs text-ink-faint">
        {[error.status ? `HTTP ${error.status}` : '', error.code ?? '', error.detail ?? ''].filter(Boolean).join(' / ')}
      </p>
    )}
    <button type="button" onClick={onRetry} className={`mt-3 rounded-lg border border-amber-400 px-3 py-1 text-xs font-semibold text-ink hover:bg-amber-100 ${focusRing}`}>
      Try again
    </button>
  </div>
);

/** Placeholder rows shaped like the content, so the page doesn't jump when data arrives. */
export const Skeleton: React.FC<{ rows?: number; label?: string }> = ({ rows = 4, label = 'Loading' }) => (
  <div role="status" aria-label={label} className="space-y-3">
    {Array.from({ length: rows }, (_, i) => (
      <div key={i} className="h-4 animate-pulse rounded bg-ink/[0.06] motion-reduce:animate-none" style={{ width: `${88 - i * 11}%` }} />
    ))}
  </div>
);

/** An empty state that says why it's empty and what would fill it. */
export const EmptyState: React.FC<{ title: string; children?: React.ReactNode }> = ({ title, children }) => (
  <div className="rounded-xl border border-dashed border-ink/20 px-6 py-8">
    <p className="text-sm font-semibold text-ink">{title}</p>
    {children && <div className="mt-1 max-w-[64ch] text-sm text-ink-soft">{children}</div>}
  </div>
);

/** Why the usage ledger might be empty. Used by every screen that reads it. */
export const NoUsageYet: React.FC<{ what?: string }> = ({ what = 'activity' }) => (
  <EmptyState title={`No ${what} recorded yet`}>
    <p>
      Usage is recorded by builds with usage tracking switched on (<code className="font-mono text-xs">VITE_USAGE_TRACKING_ENABLED</code>),
      for people who haven&rsquo;t turned it off in Settings. Daily firm snapshots only run on production.
    </p>
  </EmptyState>
);

// ---------------------------------------------------------------------------
// Small pieces
// ---------------------------------------------------------------------------

/** Relative time with the full date and time on hover and for screen readers. */
export const When: React.FC<{ value: string | null | undefined; className?: string }> = ({ value, className = '' }) => {
  const full = formatDateTime(value);
  return (
    <time dateTime={value ?? undefined} title={full || undefined} className={`tabular-nums ${className}`}>
      {formatRelative(value)}
    </time>
  );
};

/** A quiet inline tag. tone 'warn' for things to read with care (self-reported numbers). */
export const Tag: React.FC<{ children: React.ReactNode; tone?: 'neutral' | 'warn' | 'good' | 'bad'; title?: string }> = ({ children, tone = 'neutral', title }) => {
  const tones = {
    neutral: 'bg-ink/[0.06] text-ink-soft',
    warn: 'bg-amber-100 text-amber-900',
    good: 'bg-edamame-50 text-edamame-800',
    bad: 'bg-red-50 text-red-800',
  } as const;
  return (
    <span title={title} className={`inline-flex items-center whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] font-medium ${tones[tone]}`}>
      {children}
    </span>
  );
};

export const SelfReported: React.FC = () => (
  <Tag tone="warn" title="Local Storage numbers come from the browser and can be missing or duplicated">Self-reported</Tag>
);

/** Segmented control (a radio group) for filters like 7 / 30 / 90 days. */
export function Segmented<T extends string>({ label, value, options, onChange }: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex max-w-full overflow-x-auto rounded-lg border border-ink/15 bg-white p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={`h-8 flex-shrink-0 whitespace-nowrap rounded-md px-3 text-sm ${focusRing} ${value === o.value ? 'bg-ink text-paper' : 'text-ink-soft hover:text-ink'}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Charts (CSS only, with a table for screen readers)
// ---------------------------------------------------------------------------

/** Labelled horizontal bars, no background track. */
export const BarList: React.FC<{ rows: { label: string; value: number; display: string }[]; caption: string }> = ({ rows, caption }) => {
  const max = Math.max(0, ...rows.map((r) => r.value));
  return (
    <table className="w-full text-sm">
      <caption className="sr-only">{caption}</caption>
      <tbody>
        {rows.map((r) => (
          <tr key={r.label}>
            <th scope="row" className="w-40 max-w-40 truncate py-1.5 pr-3 text-left font-normal text-ink-soft" title={r.label}>{r.label}</th>
            <td className="py-1.5" aria-hidden="true">
              <span className="block h-2 rounded-sm bg-edamame-600" style={{ width: max > 0 ? `${Math.max(1.5, (r.value / max) * 100)}%` : '0%' }} />
            </td>
            <td className="w-32 whitespace-nowrap py-1.5 pl-3 text-right tabular-nums text-ink">{r.display}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
};

/**
 * One column per day, with the top value and first/last dates on the axis, and the same numbers
 * as a table for screen readers (the columns themselves are hidden from them).
 */
export const DayColumns: React.FC<{
  days: { day: string; value: number }[];
  caption: string;
  format: (n: number) => string;
  valueLabel: string;
}> = ({ days, caption, format, valueLabel }) => {
  const max = Math.max(0, ...days.map((d) => d.value));
  const fmtDay = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  return (
    <div>
      <div className="grid grid-cols-[auto_1fr] gap-x-2" aria-hidden="true">
        <div className="flex h-36 flex-col justify-between py-0.5 text-right text-[11px] tabular-nums text-ink-faint">
          <span>{format(max)}</span>
          <span>{format(0)}</span>
        </div>
        <div className="flex h-36 items-end gap-[2px] border-b border-l border-ink/15 pl-[2px]">
          {days.map((d) => (
            <div
              key={d.day}
              title={`${fmtDay(d.day)}: ${format(d.value)}`}
              className={`flex-1 rounded-t-[2px] ${d.value > 0 ? 'bg-edamame-600 hover:bg-edamame-800' : 'bg-transparent'}`}
              style={{ height: max > 0 && d.value > 0 ? `${Math.max(3, (d.value / max) * 100)}%` : '0%' }}
            />
          ))}
        </div>
        <div />
        {days.length > 0 && (
          <div className="mt-1 flex justify-between text-[11px] text-ink-faint">
            <span>{fmtDay(days[0].day)}</span>
            {days.length > 2 && <span>{fmtDay(days[Math.floor(days.length / 2)].day)}</span>}
            <span>{fmtDay(days[days.length - 1].day)}</span>
          </div>
        )}
      </div>
      <table className="sr-only">
        <caption>{caption}</caption>
        <thead><tr><th scope="col">Day (UTC)</th><th scope="col">{valueLabel}</th></tr></thead>
        <tbody>{days.map((d) => <tr key={d.day}><td>{d.day}</td><td>{format(d.value)}</td></tr>)}</tbody>
      </table>
    </div>
  );
};
