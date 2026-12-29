-- Undo 20261229_fixcheck.sql. Apply only if Ian asks to remove FixCheck tables.
drop function if exists public.fixcheck_outbox_claim(int, boolean);
drop function if exists public.fixcheck_claim_job(uuid, uuid, boolean, text);
drop table if exists public.fixcheck_audit;
drop table if exists public.fixcheck_outbox;
drop table if exists public.fixcheck_invoices;
drop table if exists public.fixcheck_attachments;
drop table if exists public.fixcheck_claims;
drop table if exists public.fixcheck_offers;
drop table if exists public.fixcheck_jobs;
drop table if exists public.fixcheck_tradie_codes;
drop table if exists public.fixcheck_contractors;
drop table if exists public.fixcheck_properties;
drop table if exists public.fixcheck_settings;
drop sequence if exists public.fixcheck_job_ref_seq;
