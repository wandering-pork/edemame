// Shared plumbing for the admin console's report endpoints (api/admin/*.ts):
// query-param validation, the service-role RPC call to the admin_* report
// functions (supabase/migrations/20261208000000_admin_reports.sql), and CSV
// export. Every handler runs requireAdmin() before anything here.
import { serviceRoleConfigured, serviceRoleRest } from './firms';
import { requireAdmin, type AdminAuthDeps, type AdminRequest, type AdminResponse } from './adminAuth';

export type RestFn = typeof serviceRoleRest;

export interface AdminReportDeps extends AdminAuthDeps {
  rest?: RestFn;
  serviceConfigured?: () => boolean;
}

export const MIGRATION_NAME = '20261208000000_admin_reports.sql';
export const MAX_RANGE_DAYS = 366;

// ---------------------------------------------------------------------------
// Params
// ---------------------------------------------------------------------------

export function queryParam(req: AdminRequest, name: string): string | undefined {
  let v: string | string[] | undefined = req.query?.[name];
  if (v === undefined && req.url) {
    try {
      v = new URL(req.url, 'http://localhost').searchParams.get(name) ?? undefined;
    } catch {
      v = undefined;
    }
  }
  if (Array.isArray(v)) return v[0];
  return v;
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

function utcToday(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

/** `YYYY-MM` -> `YYYY-MM-01`. Missing -> the current UTC month. */
export function parseMonth(value: string | undefined, nowMs: number): ParseResult<string> {
  if (value === undefined || value === '') return { ok: true, value: `${utcToday(nowMs).slice(0, 7)}-01` };
  const m = /^(\d{4})-(\d{2})$/.exec(value);
  if (!m) return { ok: false, error: 'month must look like YYYY-MM' };
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (year < 2020 || year > 2100 || month < 1 || month > 12) return { ok: false, error: 'month is out of range' };
  return { ok: true, value: `${m[1]}-${m[2]}-01` };
}

/** A real calendar date in `YYYY-MM-DD` form, or null. */
export function parseIsoDate(value: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return null;
  const d = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return null;
  if (d.toISOString().slice(0, 10) !== value) return null; // rejects 2026-02-30
  const year = Number(m[1]);
  if (year < 2020 || year > 2100) return null;
  return value;
}

function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** Inclusive UTC range. Defaults: to = today, from = to - 29 days. At most MAX_RANGE_DAYS apart. */
export function parseRange(
  fromRaw: string | undefined,
  toRaw: string | undefined,
  nowMs: number,
): ParseResult<{ from: string; to: string }> {
  let to = utcToday(nowMs);
  if (toRaw !== undefined && toRaw !== '') {
    const parsed = parseIsoDate(toRaw);
    if (!parsed) return { ok: false, error: 'to must be a date like YYYY-MM-DD' };
    to = parsed;
  }
  let from = addDays(to, -29);
  if (fromRaw !== undefined && fromRaw !== '') {
    const parsed = parseIsoDate(fromRaw);
    if (!parsed) return { ok: false, error: 'from must be a date like YYYY-MM-DD' };
    from = parsed;
  }
  if (from > to) return { ok: false, error: 'from must be on or before to' };
  if (daysBetween(from, to) > MAX_RANGE_DAYS) return { ok: false, error: `The range can be at most ${MAX_RANGE_DAYS} days` };
  return { ok: true, value: { from, to } };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseAccountRef(
  kindRaw: string | undefined,
  idRaw: string | undefined,
): ParseResult<{ kind: 'firm' | 'user'; id: string }> {
  if (kindRaw !== 'firm' && kindRaw !== 'user') return { ok: false, error: 'kind must be firm or user' };
  if (!idRaw || !UUID_RE.test(idRaw)) return { ok: false, error: 'id must be a UUID' };
  return { ok: true, value: { kind: kindRaw, id: idRaw.toLowerCase() } };
}

// ---------------------------------------------------------------------------
// RPC
// ---------------------------------------------------------------------------

export type RpcResult =
  | { ok: true; data: unknown }
  | { ok: false; status: number; body: { error: string; code?: string; detail?: string } };

/**
 * Calls a public.admin_* function over PostgREST with the service role.
 * A missing function (migration not applied) becomes a clear 503 with
 * code 'not_migrated'; any other failure a 502 with PostgREST's message.
 */
export async function callAdminRpc(fn: string, args: Record<string, unknown>, deps: AdminReportDeps = {}): Promise<RpcResult> {
  const configured = deps.serviceConfigured ? deps.serviceConfigured() : serviceRoleConfigured();
  if (!configured) {
    return { ok: false, status: 503, body: { error: 'SUPABASE_SERVICE_ROLE_KEY is not configured on the server', code: 'no_service_role' } };
  }
  const rest = deps.rest ?? serviceRoleRest;
  let response: Response;
  try {
    response = await rest(`rpc/${fn}`, { method: 'POST', body: args });
  } catch (err) {
    console.error(`admin: ${fn} threw`, err);
    return { ok: false, status: 502, body: { error: `Couldn't reach the database for ${fn}` } };
  }
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    let pg: { code?: string; message?: string } = {};
    try {
      pg = JSON.parse(text);
    } catch {
      /* not JSON */
    }
    // PGRST202: function not found in the schema cache. 42883: undefined function.
    // 42P01/3F000: a table/schema it reads is missing (an earlier migration isn't applied).
    if (response.status === 404 || pg.code === 'PGRST202' || pg.code === '42883' || pg.code === '42P01' || pg.code === '3F000') {
      return {
        ok: false,
        status: 503,
        body: {
          error: `The ${fn} report isn't available yet. Apply supabase/migrations/${MIGRATION_NAME} (and the 20261207* usage migrations before it).`,
          code: 'not_migrated',
          detail: pg.message,
        },
      };
    }
    console.error(`admin: ${fn} failed (${response.status}): ${text}`);
    return { ok: false, status: 502, body: { error: `The ${fn} report failed (${response.status})`, detail: pg.message } };
  }
  const data = await response.json().catch(() => null);
  return { ok: true, data };
}

// ---------------------------------------------------------------------------
// Handler helpers
// ---------------------------------------------------------------------------

export function rejectNonGet(req: AdminRequest, res: AdminResponse): boolean {
  if (req.method && req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    res.status(405).json({ error: 'Method not allowed' });
    return true;
  }
  return false;
}

/** Common shape for a GET report endpoint: auth -> method -> params -> RPC -> JSON. */
export function createReportHandler(
  fn: string,
  buildArgs: (req: AdminRequest, nowMs: number) => ParseResult<Record<string, unknown>>,
  deps: AdminReportDeps = {},
) {
  return async function handler(req: AdminRequest, res: AdminResponse) {
    if (!requireAdmin(req, res, deps)) return;
    if (rejectNonGet(req, res)) return;
    const nowMs = deps.now ? deps.now() : Date.now();
    const args = buildArgs(req, nowMs);
    if (!args.ok) return res.status(400).json({ error: args.error });
    const result = await callAdminRpc(fn, args.value, deps);
    if (!result.ok) return res.status(result.status).json(result.body);
    return res.status(200).json({ data: result.data });
  };
}

// ---------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------

/**
 * One CSV field (RFC 4180): quoted when it contains a comma, quote, CR or LF,
 * with quotes doubled. Strings that a spreadsheet would run as a formula
 * (leading = + - @, tab or CR) get a leading apostrophe, since firm names are
 * typed by customers. Numbers are written as-is (a negative number is fine).
 */
export function csvField(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  let s = String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[",\r\n]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function toCsv(columns: readonly string[], rows: readonly Record<string, unknown>[]): string {
  const lines = [columns.map(csvField).join(',')];
  for (const row of rows) lines.push(columns.map((c) => csvField(row[c])).join(','));
  return lines.join('\r\n') + '\r\n';
}
