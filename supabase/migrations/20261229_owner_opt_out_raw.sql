-- Clean Check (29 Dec 2026, Ian for Craig Reid / FixCheck): keep the raw Maintenance Opt Out
-- cell from the PHH Database sheet, plus any condition note. The boolean maint_opt_out stays
-- the dashboard flag. Staging function maint-extras-staging writes these columns after this
-- migration is applied. Do not apply until Ian approves a live change.
-- Rollback: supabase/rollback/20261229_owner_opt_out_raw_rollback.sql

alter table public.qa_owner_contacts
  add column if not exists maint_opt_out_raw text,
  add column if not exists maint_opt_out_note text;

comment on column public.qa_owner_contacts.maint_opt_out is
  'Owner opted out of PHH maintenance. true = Yes (including annotated Yes cells). false = No. null = blank or unrecognised; FixCheck treats null as Needs review.';
comment on column public.qa_owner_contacts.maint_opt_out_raw is
  'Raw Maintenance Opt Out cell from the PHH Database sheet, as synced.';
comment on column public.qa_owner_contacts.maint_opt_out_note is
  'Condition or leftover text after a Yes/No prefix, e.g. Call Wayne Parrot for electrical issues.';
