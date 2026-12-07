import { requireAdmin, type AdminRequest, type AdminResponse } from "../_lib/adminAuth";
import { callAdminRpc, parseMonth, queryParam, rejectNonGet, toCsv, type AdminReportDeps } from "../_lib/adminReports";

export const ACCOUNT_CSV_COLUMNS = [
  "account_kind",
  "account_id",
  "firm_name",
  "storage_mode",
  "members",
  "cases_opened",
  "active_users",
  "ai_calls",
  "ai_failures",
  "ai_cost_usd",
  "ai_calls_unpriced",
  "last_active",
] as const;

/**
 * GET /api/admin/accounts?month=YYYY-MM[&format=csv] -> public.admin_accounts(p_month).
 * format=csv downloads the same rows as a CSV file (local-mode rows are self-reported).
 */
export function createAdminAccountsHandler(deps: AdminReportDeps = {}) {
  return async function handler(req: AdminRequest, res: AdminResponse) {
    if (!requireAdmin(req, res, deps)) return;
    if (rejectNonGet(req, res)) return;
    const nowMs = deps.now ? deps.now() : Date.now();
    const month = parseMonth(queryParam(req, "month"), nowMs);
    if (!month.ok) return res.status(400).json({ error: month.error });
    const format = queryParam(req, "format") ?? "json";
    if (format !== "json" && format !== "csv") return res.status(400).json({ error: "format must be json or csv" });

    const result = await callAdminRpc("admin_accounts", { p_month: month.value }, deps);
    if (!result.ok) return res.status(result.status).json(result.body);
    const rows = Array.isArray(result.data) ? (result.data as Record<string, unknown>[]) : [];

    if (format === "csv") {
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="edamame-accounts-${month.value.slice(0, 7)}.csv"`);
      return res.status(200).send(toCsv(ACCOUNT_CSV_COLUMNS, rows));
    }
    return res.status(200).json({ data: rows });
  };
}

export default createAdminAccountsHandler();
