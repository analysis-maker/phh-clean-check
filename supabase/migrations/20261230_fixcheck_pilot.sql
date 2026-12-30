-- FixCheck pilot controls (30 Dec 2026). Additive. Staging tables only.
-- Apply only after Ian approves. Does not send email or Slack.
-- Rollback: supabase/rollback/20261230_fixcheck_pilot_rollback.sql
-- Preserves existing rows. New columns are nullable or have defaults.

alter table public.fixcheck_jobs add column if not exists priority text;
alter table public.fixcheck_jobs add column if not exists broadcast_at timestamptz;
alter table public.fixcheck_jobs add column if not exists unclaimed_alert_key text;
alter table public.fixcheck_jobs add column if not exists proposed_due_end timestamptz;
alter table public.fixcheck_jobs add column if not exists proposed_due_by text;
alter table public.fixcheck_jobs add column if not exists proposed_due_note text;
alter table public.fixcheck_jobs add column if not exists closed_reason text;
alter table public.fixcheck_jobs add column if not exists closed_by text;
alter table public.fixcheck_jobs add column if not exists closed_at timestamptz;
alter table public.fixcheck_jobs add column if not exists window_short boolean not null default false;
alter table public.fixcheck_jobs add column if not exists next_checkin_at timestamptz;
alter table public.fixcheck_jobs add column if not exists guest_approval_note text;
alter table public.fixcheck_jobs add column if not exists missed_by uuid references public.fixcheck_contractors(id);
alter table public.fixcheck_jobs add column if not exists reopen_count int not null default 0;

alter table public.fixcheck_jobs drop constraint if exists fixcheck_jobs_priority_check;
alter table public.fixcheck_jobs add constraint fixcheck_jobs_priority_check
  check (priority is null or priority in ('urgent', 'high', 'normal', 'low'));

update public.fixcheck_jobs
   set priority = case when due_mode = 'urgent' then 'urgent' else 'normal' end
 where priority is null;

create index if not exists fixcheck_jobs_property_open
  on public.fixcheck_jobs (property_key, status);

insert into public.fixcheck_settings (key, value, note, updated_by)
values
  ('broadcast_approver_names', '[]'::jsonb, 'Staff names allowed to approve real broadcasts, change approval, edit, reassign, approve deadlines, and close real jobs. Empty fails closed for real jobs. Set at deploy from qa_staff_codes.staff_name. Do not commit names.', 'FixCheck'),
  ('unclaimed_alert_urgent_minutes', '30'::jsonb, 'Minutes a urgent broadcast may sit unclaimed before one dashboard and outbox alert.', 'FixCheck'),
  ('unclaimed_alert_minutes', '240'::jsonb, 'Minutes a non-urgent broadcast may sit unclaimed before one dashboard and outbox alert.', 'FixCheck'),
  ('window_short_minutes', '60'::jsonb, 'Attendance windows shorter than this many minutes are flagged as unworkably short.', 'FixCheck'),
  ('unclaimed_alert_to', 'null'::jsonb, 'Optional email for unclaimed-job alerts. Null keeps the outbox row queued with no recipient. Delivery stays off.', 'FixCheck')
on conflict (key) do nothing;

comment on column public.fixcheck_jobs.guest_approval_note is 'Who gave guest permission for an urgent job, and how. Staff only.';
comment on column public.fixcheck_jobs.missed_by is 'Contractor who missed the last due window. Excluded from the next offer round.';
