import { createReportHandler, parseRange, queryParam, type AdminReportDeps } from "../_lib/adminReports";

/** GET /api/admin/ai-costs?from=YYYY-MM-DD&to=YYYY-MM-DD -> public.admin_ai_costs(p_from, p_to). Default: last 30 days. */
export function createAdminAiCostsHandler(deps: AdminReportDeps = {}) {
  return createReportHandler(
    "admin_ai_costs",
    (req, nowMs) => {
      const range = parseRange(queryParam(req, "from"), queryParam(req, "to"), nowMs);
      return range.ok ? { ok: true, value: { p_from: range.value.from, p_to: range.value.to } } : range;
    },
    deps,
  );
}

export default createAdminAiCostsHandler();
