import { adminEmail, requireAdmin, type AdminAuthDeps, type AdminRequest, type AdminResponse } from "../adminAuth";
import { rejectNonGet } from "../adminReports";

/** GET /api/admin/me: 200 { signedIn: true, email? } with a valid session, else 401 (or 503 when unconfigured). */
export function createAdminMeHandler(deps: AdminAuthDeps = {}) {
  return async function handler(req: AdminRequest, res: AdminResponse) {
    if (!requireAdmin(req, res, deps)) return;
    if (rejectNonGet(req, res)) return;
    const email = adminEmail(req, deps);
    return res.status(200).json({ signedIn: true, ...(email ? { email } : {}) });
  };
}
