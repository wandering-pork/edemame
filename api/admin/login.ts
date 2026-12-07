import {
  FAILED_LOGIN_DELAY_MS,
  NOT_CONFIGURED_MESSAGE,
  credentialsMatch,
  readAdminConfig,
  sessionCookie,
  setAdminHeaders,
  signSession,
  type AdminRequest,
  type AdminResponse,
  type EnvLike,
} from "../_lib/adminAuth";

export interface AdminLoginDeps {
  env?: () => EnvLike;
  now?: () => number;
  /** The fixed pause after a failed attempt. Injectable so tests don't wait. */
  delay?: (ms: number) => Promise<void>;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function readBody(body: unknown): { username?: unknown; password?: unknown } {
  if (typeof body === "string") {
    try {
      return JSON.parse(body) ?? {};
    } catch {
      return {};
    }
  }
  return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
}

/**
 * POST /api/admin/login { username, password } (docs/plans/admin-console.md).
 * One shared admin login from ADMIN_USERNAME / ADMIN_PASSWORD; constant-time
 * compare (api/_lib/adminAuth.ts's credentialsMatch), a fixed delay on every
 * failure, and on success an HttpOnly + SameSite=Strict (+ Secure off
 * localhost) session cookie scoped to /api/admin, valid for 8 hours.
 */
export function createAdminLoginHandler(deps: AdminLoginDeps = {}) {
  const delay = deps.delay ?? sleep;
  return async function handler(req: AdminRequest, res: AdminResponse) {
    setAdminHeaders(res);
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return res.status(405).json({ error: "Method not allowed" });
    }
    const config = readAdminConfig(deps.env ? deps.env() : process.env);
    if (!config) return res.status(503).json({ error: NOT_CONFIGURED_MESSAGE });

    const { username, password } = readBody(req.body);
    if (!credentialsMatch(config, username, password)) {
      await delay(FAILED_LOGIN_DELAY_MS);
      return res.status(401).json({ error: "Wrong username or password" });
    }
    const now = deps.now ? deps.now() : Date.now();
    res.setHeader("Set-Cookie", sessionCookie(signSession(config, now), req));
    return res.status(200).json({ ok: true });
  };
}

export default createAdminLoginHandler();
