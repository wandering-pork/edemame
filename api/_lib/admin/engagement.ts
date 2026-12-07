import { createReportHandler, parseRange, queryParam, type AdminReportDeps } from "../adminReports";

/** GET /api/admin/engagement?from=YYYY-MM-DD&to=YYYY-MM-DD -> public.admin_engagement(p_from, p_to). Default: last 30 days. */
export function createAdminEngagementHandler(deps: AdminReportDeps = {}) {
  return createReportHandler(
    "admin_engagement",
    (req, nowMs) => {
      const range = parseRange(queryParam(req, "from"), queryParam(req, "to"), nowMs);
      return range.ok ? { ok: true, value: { p_from: range.value.from, p_to: range.value.to } } : range;
    },
    deps,
  );
}
