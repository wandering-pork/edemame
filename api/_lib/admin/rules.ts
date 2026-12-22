// GET  /api/admin/rules                       every rule change, drafts included
// POST /api/admin/rules { action, id?, ... }  save | publish | withdraw | delete
//
// The only admin endpoint that writes. It writes one platform-wide table
// (supabase/migrations/20261223000200_rule_updates.sql) and nothing that
// belongs to a firm. A published change can't be edited or deleted, only
// withdrawn: firms may already have added tasks because of it.
import { requireAdmin, type AdminRequest, type AdminResponse } from "../adminAuth";
import { parseIsoDate, type AdminReportDeps } from "../adminReports";
import { serviceRoleConfigured, serviceRoleRest } from "../firms";

const KINDS = ["fee", "threshold", "occupation_list", "evidence", "process", "form", "other"];
const APPLIES_TO = ["new_applications", "lodged_too", "unknown"];
const JURISDICTIONS = ["AU", "NZ"];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const LIMITS = { title: 200, summary: 4000, source_name: 200, source_url: 1000, quote: 4000, task_title: 200, task_description: 4000 } as const;

export interface RuleRow {
  title: string;
  summary: string;
  kind: string;
  subclasses: string[];
  jurisdiction: string;
  effective_on: string | null;
  applies_to: string;
  source_name: string;
  source_url: string;
  quote: string;
  task_title: string | null;
  task_description: string | null;
}

type Parsed = { ok: true; row: RuleRow } | { ok: false; error: string };

/** Checks a rule from the form. Only a title is needed to save a draft; publishing checks the rest. */
export function parseRule(input: unknown): Parsed {
  const r = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const text: Record<string, string> = {};
  for (const [key, max] of Object.entries(LIMITS)) {
    const v = r[key] ?? "";
    if (typeof v !== "string") return { ok: false, error: `${key} must be text` };
    if (v.trim().length > max) return { ok: false, error: `${key} is too long (at most ${max} characters)` };
    text[key] = v.trim();
  }
  if (!text.title) return { ok: false, error: "Add a title." };
  if (text.source_url && !isHttpsUrl(text.source_url)) return { ok: false, error: "The source link must start with https://" };
  if (!KINDS.includes(r.kind as string)) return { ok: false, error: "Choose the type of change." };
  if (!APPLIES_TO.includes(r.applies_to as string)) return { ok: false, error: "Choose who it applies to." };
  if (!JURISDICTIONS.includes(r.jurisdiction as string)) return { ok: false, error: "Choose Australia or New Zealand." };
  const subclasses = r.subclasses ?? [];
  if (!Array.isArray(subclasses) || subclasses.length > 30 || !subclasses.every((s) => typeof s === "string" && /^[A-Za-z0-9]{1,10}$/.test(s))) {
    return { ok: false, error: "Visas must be subclass numbers, like 500 or 482." };
  }
  const effective = r.effective_on || null;
  if (effective !== null && (typeof effective !== "string" || !parseIsoDate(effective))) return { ok: false, error: "The start date isn't a real date." };
  if (text.task_title && subclasses.length === 0) return { ok: false, error: "A task needs at least one visa, so Edamame knows which cases to offer it for." };
  return {
    ok: true,
    row: {
      title: text.title,
      summary: text.summary,
      kind: r.kind as string,
      subclasses: [...new Set(subclasses as string[])],
      jurisdiction: r.jurisdiction as string,
      effective_on: effective as string | null,
      applies_to: r.applies_to as string,
      source_name: text.source_name,
      source_url: text.source_url,
      quote: text.quote,
      task_title: text.task_title || null,
      task_description: text.task_title ? text.task_description || null : null,
    },
  };
}

function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

/** What still has to be filled in before a draft can be published. */
export function missingToPublish(r: Partial<RuleRow>): string[] {
  const has = (v: unknown) => typeof v === "string" && v.trim() !== "";
  return [
    !has(r.summary) && "a summary",
    !has(r.quote) && "a quote from the source",
    !has(r.source_name) && "the source's name",
    !has(r.source_url) && "a link to the source",
  ].filter((v): v is string => typeof v === "string");
}

function readBody(body: unknown): Record<string, unknown> {
  if (typeof body === "string") {
    try {
      return (JSON.parse(body) as Record<string, unknown>) ?? {};
    } catch {
      return {};
    }
  }
  return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
}

export function createAdminRulesHandler(deps: AdminReportDeps = {}) {
  const rest = deps.rest ?? serviceRoleRest;
  const configured = deps.serviceConfigured ?? serviceRoleConfigured;

  return async function handler(req: AdminRequest, res: AdminResponse) {
    if (!requireAdmin(req, res, deps)) return;
    if (req.method !== "GET" && req.method !== "POST") {
      res.setHeader("Allow", "GET, POST");
      return res.status(405).json({ error: "Method not allowed" });
    }
    if (!configured()) return res.status(503).json({ error: "SUPABASE_SERVICE_ROLE_KEY is not configured on the server", code: "no_service_role" });

    /** Runs the query and answers for it when it fails. Null means the response has been sent. */
    const query = async (path: string, opts?: Parameters<typeof rest>[1]): Promise<Record<string, unknown>[] | null> => {
      try {
        const response = await rest(path, opts);
        if (response.ok) return (await response.json()) as Record<string, unknown>[];
        const pg = (await response.json().catch(() => ({}))) as { code?: string; message?: string };
        console.error("admin rules:", response.status, pg.code, pg.message);
        if (pg.code === "42P01" || pg.code === "PGRST205") {
          res.status(503).json({ error: "Rule updates need a database update (20261223000200_rule_updates.sql).", code: "not_migrated" });
        } else {
          res.status(502).json({ error: "The database refused that. Nothing was changed.", code: pg.code });
        }
      } catch (err) {
        console.error("admin rules: query failed", err);
        res.status(502).json({ error: "Couldn't reach the database. Check the list before trying again." });
      }
      return null;
    };

    if (req.method === "GET") {
      const rows = await query("rule_changes?select=*&order=created_at.desc&limit=500");
      return rows && res.status(200).json({ data: rows });
    }

    const body = readBody(req.body);
    const now = new Date(deps.now ? deps.now() : Date.now()).toISOString();
    const back = { Prefer: "return=representation" };
    const id = body.id;
    if (id !== undefined && (typeof id !== "string" || !UUID_RE.test(id))) return res.status(400).json({ error: "id must be a UUID" });
    if (id === undefined && body.action !== "save") return res.status(400).json({ error: "id is required" });

    /** Changes the row only while it has the expected status, so two admins can't undo each other. */
    const change = async (status: string, method: "PATCH" | "DELETE", values: Record<string, unknown> | undefined, conflict: string) => {
      const rows = await query(`rule_changes?id=eq.${id}&status=eq.${status}`, { method, body: values, headers: back });
      if (!rows) return;
      if (rows.length === 0) return res.status(409).json({ error: conflict });
      return res.status(200).json({ data: method === "DELETE" ? null : rows[0] });
    };

    switch (body.action) {
      case "save": {
        const parsed = parseRule(body.rule);
        if (!parsed.ok) return res.status(400).json({ error: (parsed as { error: string }).error });
        if (id !== undefined) {
          return change("draft", "PATCH", { ...parsed.row, updated_at: now }, "This rule is no longer a draft, so it can't be edited. Withdraw it and write a new one.");
        }
        const rows = await query("rule_changes", { method: "POST", body: parsed.row, headers: back });
        return rows && res.status(200).json({ data: rows[0] });
      }
      case "publish": {
        const checkedBy = typeof body.checkedBy === "string" ? body.checkedBy.trim() : "";
        if (!checkedBy || checkedBy.length > 120) return res.status(400).json({ error: "Add the name of the person who checked it against the source." });
        const found = await query(`rule_changes?id=eq.${id}&select=*`);
        if (!found) return;
        if (found.length === 0) return res.status(404).json({ error: "No such rule" });
        const missing = missingToPublish(found[0] as Partial<RuleRow>);
        if (missing.length > 0) return res.status(400).json({ error: `Before publishing, add ${missing.join(", ")}.` });
        // Matching updated_at too: publish exactly what was checked, not an edit made in the meantime.
        const rows = await query(
          `rule_changes?id=eq.${id}&status=eq.draft&updated_at=eq.${encodeURIComponent(String(found[0].updated_at))}`,
          { method: "PATCH", body: { status: "published", checked_by: checkedBy, checked_at: now, published_at: now, updated_at: now }, headers: back },
        );
        if (!rows) return;
        if (rows.length === 0) return res.status(409).json({ error: "This rule was changed or already published. Reload and check it again." });
        return res.status(200).json({ data: rows[0] });
      }
      case "withdraw":
        return change("published", "PATCH", { status: "withdrawn", withdrawn_at: now, updated_at: now }, "Only a published rule can be withdrawn.");
      case "delete":
        return change("draft", "DELETE", undefined, "Only a draft can be deleted. Withdraw a published rule instead.");
      default:
        return res.status(400).json({ error: "Unknown action" });
    }
  };
}
