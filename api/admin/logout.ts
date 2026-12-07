import { clearedSessionCookie, setAdminHeaders, type AdminRequest, type AdminResponse } from "../_lib/adminAuth";

/**
 * POST /api/admin/logout: clears the admin session cookie. Needs no valid
 * session (signing out is always allowed) and works even when the console
 * isn't configured, so a stale cookie can always be removed.
 */
export default async function handler(req: AdminRequest, res: AdminResponse) {
  setAdminHeaders(res);
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  res.setHeader("Set-Cookie", clearedSessionCookie(req));
  return res.status(200).json({ ok: true });
}
