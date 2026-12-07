import { createReportHandler, parseMonth, queryParam, type AdminReportDeps } from "../_lib/adminReports";

/** GET /api/admin/overview?month=YYYY-MM -> public.admin_overview(p_month). */
export function createAdminOverviewHandler(deps: AdminReportDeps = {}) {
  return createReportHandler(
    "admin_overview",
    (req, nowMs) => {
      const month = parseMonth(queryParam(req, "month"), nowMs);
      return month.ok ? { ok: true, value: { p_month: month.value } } : month;
    },
    deps,
  );
}

export default createAdminOverviewHandler();
