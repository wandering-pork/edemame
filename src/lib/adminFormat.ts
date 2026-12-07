// Pure formatting / sorting helpers for the admin console (pages/admin/AdminConsole.tsx).
import type { AdminAccountRow, AdminAiCostDay, AccountKind } from '../services/adminApi';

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

/** "Firm name", or "Solo (local) · 1a2b3c4d" for a no-firm account. Never a person's name or email. */
export function accountLabel(kind: AccountKind | null, id: string | null, firmName: string | null, storageMode?: string | null): string {
  if (kind === 'firm') return firmName?.trim() || `Unnamed firm · ${id ? shortId(id) : '?'}`;
  if (kind === 'user') {
    const label = !storageMode || storageMode.includes('local') ? 'Solo (local)' : 'Solo (no firm yet)';
    return `${label} · ${id ? shortId(id) : '?'}`;
  }
  return 'All accounts';
}

export function isSelfReported(storageMode: string | null | undefined): boolean {
  return !!storageMode && storageMode.includes('local');
}

export type AccountSortKey = 'name' | 'storage_mode' | 'members' | 'cases_opened' | 'ai_calls' | 'ai_cost_usd' | 'last_active';

export function sortAccounts(rows: readonly AdminAccountRow[], key: AccountSortKey, dir: 'asc' | 'desc'): AdminAccountRow[] {
  const sign = dir === 'asc' ? 1 : -1;
  const value = (r: AdminAccountRow): string | number => {
    switch (key) {
      case 'name': return accountLabel(r.account_kind, r.account_id, r.firm_name, r.storage_mode).toLowerCase();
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

/** Case-insensitive match on the displayed name or the id prefix. */
export function filterAccounts(rows: readonly AdminAccountRow[], query: string): AdminAccountRow[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...rows];
  return rows.filter((r) =>
    accountLabel(r.account_kind, r.account_id, r.firm_name, r.storage_mode).toLowerCase().includes(q) ||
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
