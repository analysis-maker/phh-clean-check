-- Clean Check (rxhpnowszmetjxbwylil): "Do this for me" upgrades, STAGING tables (5 Dec 2026).
-- Additive only. Used only by attn-auto-staging / attn-api-staging. Service role only (RLS on, no policies, no anon/auth grants).
-- Rollback: supabase/rollback/20261205_attn_doitforme_staging_rollback.sql
create table if not exists public.qa_attn_plans (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  staff_name text not null,
  days int,
  items jsonb not null default '[]'::jsonb,   -- [{res, keys, action, reason, fp, types}] (no notes, no guest data)
  summary jsonb,
  used_at timestamptz,
  applied jsonb,                               -- {closed:[res], unticked:[res], rejected:[{res, why}], dry}
  test boolean not null default false
);
create index if not exists qa_attn_plans_created on public.qa_attn_plans (created_at desc);

create table if not exists public.qa_attn_states (
  id bigint generated always as identity primary key,
  res text not null,
  keys text[] not null default '{}',
  state text not null check (state in ('with_cst', 'waiting_hk')),
  set_by text,
  set_at timestamptz not null default now(),
  reopen_at timestamptz not null,
  cleared_at timestamptz,
  cleared_by text,
  test boolean not null default false
);
create index if not exists qa_attn_states_open on public.qa_attn_states (res) where cleared_at is null;

create table if not exists public.qa_maint_job_drafts (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  res text,
  property_id text,
  property_name text,
  source text not null default 'manual' check (source in ('attn_ai', 'attn_note', 'mould', 'helpscout', 'manual')),
  summary text not null,                       -- redacted (no codes, phones, guest names)
  dup_job_ids text[] not null default '{}',    -- open HomHero jobs at the property when drafted (qa_maint_jobs mirror)
  status text not null default 'awaiting_angus' check (status in ('awaiting_angus', 'confirmed', 'dismissed')),
  created_by text,
  decided_by text,
  decided_at timestamptz,
  homhero_job_id text,                         -- only set once a HomHero write is approved for live (not on staging)
  test boolean not null default false
);
create index if not exists qa_maint_job_drafts_open on public.qa_maint_job_drafts (status, created_at desc);

alter table public.qa_attn_plans enable row level security;
alter table public.qa_attn_states enable row level security;
alter table public.qa_maint_job_drafts enable row level security;
revoke all on public.qa_attn_plans, public.qa_attn_states, public.qa_maint_job_drafts from anon, authenticated;
comment on table public.qa_attn_plans is 'Do this for me plans (staging, 5 Dec 2026). Server-side record of what each plan marked closable, with a fingerprint per card and a 30 min expiry.';
comment on table public.qa_attn_states is 'Needs attention parked states: with_cst / waiting_hk, reopen after reopen_at (staging, 5 Dec 2026).';
comment on table public.qa_maint_job_drafts is 'Maintenance job drafts for Angus to confirm (staging, 5 Dec 2026). Nothing is written to HomHero from here.';
