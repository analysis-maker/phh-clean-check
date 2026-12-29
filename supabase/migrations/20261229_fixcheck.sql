-- FixCheck (29 Dec 2026, Ian McDermott for Craig Reid). STAGING tables only until Ian approves go-live.
-- Server-only: RLS on, no policies, anon/authenticated revoked. Edge function fixcheck-api uses the service role.
-- Does not send email or Slack. Outbox rows stay queued until a later n8n delivery workflow is approved.
-- Rollback: supabase/rollback/20261229_fixcheck_rollback.sql
-- Do not apply this migration until Ian says so.

create table if not exists public.fixcheck_settings (
  key text primary key,
  value jsonb not null,
  note text,
  updated_by text,
  updated_at timestamptz not null default now()
);

insert into public.fixcheck_settings (key, value, note, updated_by)
values
  ('broadcast_requires_approval', 'true'::jsonb, 'Pilot: Angus approves each broadcast before outbox rows are queued. Default on.', 'FixCheck'),
  ('delivery_enabled', 'false'::jsonb, 'Outbox delivery stays off. n8n must not send until Ian approves.', 'FixCheck'),
  ('slack_channel', 'null'::jsonb, 'Slack channel undecided. Both maintenance channels are archived.', 'FixCheck'),
  ('invoice_email', '"phh@scans.homhero.com.au"'::jsonb, 'Invoice outbox recipient. Not sent from FixCheck.', 'FixCheck')
on conflict (key) do nothing;

create table if not exists public.fixcheck_properties (
  property_key text primary key,
  property_id text,
  property_name text not null,
  suburb text,
  address text,
  area text,
  rules jsonb not null default '{}'::jsonb,
  test boolean not null default false,
  snapshot_at timestamptz not null default now()
);
create index if not exists fixcheck_properties_id on public.fixcheck_properties (property_id);
create index if not exists fixcheck_properties_suburb on public.fixcheck_properties (suburb);

create table if not exists public.fixcheck_contractors (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  email text,
  phone text,
  trades text[] not null default '{}',
  trades_raw text[] not null default '{}',
  areas text[] not null default '{}',
  exclude_areas text[] not null default '{}',
  active boolean not null default true,
  strike_count int not null default 0,
  test boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists fixcheck_contractors_active on public.fixcheck_contractors (active) where active;

create table if not exists public.fixcheck_tradie_codes (
  code text primary key,
  contractor_id uuid not null references public.fixcheck_contractors(id),
  tradie_name text not null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);

create sequence if not exists public.fixcheck_job_ref_seq;

create table if not exists public.fixcheck_jobs (
  id uuid primary key default gen_random_uuid(),
  ref text not null unique default ('FC-' || lpad(nextval('public.fixcheck_job_ref_seq')::text, 5, '0')),
  source text not null check (source in ('hk', 'staff', 'intake')),
  source_key text unique,
  hh_job_id integer,
  miss_key text,
  property_key text,
  property_id text,
  property_name text not null,
  suburb text,
  issue_text text not null,
  photos jsonb not null default '[]'::jsonb,
  trade text,
  trade_confidence numeric,
  location_confidence numeric,
  due_mode text check (due_mode in ('urgent', 'occupied', 'vacant')),
  due_start timestamptz,
  due_end timestamptz,
  guest_approval boolean not null default false,
  guest_approval_by text,
  guest_approval_at timestamptz,
  status text not null check (status in (
    'needs_review', 'broadcast_pending', 'broadcast', 'assigned', 'awaiting_parts',
    'overdue', 'reopened', 'completed', 'opted_out', 'closed'
  )),
  opt_out_state text check (opt_out_state in ('opted_out', 'review', 'clear')),
  opt_out_kind text check (opt_out_kind in ('yes', 'no', 'conditional', 'unknown')),
  opt_out_raw text,
  opt_out_note text,
  opt_out_hub_raw text,
  opt_out_conflict boolean not null default false,
  opt_out_exceptions jsonb not null default '[]'::jsonb,
  owner_email text,
  owner_email_confirmed boolean not null default false,
  owner_email_confirmed_by text,
  owner_email_confirmed_at timestamptz,
  review_reason text,
  claimed_by uuid references public.fixcheck_contractors(id),
  claimed_at timestamptz,
  parts_note text,
  completed_at timestamptz,
  completed_note text,
  test boolean not null default false,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists fixcheck_jobs_status on public.fixcheck_jobs (status, due_end);
create index if not exists fixcheck_jobs_claimed on public.fixcheck_jobs (claimed_by) where claimed_by is not null;
create index if not exists fixcheck_jobs_test on public.fixcheck_jobs (test, created_at desc);

create table if not exists public.fixcheck_offers (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.fixcheck_jobs(id) on delete cascade,
  contractor_id uuid not null references public.fixcheck_contractors(id),
  status text not null default 'offered' check (status in ('offered', 'accepted', 'lost', 'expired', 'released')),
  offered_at timestamptz not null default now(),
  unique (job_id, contractor_id)
);
create index if not exists fixcheck_offers_contractor on public.fixcheck_offers (contractor_id, status);

create table if not exists public.fixcheck_claims (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.fixcheck_jobs(id) on delete cascade,
  contractor_id uuid not null references public.fixcheck_contractors(id),
  claimed_at timestamptz not null default now(),
  released_at timestamptz,
  parts_needed boolean not null default false,
  parts_note text
);
create unique index if not exists fixcheck_claims_one_open
  on public.fixcheck_claims (job_id) where released_at is null;

create table if not exists public.fixcheck_attachments (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.fixcheck_jobs(id) on delete cascade,
  kind text not null check (kind in ('issue', 'completion')),
  path text not null,
  content_type text,
  uploaded_by text,
  uploaded_at timestamptz not null default now()
);
create index if not exists fixcheck_attachments_job on public.fixcheck_attachments (job_id, kind);

create table if not exists public.fixcheck_invoices (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.fixcheck_jobs(id) on delete cascade,
  path text not null,
  uploaded_by text,
  uploaded_at timestamptz not null default now(),
  outbox_id uuid
);

create table if not exists public.fixcheck_outbox (
  id uuid primary key default gen_random_uuid(),
  idempotency_key text not null unique,
  channel text not null check (channel in ('email', 'slack')),
  kind text not null,
  to_addr text,
  subject text,
  body text,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'queued' check (status in ('queued', 'held', 'cancelled', 'claimed', 'sent', 'failed')),
  job_id uuid references public.fixcheck_jobs(id) on delete set null,
  test boolean not null default false,
  created_at timestamptz not null default now(),
  claimed_at timestamptz,
  claimed_by text,
  sent_at timestamptz,
  failed_at timestamptz,
  last_error text
);
create index if not exists fixcheck_outbox_status on public.fixcheck_outbox (status, created_at);

create table if not exists public.fixcheck_audit (
  id bigint generated always as identity primary key,
  job_id uuid references public.fixcheck_jobs(id) on delete set null,
  at timestamptz not null default now(),
  actor text,
  action text not null,
  detail jsonb not null default '{}'::jsonb
);
create index if not exists fixcheck_audit_job on public.fixcheck_audit (job_id, at desc);

-- First accept wins. The UPDATE is the lock: only a broadcast job with no claim can move.
create or replace function public.fixcheck_claim_job(
  p_job uuid,
  p_contractor uuid,
  p_parts boolean,
  p_note text
) returns public.fixcheck_jobs
language plpgsql
security invoker
set search_path = public
as $$
declare
  j public.fixcheck_jobs;
begin
  update public.fixcheck_jobs
     set status = case when p_parts then 'awaiting_parts' else 'assigned' end,
         claimed_by = p_contractor,
         claimed_at = now(),
         parts_note = nullif(trim(coalesce(p_note, '')), ''),
         updated_at = now()
   where id = p_job
     and status = 'broadcast'
     and claimed_by is null
  returning * into j;

  if j.id is null then
    raise exception 'already_claimed' using errcode = 'P0001';
  end if;

  insert into public.fixcheck_claims (job_id, contractor_id, parts_needed, parts_note)
  values (p_job, p_contractor, coalesce(p_parts, false), nullif(trim(coalesce(p_note, '')), ''));

  update public.fixcheck_offers
     set status = case when contractor_id = p_contractor then 'accepted' else 'lost' end
   where job_id = p_job and status = 'offered';

  return j;
end
$$;

revoke all on function public.fixcheck_claim_job(uuid, uuid, boolean, text) from public, anon, authenticated;
grant execute on function public.fixcheck_claim_job(uuid, uuid, boolean, text) to service_role;

create or replace function public.fixcheck_outbox_claim(p_limit int, p_allow_slack boolean)
returns setof public.fixcheck_outbox
language plpgsql
security invoker
set search_path = public
as $$
begin
  return query
  with picked as (
    select id from public.fixcheck_outbox
     where status = 'queued'
       and test = false
       and (channel <> 'slack' or p_allow_slack)
     order by created_at
     limit greatest(1, least(coalesce(p_limit, 20), 100))
     for update skip locked
  )
  update public.fixcheck_outbox o
     set status = 'claimed', claimed_at = now(), claimed_by = 'n8n'
    from picked
   where o.id = picked.id
     and o.status = 'queued'
  returning o.*;
end
$$;
revoke all on function public.fixcheck_outbox_claim(int, boolean) from public, anon, authenticated;
grant execute on function public.fixcheck_outbox_claim(int, boolean) to service_role;

do $$
declare t text;
begin
  foreach t in array array[
    'fixcheck_settings', 'fixcheck_properties', 'fixcheck_contractors', 'fixcheck_tradie_codes',
    'fixcheck_jobs', 'fixcheck_offers', 'fixcheck_claims', 'fixcheck_attachments',
    'fixcheck_invoices', 'fixcheck_outbox', 'fixcheck_audit'
  ]
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated, public', t);
    execute format('grant select, insert, update, delete on table public.%I to service_role', t);
  end loop;
end $$;

grant usage, select on sequence public.fixcheck_job_ref_seq to service_role;
grant usage, select on sequence public.fixcheck_audit_id_seq to service_role;

comment on table public.fixcheck_jobs is 'FixCheck jobs (staging, 29 Dec 2026). Service role only. HomHero is not written. Access codes are not stored on the job.';
comment on table public.fixcheck_outbox is 'FixCheck outbox. Rows are queued only. Nothing is emailed or posted to Slack from this table until Ian approves n8n delivery.';
comment on function public.fixcheck_claim_job(uuid, uuid, boolean, text) is 'Atomic first-to-accept claim. Raises already_claimed if another tradie won.';
