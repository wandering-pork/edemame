// Dispatcher behind api/cron.ts: one Vercel function serving every cron
// job, to stay under the Hobby plan's 12-function limit (see api/_lib/routeParam.ts).
//
//   GET /api/cron/keepalive       -> keepalive.ts   (fails closed without CRON_SECRET)
//   GET /api/cron/usage-snapshot  -> usageSnapshot.ts (fails closed without CRON_SECRET)
//   GET /api/keepalive            -> rewritten to /api/cron/keepalive in vercel.json
//
// Each job keeps its own auth exactly as before; an unknown job is a 404.
import { readRouteParam, requestPath } from "../routeParam";
import { createKeepaliveHandler, type KeepaliveDeps } from "./keepalive";
import type { CronRequest, CronResponse } from "./types";
import { createUsageSnapshotHandler, type UsageSnapshotDeps } from "./usageSnapshot";

export const CRON_PREFIX = "/api/cron/";
/** The pre-consolidation keepalive URL, still served via a vercel.json rewrite. */
export const LEGACY_KEEPALIVE_PATH = "/api/keepalive";

export interface CronRouterDeps {
  keepalive?: KeepaliveDeps;
  usageSnapshot?: UsageSnapshotDeps;
}

/** The job name for this request: req.query.job, else parsed from the URL (including the legacy /api/keepalive). */
export function cronJobFor(req: CronRequest): string | undefined {
  const job = readRouteParam(req, "job", CRON_PREFIX);
  if (job !== undefined) return job;
  const path = requestPath(req.url)?.replace(/\/+$/, "");
  return path === LEGACY_KEEPALIVE_PATH ? "keepalive" : undefined;
}

export function createCronRouter(deps: CronRouterDeps = {}) {
  const jobs = new Map<string, (req: CronRequest, res: CronResponse) => Promise<unknown>>([
    ["keepalive", createKeepaliveHandler(deps.keepalive)],
    ["usage-snapshot", createUsageSnapshotHandler(deps.usageSnapshot)],
  ]);

  return async function handler(req: CronRequest, res: CronResponse) {
    const job = cronJobFor(req);
    const run = job === undefined ? undefined : jobs.get(job);
    if (!run) return res.status(404).json({ error: "Not found" });
    return run(req, res);
  };
}
