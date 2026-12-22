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
  /** The person behind the account: a firm's creator, or the solo user. */
  holder_name: string | null;
  holder_email: string | null;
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
  people: AdminAccountPerson[];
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

export interface AdminAccountPerson {
  user_id: string;
  email: string | null;
  full_name: string | null;
  /** Firm accounts only: owner | admin | member, and active | disabled. */
  role: string | null;
  status: string | null;
  signed_up_at: string;
  last_sign_in_at: string | null;
}

export interface AdminPerson {
  user_id: string;
  email: string | null;
  full_name: string | null;
  signed_up_at: string;
  email_confirmed: boolean;
  invited: boolean;
  last_sign_in_at: string | null;
  onboarded: boolean;
  storage_mode: 'local' | 'cloud' | null;
  firm_id: string | null;
  firm_name: string | null;
  firm_role: string | null;
  firm_count: number;
  has_client: boolean;
  has_case: boolean;
  has_ai: boolean;
  last_event_at: string | null;
  events_30d: number;
  ai_calls_30d: number;
  days_active_30d: number;
  tracking_opted_out: boolean;
}

export interface AdminFunnelStep { key: string; label: string; count: number }

export interface AdminFunnel {
  from: string | null;
  to: string | null;
  steps: AdminFunnelStep[];
  storage: { local: number; cloud: number; cloud_with_firm: number };
}

export interface AdminActivityRow {
  event_id: string;
  occurred_at: string;
  type: string;
  feature: string | null;
  page: string | null;
  ok: boolean | null;
  cost_usd: number | null;
  storage_mode: 'local' | 'cloud';
  user_id: string;
  user_email: string | null;
  user_name: string | null;
  account_kind: AccountKind;
  account_id: string;
  firm_name: string | null;
}

export interface AdminEngagement {
  from: string;
  to: string;
  active_people: number;
  daily: { day: string; active_people: number; events: number }[];
  pages: { page: string; views: number; people: number }[];
  features: { feature: string; calls: number; people: number }[];
  actions: { type: string; count: number; people: number }[];
}

export interface AdminActivityQuery {
  limit?: number;
  /** The last row's occurred_at and event_id, exactly as returned, to page backwards. */
  before?: string | null;
  beforeId?: string | null;
  kind?: AccountKind;
  id?: string;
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

/** A rule change as the console edits it (column names as stored). Drafts can be saved half-finished. */
export interface AdminRuleDraft {
  title: string;
  summary: string;
  kind: string;
  subclasses: string[];
  jurisdiction: string;
  effective_on: string | null;
  applies_to: string;
  source_name: string;
  source_url: string;
  quote: string;
  task_title: string | null;
  task_description: string | null;
}

export interface AdminRule extends AdminRuleDraft {
  id: string;
  status: 'draft' | 'published' | 'withdrawn';
  checked_by: string | null;
  checked_at: string | null;
  published_at: string | null;
  withdrawn_at: string | null;
  created_at: string;
  updated_at: string;
}

const postRules = (body: Record<string, unknown>) =>
  request<{ data: AdminRule | null }>('rules', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }).then(r => r.data);

export const adminApi = {
  rules: () => get<AdminRule[]>('rules'),
  /** Without an id this creates a new draft. */
  saveRule: (rule: AdminRuleDraft, id?: string) => postRules({ action: 'save', id, rule }),
  publishRule: (id: string, checkedBy: string) => postRules({ action: 'publish', id, checkedBy }),
  withdrawRule: (id: string) => postRules({ action: 'withdraw', id }),
  deleteRule: (id: string) => postRules({ action: 'delete', id }),
  me: () => request<{ signedIn: boolean; email?: string }>('me'),
  /** Individual sign-in: opens the console with the person's own Edamame session. */
  loginWithSession: (accessToken: string) =>
    request<{ ok: true }>('login', { method: 'POST', headers: { Authorization: `Bearer ${accessToken}` } }),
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
  /** Null when there's no such account (the endpoint's 404), e.g. a deleted firm. */
  account: async (kind: AccountKind, id: string): Promise<AdminAccountDetail | null> => {
    try {
      return await get<AdminAccountDetail>(`account?kind=${encodeURIComponent(kind)}&id=${encodeURIComponent(id)}`);
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 404) return null;
      throw err;
    }
  },
  aiCosts: (from: string, to: string) =>
    get<AdminAiCosts>(`ai-costs?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),
  alerts: () => get<AdminAlert[]>('alerts'),
  people: () => get<AdminPerson[]>('people'),
  funnel: (from?: string | null, to?: string | null) => {
    const q = new URLSearchParams();
    if (from) q.set('from', from);
    if (to) q.set('to', to);
    const qs = q.toString();
    return get<AdminFunnel>(`funnel${qs ? `?${qs}` : ''}`);
  },
  activity: (query: AdminActivityQuery = {}) => {
    const q = new URLSearchParams();
    if (query.limit) q.set('limit', String(query.limit));
    if (query.before) q.set('before', query.before);
    if (query.before && query.beforeId) q.set('before_id', query.beforeId);
    if (query.kind && query.id) {
      q.set('kind', query.kind);
      q.set('id', query.id);
    }
    const qs = q.toString();
    return get<AdminActivityRow[]>(`activity${qs ? `?${qs}` : ''}`);
  },
  engagement: (from: string, to: string) =>
    get<AdminEngagement>(`engagement?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),
};
