import { createReportHandler, type AdminReportDeps } from "../_lib/adminReports";

/** GET /api/admin/alerts -> public.admin_alerts(). */
export function createAdminAlertsHandler(deps: AdminReportDeps = {}) {
  return createReportHandler("admin_alerts", () => ({ ok: true, value: {} }), deps);
}

export default createAdminAlertsHandler();
