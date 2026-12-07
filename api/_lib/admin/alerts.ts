import { createReportHandler, type AdminReportDeps } from "../adminReports";

/** GET /api/admin/alerts -> public.admin_alerts(). */
export function createAdminAlertsHandler(deps: AdminReportDeps = {}) {
  return createReportHandler("admin_alerts", () => ({ ok: true, value: {} }), deps);
}
