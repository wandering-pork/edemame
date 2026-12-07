import { createReportHandler, type AdminReportDeps } from "../adminReports";

/** GET /api/admin/people -> public.admin_people(): every account holder, with setup and activity facts. */
export function createAdminPeopleHandler(deps: AdminReportDeps = {}) {
  return createReportHandler("admin_people", () => ({ ok: true, value: {} }), deps);
}
