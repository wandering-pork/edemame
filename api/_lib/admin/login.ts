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
} from "../adminAuth";
import { createHash } from "node:crypto";
import { verifySupabaseUser } from "../auth";
import { serviceRoleConfigured, serviceRoleRest } from "../firms";
import { auditAdmin } from "./audit";

export interface AdminLoginDeps {
  env?: () => EnvLike;
  now?: () => number;
  /** The fixed pause after a failed attempt. Injectable so tests don't wait. */
  delay?: (ms: number) => Promise<void>;
  /** Service-role REST, for the attempt limit (admin_login_attempt). */
  rest?: typeof serviceRoleRest;
  serviceConfigured?: () => boolean;
  /** Resolves the Edamame session behind an individual sign-in. */
  verifyUser?: typeof verifySupabaseUser;
}

/** The caller's IP as Vercel reports it, hashed: the limit only needs to tell callers apart. */
export function callerIpHash(req: AdminRequest): string {
  const headers = (req.headers ?? {}) as Record<string, string | string[] | undefined>;
  const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const raw = first(headers["x-forwarded-for"])?.split(",")[0]?.trim() || first(headers["x-real-ip"])?.trim() || "unknown";
  return createHash("sha256").update(raw).digest("hex");
}

type AttemptGate = { allowed: boolean; attemptId: number | null };

/**
 * Records this attempt and asks whether it's within the limit (10 per IP, 50 overall, per 15
 * minutes; supabase/migrations/20261209000100_admin_review_fixes.sql). Fails open: if the
 * function is missing or the call fails, the attempt goes ahead and the error is logged.
 */
async function gateAttempt(req: AdminRequest, deps: AdminLoginDeps): Promise<AttemptGate> {
  const configured = deps.serviceConfigured ? deps.serviceConfigured() : serviceRoleConfigured();
  if (!configured) return { allowed: true, attemptId: null };
  try {
    const rest = deps.rest ?? serviceRoleRest;
    const res = await rest("rpc/admin_login_attempt", { method: "POST", body: { p_ip_hash: callerIpHash(req) } });
    if (!res.ok) {
      console.error("admin login: attempt limit unavailable:", res.status);
      return { allowed: true, attemptId: null };
    }
    const data = (await res.json()) as { allowed?: unknown; attempt_id?: unknown };
    return { allowed: data?.allowed !== false, attemptId: typeof data?.attempt_id === "number" ? data.attempt_id : null };
  } catch (error) {
    console.error("admin login: attempt limit failed:", error instanceof Error ? error.message : String(error));
    return { allowed: true, attemptId: null };
  }
}

async function finishAttempt(gate: AttemptGate, deps: AdminLoginDeps): Promise<void> {
  if (gate.attemptId === null) return;
  try {
    await (deps.rest ?? serviceRoleRest)("rpc/admin_login_succeeded", { method: "POST", body: { p_attempt_id: gate.attemptId } });
  } catch {
    // only means this successful attempt still counts toward the limit
  }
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
 * compare (api/_lib/adminAuth.ts's credentialsMatch), an attempt limit
 * (10 per IP, 50 overall, per 15 minutes; 429 past it), a fixed delay on every
 * failure, and on success an HttpOnly + SameSite=Strict (+ Secure off
 * localhost) session cookie scoped to /api/admin, valid for 8 hours.
 *
 * With ADMIN_EMAILS set there is no username or password here: the caller sends
 * their own Edamame session as `Authorization: Bearer`, and it must belong to a
 * confirmed address on the list and have passed two-step sign-in (aal2).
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

    const gate = await gateAttempt(req, deps);
    if (!gate.allowed) {
      await delay(FAILED_LOGIN_DELAY_MS);
      res.setHeader("Retry-After", "900");
      return res.status(429).json({ error: "Too many sign-in attempts. Try again in 15 minutes." });
    }

    if (config.emails) {
      const user = await (deps.verifyUser ?? verifySupabaseUser)(req.headers);
      const email = user?.email?.toLowerCase();
      if (!user || !email || !user.emailConfirmed || !config.emails.includes(email)) {
        await delay(FAILED_LOGIN_DELAY_MS);
        return res.status(user ? 403 : 401).json({ error: user ? "This account can't open the admin console." : "Sign in to your Edamame account first." });
      }
      if (user.aal !== "aal2") {
        return res.status(403).json({ error: "Turn on two-step sign-in for your account first, in Settings → Account.", code: "mfa_required" });
      }
      await finishAttempt(gate, deps);
      await auditAdmin({ admin_email: email, action: "login" }, deps);
      const now = deps.now ? deps.now() : Date.now();
      res.setHeader("Set-Cookie", sessionCookie(signSession(config, now, email), req));
      return res.status(200).json({ ok: true });
    }

    const { username, password } = readBody(req.body);
    if (!credentialsMatch(config, username, password)) {
      await delay(FAILED_LOGIN_DELAY_MS);
      return res.status(401).json({ error: "Wrong username or password" });
    }
    await finishAttempt(gate, deps);
    const now = deps.now ? deps.now() : Date.now();
    res.setHeader("Set-Cookie", sessionCookie(signSession(config, now), req));
    return res.status(200).json({ ok: true });
  };
}
