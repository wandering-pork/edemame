import { createReportHandler, parseAccountRef, queryParam, type AdminReportDeps, type ParseResult } from "../adminReports";

export const ACTIVITY_DEFAULT_LIMIT = 50;
export const ACTIVITY_MAX_LIMIT = 200;

/**
 * GET /api/admin/activity[?limit=&before=<ISO time>&kind=firm|user&id=<uuid>]
 *   -> public.admin_activity(p_limit, p_before, p_kind, p_id), newest first.
 * `before` pages backwards (pass the last row's occurred_at). kind and id go together.
 */
export function createAdminActivityHandler(deps: AdminReportDeps = {}) {
  return createReportHandler(
    "admin_activity",
    (req): ParseResult<Record<string, unknown>> => {
      const limitRaw = queryParam(req, "limit");
      let limit = ACTIVITY_DEFAULT_LIMIT;
      if (limitRaw !== undefined && limitRaw !== "") {
        const n = Number(limitRaw);
        if (!Number.isInteger(n) || n < 1 || n > ACTIVITY_MAX_LIMIT) {
          return { ok: false, error: `limit must be a whole number from 1 to ${ACTIVITY_MAX_LIMIT}` };
        }
        limit = n;
      }

      const beforeRaw = queryParam(req, "before");
      let before: string | null = null;
      if (beforeRaw) {
        const t = Date.parse(beforeRaw);
        if (!Number.isFinite(t)) return { ok: false, error: "before must be an ISO date-time" };
        before = new Date(t).toISOString();
      }

      const kindRaw = queryParam(req, "kind");
      const idRaw = queryParam(req, "id");
      let kind: string | null = null;
      let id: string | null = null;
      if (kindRaw || idRaw) {
        const ref = parseAccountRef(kindRaw, idRaw);
        if (!ref.ok) return ref;
        kind = ref.value.kind;
        id = ref.value.id;
      }
      return { ok: true, value: { p_limit: limit, p_before: before, p_kind: kind, p_id: id } };
    },
    deps,
  );
}
