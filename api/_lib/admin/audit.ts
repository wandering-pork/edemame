import type { serviceRoleRest as Rest } from "../firms";
import { serviceRoleRest } from "../firms";

export interface AuditEntry {
  admin_email: string;
  action: string;
  target?: string | null;
}

/**
 * One row in admin_audit_log (20261224000000_two_step_sign_in.sql): who opened or changed what.
 * Never throws; a failed write is logged and the request carries on.
 */
export async function auditAdmin(entry: AuditEntry, deps: { rest?: typeof Rest } = {}): Promise<void> {
  try {
    const res = await (deps.rest ?? serviceRoleRest)("admin_audit_log", { method: "POST", body: entry, headers: { Prefer: "return=minimal" } });
    if (!res.ok) console.error("admin audit: write failed:", res.status);
  } catch (error) {
    console.error("admin audit: write failed:", error instanceof Error ? error.message : String(error));
  }
}
