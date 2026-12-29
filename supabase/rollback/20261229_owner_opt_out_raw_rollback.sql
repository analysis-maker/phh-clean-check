-- Undo 20261229_owner_opt_out_raw.sql. Drops the raw/note columns only.
-- Does not rewrite maint_opt_out. Apply only if Ian asks to undo.
alter table public.qa_owner_contacts
  drop column if exists maint_opt_out_note,
  drop column if exists maint_opt_out_raw;
