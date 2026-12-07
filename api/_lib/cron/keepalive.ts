import type { CronRequest, CronResponse } from "./types";

export type EnvLike = Record<string, string | undefined>;

export interface KeepaliveDeps {
  /** Defaults to process.env, read per request. */
  env?: () => EnvLike;
  fetch?: typeof fetch;
  now?: () => Date;
}

/**
 * Pings Supabase so the free-tier project doesn't auto-pause after a week of
 * no API activity. Served at GET /api/cron/keepalive by api/cron/[job].ts (the
 * old /api/keepalive URL is rewritten there in vercel.json, so it keeps
 * working); Vercel Cron calls it on a schedule (see vercel.json).
 * Auth follows Vercel's documented cron pattern (CRON_SECRET env var checked
 * against the Authorization header) rather than the undocumented
 * `x-vercel-cron` header, which isn't reliably present on cron-triggered
 * requests and was silently 401-ing every real invocation. With CRON_SECRET
 * unset it lets every request through (it only does a harmless anon read);
 * compare usageSnapshot.ts, which fails closed. Uses a plain REST call (not
 * the supabase-js SDK) since api/ has no npm deps of its own — see
 * generate-tasks.ts / scan-passport-gemini.ts for the same pattern.
 */
export function createKeepaliveHandler(deps: KeepaliveDeps = {}) {
  const getEnv = deps.env ?? (() => process.env);
  const now = deps.now ?? (() => new Date());

  return async function handler(req: CronRequest, res: CronResponse) {
    const env = getEnv();
    const cronSecret = env.CRON_SECRET;
    if (cronSecret && req.headers["authorization"] !== `Bearer ${cronSecret}`) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const supabaseUrl = env.VITE_SUPABASE_URL;
    const supabaseAnonKey = env.VITE_SUPABASE_ANON_KEY;

    if (!supabaseUrl || !supabaseAnonKey) {
      return res.status(500).json({ error: "Supabase env vars not configured" });
    }

    const doFetch = deps.fetch ?? fetch;
    const response = await doFetch(`${supabaseUrl}/rest/v1/profiles?select=user_id&limit=1`, {
      headers: {
        apikey: supabaseAnonKey,
        Authorization: `Bearer ${supabaseAnonKey}`,
      },
    });

    if (!response.ok) {
      const body = await response.text();
      return res.status(500).json({ ok: false, error: body });
    }

    return res.status(200).json({ ok: true, pingedAt: now().toISOString() });
  };
}
