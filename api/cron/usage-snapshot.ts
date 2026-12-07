import type { IncomingMessage, ServerResponse } from "http";
import { serviceRoleRest } from "../_lib/firms";

interface VercelRequest extends IncomingMessage {
  method: string;
  headers: Record<string, string | string[] | undefined>;
}

interface VercelResponse extends ServerResponse {
  status(code: number): VercelResponse;
  json(data: any): VercelResponse;
}

export type RestFn = typeof serviceRoleRest;

export interface UsageSnapshotDeps {
  rest?: RestFn;
  /** Defaults to process.env.CRON_SECRET, read per request. */
  cronSecret?: () => string | undefined;
  now?: () => Date;
}

/** The UTC calendar date (YYYY-MM-DD) a snapshot taken at `d` describes. */
export function utcDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/**
 * Daily usage snapshot (Usage tracking U.5, docs/plans/usage-tracking-and-ai-costs.md).
 * Vercel Cron calls this at 17:00 UTC (see vercel.json). Auth follows
 * api/keepalive.ts's CRON_SECRET pattern, except it fails closed: this
 * endpoint runs a service-role write, so with CRON_SECRET unset it refuses
 * every request instead of letting anyone in.
 *
 * One service-role RPC, snapshot_all_firms(p_as_of)
 * (supabase/migrations/20261207000100_usage_snapshots.sql), counts every
 * firm's totals and upserts them into usage_snapshots in a single statement,
 * so a retry on the same day just refreshes that day's rows.
 */
export function createUsageSnapshotHandler(deps: UsageSnapshotDeps = {}) {
  const rest = deps.rest ?? serviceRoleRest;
  const getSecret = deps.cronSecret ?? (() => process.env.CRON_SECRET);
  const now = deps.now ?? (() => new Date());

  return async function handler(req: VercelRequest, res: VercelResponse) {
    const cronSecret = getSecret();
    if (!cronSecret) {
      console.error("usage-snapshot: CRON_SECRET is not configured");
      return res.status(500).json({ error: "Cron is not configured" });
    }
    if (req.headers["authorization"] !== `Bearer ${cronSecret}`) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const asOf = utcDate(now());
    try {
      const response = await rest("rpc/snapshot_all_firms", {
        method: "POST",
        body: { p_as_of: asOf },
      });
      if (!response.ok) {
        const text = await response.text().catch(() => "");
        console.error(`usage-snapshot: RPC failed (${response.status}): ${text}`);
        return res.status(500).json({ ok: false, asOf, error: `Snapshot RPC failed (${response.status})` });
      }
      const firms = await response.json().catch(() => null);
      return res.status(200).json({ ok: true, asOf, firms: typeof firms === "number" ? firms : null });
    } catch (err) {
      console.error("usage-snapshot: RPC threw", err);
      return res.status(500).json({ ok: false, asOf, error: "Snapshot RPC failed" });
    }
  };
}

export default createUsageSnapshotHandler();
