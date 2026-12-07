import { createReportHandler, parseAccountRef, queryParam, type AdminReportDeps, type ParseResult } from "../adminReports";

export const ACTIVITY_DEFAULT_LIMIT = 50;
export const ACTIVITY_MAX_LIMIT = 200;

/**
 * GET /api/admin/activity[?limit=&before=<ISO time>&before_id=<event id>&kind=firm|user&id=<uuid>]
 *   -> public.admin_activity(p_limit, p_before, p_before_id, p_kind, p_id), newest first.
 * `before` + `before_id` page backwards (pass the last row's occurred_at and event_id, as
 * returned). kind and id go together.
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

      // Passed through as given (not reparsed): JavaScript dates stop at milliseconds, the
      // database keeps microseconds, and rounding would skip rows at the page boundary.
      const beforeRaw = queryParam(req, "before");
      let before: string | null = null;
      if (beforeRaw) {
        if (beforeRaw.length > 40 || !Number.isFinite(Date.parse(beforeRaw))) {
          return { ok: false, error: "before must be an ISO date-time" };
        }
        before = beforeRaw;
      }
      const beforeIdRaw = queryParam(req, "before_id");
      let beforeId: string | null = null;
      if (beforeIdRaw) {
        if (!before) return { ok: false, error: "before_id needs before" };
        if (beforeIdRaw.length > 200) return { ok: false, error: "before_id is too long" };
        beforeId = beforeIdRaw;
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
      return { ok: true, value: { p_limit: limit, p_before: before, p_before_id: beforeId, p_kind: kind, p_id: id } };
    },
    deps,
  );
}
