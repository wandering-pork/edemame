-- Document Checklist: manual unlink override.
--
-- `checklist_items.auto_link_overridden` — set when the agent unlinks a file
-- from a checklist item by hand. Auto-link then skips that item (it would
-- otherwise link the same file straight back) until the checklist is
-- regenerated. Nullable: older rows have none, which the app reads as false.
--
-- Additive only. Apply BEFORE deploying the frontend that writes it, or
-- PostgREST rejects every checklist save.

alter table checklist_items add column if not exists auto_link_overridden boolean;
