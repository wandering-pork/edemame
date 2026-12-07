import { createReportHandler, parseIsoDate, queryParam, type AdminReportDeps, type ParseResult } from "../adminReports";

/**
 * GET /api/admin/funnel[?from=YYYY-MM-DD&to=YYYY-MM-DD] -> public.admin_funnel(p_from, p_to).
 * The cohort is everyone who signed up in the range; no range means everyone.
 */
export function createAdminFunnelHandler(deps: AdminReportDeps = {}) {
  return createReportHandler(
    "admin_funnel",
    (req): ParseResult<Record<string, unknown>> => {
      const fromRaw = queryParam(req, "from");
      const toRaw = queryParam(req, "to");
      const from = fromRaw ? parseIsoDate(fromRaw) : null;
      const to = toRaw ? parseIsoDate(toRaw) : null;
      if (fromRaw && !from) return { ok: false, error: "from must be a date like YYYY-MM-DD" };
      if (toRaw && !to) return { ok: false, error: "to must be a date like YYYY-MM-DD" };
      if (from && to && from > to) return { ok: false, error: "from must be on or before to" };
      return { ok: true, value: { p_from: from, p_to: to } };
    },
    deps,
  );
}
