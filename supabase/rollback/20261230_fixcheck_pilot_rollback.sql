-- Undo 20261230_fixcheck_pilot.sql. Apply only if Ian asks.
-- Drops the pilot columns and settings added by that migration. Existing job rows stay.

delete from public.fixcheck_settings
 where key in (
   'broadcast_approver_names',
   'unclaimed_alert_urgent_minutes',
   'unclaimed_alert_minutes',
   'window_short_minutes',
   'unclaimed_alert_to'
 );

drop index if exists public.fixcheck_jobs_property_open;

alter table public.fixcheck_jobs drop constraint if exists fixcheck_jobs_priority_check;
alter table public.fixcheck_jobs drop column if exists priority;
alter table public.fixcheck_jobs drop column if exists broadcast_at;
alter table public.fixcheck_jobs drop column if exists unclaimed_alert_key;
alter table public.fixcheck_jobs drop column if exists proposed_due_end;
alter table public.fixcheck_jobs drop column if exists proposed_due_by;
alter table public.fixcheck_jobs drop column if exists proposed_due_note;
alter table public.fixcheck_jobs drop column if exists closed_reason;
alter table public.fixcheck_jobs drop column if exists closed_by;
alter table public.fixcheck_jobs drop column if exists closed_at;
alter table public.fixcheck_jobs drop column if exists window_short;
alter table public.fixcheck_jobs drop column if exists next_checkin_at;
alter table public.fixcheck_jobs drop column if exists guest_approval_note;
alter table public.fixcheck_jobs drop column if exists missed_by;
alter table public.fixcheck_jobs drop column if exists reopen_count;
