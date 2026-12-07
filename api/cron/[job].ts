// GET /api/cron/{keepalive,usage-snapshot} (and the legacy /api/keepalive, via a
// vercel.json rewrite). One function for every cron job (Vercel Hobby plan: max
// 12 functions); the handlers and dispatch live in api/_lib/cron/.
import { createCronRouter } from "../_lib/cron/router";

export default createCronRouter();
