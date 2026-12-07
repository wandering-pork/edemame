import { requireAdmin, type AdminRequest, type AdminResponse } from "../_lib/adminAuth";
import { callAdminRpc, parseAccountRef, queryParam, rejectNonGet, type AdminReportDeps } from "../_lib/adminReports";

/** GET /api/admin/account?kind=firm|user&id=<uuid> -> public.admin_account_detail(p_kind, p_id). 404 when unknown. */
export function createAdminAccountHandler(deps: AdminReportDeps = {}) {
  return async function handler(req: AdminRequest, res: AdminResponse) {
    if (!requireAdmin(req, res, deps)) return;
    if (rejectNonGet(req, res)) return;
    const ref = parseAccountRef(queryParam(req, "kind"), queryParam(req, "id"));
    if (!ref.ok) return res.status(400).json({ error: ref.error });
    const result = await callAdminRpc("admin_account_detail", { p_kind: ref.value.kind, p_id: ref.value.id }, deps);
    if (!result.ok) return res.status(result.status).json(result.body);
    if (result.data === null || result.data === undefined) return res.status(404).json({ error: "No such account" });
    return res.status(200).json({ data: result.data });
  };
}

export default createAdminAccountHandler();
