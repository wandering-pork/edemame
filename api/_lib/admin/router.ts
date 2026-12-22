// Dispatcher behind api/admin.ts: one Vercel function serving every
// /api/admin/* endpoint, to stay under the Hobby plan's 12-function limit (see
// api/_lib/routeParam.ts). Public URLs are unchanged:
//
//   POST /api/admin/login | logout            (no session needed)
//   GET  /api/admin/me | overview | accounts | account | ai-costs | alerts
//            | people | funnel | activity | engagement
//                                              (each runs requireAdmin() first)
//   GET|POST /api/admin/rules                  (the only one that writes; requireAdmin() first)
//
// Methods, auth checks, status codes, headers and the CSV export all live in
// the per-action handlers in this folder; an unknown action is a 404.
import { setAdminHeaders, type AdminRequest, type AdminResponse } from "../adminAuth";
import type { AdminReportDeps } from "../adminReports";
import { readRouteParam } from "../routeParam";
import { createAdminAccountHandler } from "./account";
import { createAdminAccountsHandler } from "./accounts";
import { createAdminActivityHandler } from "./activity";
import { createAdminAiCostsHandler } from "./aiCosts";
import { createAdminAlertsHandler } from "./alerts";
import { createAdminEngagementHandler } from "./engagement";
import { createAdminFunnelHandler } from "./funnel";
import { createAdminLoginHandler, type AdminLoginDeps } from "./login";
import { adminLogoutHandler } from "./logout";
import { createAdminMeHandler } from "./me";
import { createAdminOverviewHandler } from "./overview";
import { createAdminPeopleHandler } from "./people";
import { createAdminRulesHandler } from "./rules";

export const ADMIN_PREFIX = "/api/admin/";

export type AdminRouterDeps = AdminReportDeps & AdminLoginDeps;

export type AdminHandler = (req: AdminRequest, res: AdminResponse) => Promise<unknown>;

/** The action name for this request: req.query.action, else parsed from the URL. */
export function adminActionFor(req: AdminRequest): string | undefined {
  return readRouteParam(req, "action", ADMIN_PREFIX);
}

export function createAdminRouter(deps: AdminRouterDeps = {}) {
  const actions = new Map<string, AdminHandler>([
    ["login", createAdminLoginHandler(deps)],
    ["logout", adminLogoutHandler],
    ["me", createAdminMeHandler(deps)],
    ["overview", createAdminOverviewHandler(deps)],
    ["accounts", createAdminAccountsHandler(deps)],
    ["account", createAdminAccountHandler(deps)],
    ["ai-costs", createAdminAiCostsHandler(deps)],
    ["alerts", createAdminAlertsHandler(deps)],
    ["people", createAdminPeopleHandler(deps)],
    ["funnel", createAdminFunnelHandler(deps)],
    ["activity", createAdminActivityHandler(deps)],
    ["engagement", createAdminEngagementHandler(deps)],
    ["rules", createAdminRulesHandler(deps)],
  ]);

  return async function handler(req: AdminRequest, res: AdminResponse) {
    const action = adminActionFor(req);
    const run = action === undefined ? undefined : actions.get(action);
    if (!run) {
      setAdminHeaders(res);
      return res.status(404).json({ error: "Not found" });
    }
    return run(req, res);
  };
}
