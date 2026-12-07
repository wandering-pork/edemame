// Client for the read-only admin console API (api/admin/*.ts, docs/plans/admin-console.md).
// The session lives in an HttpOnly cookie scoped to /api/admin, so this code never sees it:
// every call is a same-origin fetch and the browser attaches the cookie itself.

export class AdminApiError extends Error {
  status: number;
  code?: string;
  detail?: string;
  constructor(status: number, message: string, code?: string, detail?: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/admin/${path}`, { credentials: 'same-origin', ...init });
  } catch {
    throw new AdminApiError(0, "Couldn't reach the server.");
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const b = (body ?? {}) as { error?: string; code?: string; detail?: string };
    throw new AdminApiError(res.status, b.error || `Request failed (${res.status})`, b.code, b.detail);
  }
  // `npm run dev` (plain Vite) has no api/ functions and answers /api/* with index.html.
  if (body === null) {
    throw new AdminApiError(res.status, "The admin API isn't running here. Use `vercel dev` locally, or a deployed preview.");
  }
  return body as T;
}

const get = async <T>(path: string): Promise<T> => (await request<{ data: T }>(path)).data;

export interface AdminOverview {
  month: string;
  mau: number;
  mau_local: number;
  mau_cloud: number;
  signups: number;
  firms_total: number;
  active_accounts: number;
  cases_opened: number;
  ai_calls: number;
  ai_failures: number;
  ai_calls_unpriced: number;
  ai_cost_usd: number;
  ai_cost_usd_last_month: number;
  ai_calls_last_month: number;
  cost_per_active_user: number | null;
}

export type AccountKind = 'firm' | 'user';

export interface AdminAccountRow {
  account_kind: AccountKind;
  account_id: string;
  firm_name: string | null;
  storage_mode: string | null;
  members: number | null;
  cases_opened: number;
  active_users: number;
  ai_calls: number;
  ai_failures: number;
  ai_cost_usd: number;
  ai_calls_unpriced: number;
  last_active: string | null;
}

export interface AdminMonthlyRow {
  month: string;
  storage_mode: string;
  active_users: number;
  cases_opened: number;
  cases_closed: number;
  clients_created: number;
  ai_calls: number;
  ai_failures: number;
  ai_cost_usd: number;
  ai_calls_unpriced: number;
}

export interface AdminAccountDetail {
  account_kind: AccountKind;
  account_id: string;
  firm_name: string | null;
  members: number | null;
  last_active: string | null;
  monthly: AdminMonthlyRow[];
  ai_by_feature_30d: { feature: string; calls: number; failures: number; cost_usd: number; unpriced_calls: number }[];
  latest_snapshot: {
    as_of: string;
    cases_total: number;
    cases_open: number;
    cases_closed: number;
    clients_total: number;
    tasks_total: number;
    custom_templates_total: number;
    files_total: number;
    file_bytes_total: number;
    active_members: number;
    cases_by_visa: Record<string, number>;
  } | null;
  self_reported: { reported_at: string; counts: Record<string, number> | null } | null;
  ai_turns_30d: { turns: number; limit_hits: number; errors: number } | null;
}

export interface AdminAiCostDay {
  day: string;
  feature: string;
  model: string;
  calls: number;
  failures: number;
  unpriced_calls: number;
  input_tokens: number;
  cached_tokens: number;
  output_tokens: number;
  cost_usd: number;
}

export interface AdminAiCosts {
  from: string;
  to: string;
  daily: AdminAiCostDay[];
  totals: {
    calls: number;
    failures: number;
    fallbacks: number;
    unpriced_calls: number;
    cost_usd: number;
    failure_rate: number | null;
    fallback_rate: number | null;
    edie_cache_hit_rate: number | null;
  };
  top_accounts: { account_kind: AccountKind; account_id: string; firm_name: string | null; calls: number; cost_usd: number }[];
}

export interface AdminAlert {
  rule: 'ai_cost_spike' | 'local_inactive' | 'ai_failure_rate';
  account_kind: AccountKind | null;
  account_id: string | null;
  firm_name: string | null;
  detail: Record<string, unknown>;
}

export const adminApi = {
  me: () => request<{ signedIn: boolean }>('me'),
  login: (username: string, password: string) =>
    request<{ ok: true }>('login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    }),
  logout: () => request<{ ok: true }>('logout', { method: 'POST' }),
  overview: (month: string) => get<AdminOverview>(`overview?month=${encodeURIComponent(month)}`),
  accounts: (month: string) => get<AdminAccountRow[]>(`accounts?month=${encodeURIComponent(month)}`),
  accountsCsvUrl: (month: string) => `/api/admin/accounts?format=csv&month=${encodeURIComponent(month)}`,
  account: (kind: AccountKind, id: string) =>
    get<AdminAccountDetail | null>(`account?kind=${encodeURIComponent(kind)}&id=${encodeURIComponent(id)}`),
  aiCosts: (from: string, to: string) =>
    get<AdminAiCosts>(`ai-costs?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),
  alerts: () => get<AdminAlert[]>('alerts'),
};
