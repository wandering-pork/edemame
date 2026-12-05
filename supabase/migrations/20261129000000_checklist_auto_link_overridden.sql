-- Document Checklist: manual unlink override and hand-made links.
--
-- `checklist_items.auto_link_overridden` — set when the agent unlinks a file
-- from a checklist item by hand. Auto-link then skips that item (it would
-- otherwise link the same file straight back) until Refresh or Re-generate.
--
-- `checklist_items.linked_manually` — set when the agent links a file
-- themselves (drag-and-link, "Search for a match"). Auto-link keeps that link
-- even when the file's Document Type differs from the item's, and only
-- releases it when the file is deleted.
--
-- Both nullable: older rows have none, which the app reads as false.
-- Additive and idempotent. Apply BEFORE deploying the frontend that writes
-- them, or PostgREST rejects every checklist save.

alter table checklist_items add column if not exists auto_link_overridden boolean;
alter table checklist_items add column if not exists linked_manually boolean;
