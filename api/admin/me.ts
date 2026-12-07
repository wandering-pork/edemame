import { requireAdmin, type AdminAuthDeps, type AdminRequest, type AdminResponse } from "../_lib/adminAuth";
import { rejectNonGet } from "../_lib/adminReports";

/** GET /api/admin/me: 200 { signedIn: true } with a valid session, else 401 (or 503 when unconfigured). */
export function createAdminMeHandler(deps: AdminAuthDeps = {}) {
  return async function handler(req: AdminRequest, res: AdminResponse) {
    if (!requireAdmin(req, res, deps)) return;
    if (rejectNonGet(req, res)) return;
    return res.status(200).json({ signedIn: true });
  };
}

export default createAdminMeHandler();
