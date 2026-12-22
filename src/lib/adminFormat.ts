// Pure formatting / sorting helpers for the admin console (pages/admin/AdminConsole.tsx).
import type { AdminAccountRow, AdminActivityRow, AdminAiCostDay, AdminPerson, AccountKind } from '../services/adminApi';

/** PostgREST can send numerics as numbers or strings; treat anything unparseable as 0. */
export function num(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

export function formatUsd(value: unknown): string {
  const n = num(value);
  if (n !== 0 && Math.abs(n) < 0.01) return `$${n.toFixed(4)}`;
  return `$${n.toFixed(2)}`;
}

export function formatCount(value: unknown): string {
  return num(value).toLocaleString('en-AU');
}

export function formatPercent(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  return `${(Number(value) * 100).toFixed(1)}%`;
}

export function formatBytes(value: unknown): string {
  let n = num(value);
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${i === 0 ? n : n.toFixed(1)} ${units[i]}`;
}

export function formatDate(value: string | null | undefined): string {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toISOString().slice(0, 10);
}

export function shortId(id: string): string {
  return id.slice(0, 8);
}

/**
 * The account's display name: the firm name, or for a solo account the person's name or email
 * (falling back to "Solo account 1a2b3c4d" when neither is known).
 */
export function accountLabel(
  kind: AccountKind | null,
  id: string | null,
  firmName: string | null,
  _storageMode?: string | null,
  holder?: { name?: string | null; email?: string | null },
): string {
  if (kind === 'firm') return firmName?.trim() || `Unnamed firm ${id ? shortId(id) : ''}`.trim();
  if (kind === 'user') return holder?.name?.trim() || holder?.email?.trim() || `Solo account ${id ? shortId(id) : ''}`.trim();
  return 'All accounts';
}

/** "Cloud", "Local", or "Not chosen yet". */
export function storageLabel(mode: string | null | undefined): string {
  if (mode === 'cloud') return 'Cloud';
  if (mode === 'local') return 'Local';
  return 'Not chosen yet';
}

/** A person's display name: full name, else email, else a short id. */
export function personLabel(name: string | null | undefined, email: string | null | undefined, id?: string): string {
  return name?.trim() || email?.trim() || (id ? `User ${shortId(id)}` : 'Unknown person');
}

export function isSelfReported(storageMode: string | null | undefined): boolean {
  return !!storageMode && storageMode.includes('local');
}

export type AccountSortKey = 'name' | 'storage_mode' | 'members' | 'cases_opened' | 'ai_calls' | 'ai_cost_usd' | 'last_active';

export function sortAccounts(rows: readonly AdminAccountRow[], key: AccountSortKey, dir: 'asc' | 'desc'): AdminAccountRow[] {
  const sign = dir === 'asc' ? 1 : -1;
  const value = (r: AdminAccountRow): string | number => {
    switch (key) {
      case 'name': return accountLabel(r.account_kind, r.account_id, r.firm_name, r.storage_mode, { name: r.holder_name, email: r.holder_email }).toLowerCase();
      case 'storage_mode': return r.storage_mode ?? '';
      case 'members': return num(r.members);
      case 'cases_opened': return num(r.cases_opened);
      case 'ai_calls': return num(r.ai_calls);
      case 'ai_cost_usd': return num(r.ai_cost_usd);
      case 'last_active': return r.last_active ? Date.parse(r.last_active) : 0;
    }
  };
  return [...rows].sort((a, b) => {
    const va = value(a);
    const vb = value(b);
    if (va < vb) return -1 * sign;
    if (va > vb) return 1 * sign;
    return a.account_id.localeCompare(b.account_id);
  });
}

/** Case-insensitive match on the displayed name, the holder's name or email, or the id prefix. */
export function filterAccounts(rows: readonly AdminAccountRow[], query: string): AdminAccountRow[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...rows];
  return rows.filter((r) =>
    accountLabel(r.account_kind, r.account_id, r.firm_name, r.storage_mode, { name: r.holder_name, email: r.holder_email }).toLowerCase().includes(q) ||
    (r.holder_email ?? '').toLowerCase().includes(q) ||
    (r.holder_name ?? '').toLowerCase().includes(q) ||
    r.account_id.toLowerCase().startsWith(q),
  );
}

export interface DayTotal { day: string; cost: number; calls: number; failures: number }

/** Sums the per-day x feature x model rows into one row per day, oldest first. */
export function totalsByDay(rows: readonly AdminAiCostDay[]): DayTotal[] {
  const map = new Map<string, DayTotal>();
  for (const r of rows) {
    const t = map.get(r.day) ?? { day: r.day, cost: 0, calls: 0, failures: 0 };
    t.cost += num(r.cost_usd);
    t.calls += num(r.calls);
    t.failures += num(r.failures);
    map.set(r.day, t);
  }
  return [...map.values()].sort((a, b) => a.day.localeCompare(b.day));
}

export interface GroupTotal { key: string; cost: number; calls: number; failures: number; unpriced: number }

/** Sums rows by feature or model, most expensive first. */
export function totalsBy(rows: readonly AdminAiCostDay[], field: 'feature' | 'model'): GroupTotal[] {
  const map = new Map<string, GroupTotal>();
  for (const r of rows) {
    const key = r[field];
    const t = map.get(key) ?? { key, cost: 0, calls: 0, failures: 0, unpriced: 0 };
    t.cost += num(r.cost_usd);
    t.calls += num(r.calls);
    t.failures += num(r.failures);
    t.unpriced += num(r.unpriced_calls);
    map.set(key, t);
  }
  return [...map.values()].sort((a, b) => b.cost - a.cost || b.calls - a.calls);
}

/** `YYYY-MM` for the UTC month containing `d`, shifted by `offset` months. */
export function utcMonth(d: Date, offset = 0): string {
  const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + offset, 1));
  return x.toISOString().slice(0, 7);
}

export function utcDay(d: Date, offsetDays = 0): string {
  const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + offsetDays));
  return x.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Activity: people, setup progress and event wording
// ---------------------------------------------------------------------------

/** "just now", "5 min ago", "3 h ago", "2 days ago", else the date. `now` is injectable for tests. */
export function formatRelative(value: string | null | undefined, now: number = Date.now()): string {
  if (!value) return 'Never';
  const t = Date.parse(value);
  if (!Number.isFinite(t)) return 'Never';
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  if (d < 14) return `${d} day${d === 1 ? '' : 's'} ago`;
  return formatDate(value);
}

/** Full local date and time, for a tooltip next to a relative time. */
export function formatDateTime(value: string | null | undefined): string {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-AU', { dateStyle: 'medium', timeStyle: 'short' });
}

/** The later of two timestamps (either may be missing). */
export function latest(a: string | null | undefined, b: string | null | undefined): string | null {
  const ta = a ? Date.parse(a) : NaN;
  const tb = b ? Date.parse(b) : NaN;
  if (!Number.isFinite(ta)) return Number.isFinite(tb) ? (b as string) : null;
  if (!Number.isFinite(tb)) return a as string;
  return ta >= tb ? (a as string) : (b as string);
}

export const PAGE_LABELS: Record<string, string> = {
  dashboard: 'Dashboard',
  team: 'Team dashboard',
  team_members: 'Team members',
  clients: 'Clients',
  visa_advisor: 'Visa Advisor',
  rule_updates: 'Rule Updates',
  cases: 'Case Manager',
  case_details: 'a case',
  templates: 'Templates',
  configuration: 'Configuration',
  settings: 'Settings',
};

/** For a sentence: "opened Templates", "opened a case". */
export function pageLabel(page: string | null | undefined): string {
  return (page && PAGE_LABELS[page]) || 'a page';
}

/** As a name on its own, for lists: "Templates", "Case details". */
export function areaLabel(page: string | null | undefined): string {
  if (page === 'case_details') return 'Case details';
  return (page && PAGE_LABELS[page]) || 'Other';
}

export const FEATURE_LABELS: Record<string, string> = {
  edie: 'Edie',
  edie_scope: 'Edie topic check',
  eligibility: 'Eligibility check',
  task_plan: 'Task plan',
  task_additions: 'Task suggestions',
  passport_scan: 'Passport scan',
};

export function featureLabel(feature: string | null | undefined): string {
  return (feature && FEATURE_LABELS[feature]) || feature || 'an AI feature';
}

/** One plain sentence fragment for a feed row: "opened Templates", "used Edie", "AI call failed (Edie)". */
export function describeEvent(row: Pick<AdminActivityRow, 'type' | 'feature' | 'page' | 'ok'>): string {
  switch (row.type) {
    case 'page_viewed': return `opened ${pageLabel(row.page)}`;
    case 'ai_call': return row.ok === false ? `${featureLabel(row.feature)} failed` : `used ${featureLabel(row.feature)}`;
    case 'app_opened': return 'opened the app';
    case 'case_opened': return 'opened a case';
    case 'case_closed': return 'closed a case';
    case 'client_created': return 'added a client';
    case 'storage_mode_set': return 'changed storage mode';
    default: return row.type.replace(/_/g, ' ');
  }
}

export const ACTION_LABELS: Record<string, string> = {
  case_opened: 'Cases opened',
  case_closed: 'Cases closed',
  client_created: 'Clients added',
  storage_mode_set: 'Storage mode changes',
};

export interface SetupStep { key: 'confirmed' | 'storage' | 'client' | 'case' | 'ai' | 'returned'; label: string; done: boolean }

/** A person's setup path, in order, for the People table's markers. */
export function setupSteps(p: AdminPerson, now: number = Date.now()): SetupStep[] {
  const lastSeen = latest(p.last_sign_in_at, p.last_event_at);
  const cameBack =
    num(p.days_active_30d) >= 2 ||
    (!!lastSeen && Date.parse(lastSeen) - Date.parse(p.signed_up_at) > 24 * 3600 * 1000 && Date.parse(lastSeen) <= now);
  return [
    { key: 'confirmed', label: 'Confirmed email', done: p.email_confirmed },
    { key: 'storage', label: 'Chose storage', done: p.onboarded },
    { key: 'client', label: 'Added a client', done: p.has_client },
    { key: 'case', label: 'Opened a case', done: p.has_case },
    { key: 'ai', label: 'Used AI', done: p.has_ai },
    { key: 'returned', label: 'Came back', done: cameBack },
  ];
}

/** The first setup step not yet done, or null when they've done everything. */
export function nextSetupStep(p: AdminPerson, now: number = Date.now()): SetupStep | null {
  return setupSteps(p, now).find((s) => !s.done) ?? null;
}

export type PeopleSegment = 'all' | 'active' | 'stuck' | 'unconfirmed';

/**
 * active: did something in the last 30 days (an event, or signed in).
 * stuck: confirmed but hasn't opened a case. unconfirmed: hasn't confirmed their email.
 */
export function inSegment(p: AdminPerson, segment: PeopleSegment, now: number = Date.now()): boolean {
  switch (segment) {
    case 'all': return true;
    case 'active': {
      const seen = latest(p.last_sign_in_at, p.last_event_at);
      return num(p.events_30d) > 0 || (!!seen && now - Date.parse(seen) <= 30 * 86_400_000);
    }
    case 'stuck': return p.email_confirmed && !p.has_case;
    case 'unconfirmed': return !p.email_confirmed;
  }
}

export function filterPeople(rows: readonly AdminPerson[], query: string, segment: PeopleSegment, now: number = Date.now()): AdminPerson[] {
  const q = query.trim().toLowerCase();
  return rows.filter((p) =>
    inSegment(p, segment, now) &&
    (!q ||
      (p.full_name ?? '').toLowerCase().includes(q) ||
      (p.email ?? '').toLowerCase().includes(q) ||
      (p.firm_name ?? '').toLowerCase().includes(q)),
  );
}

/** Share of the previous step that made it to this one, for the funnel's drop-off labels. */
export function stepConversion(count: number, previous: number | null): number | null {
  if (previous === null || previous <= 0) return null;
  return Math.min(1, count / previous);
}
