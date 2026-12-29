-- FixCheck outbox delivery fields (29 Dec 2026). Additive if 20261229_fixcheck.sql was already applied.
-- Not applied until Ian approves. delivery_enabled stays false.
alter table public.fixcheck_jobs add column if not exists hh_job_id integer;
alter table public.fixcheck_jobs add column if not exists miss_key text;

alter table public.fixcheck_outbox add column if not exists claimed_at timestamptz;
alter table public.fixcheck_outbox add column if not exists claimed_by text;
alter table public.fixcheck_outbox add column if not exists sent_at timestamptz;
alter table public.fixcheck_outbox add column if not exists failed_at timestamptz;
alter table public.fixcheck_outbox add column if not exists last_error text;

alter table public.fixcheck_outbox drop constraint if exists fixcheck_outbox_status_check;
alter table public.fixcheck_outbox add constraint fixcheck_outbox_status_check
  check (status in ('queued', 'held', 'cancelled', 'claimed', 'sent', 'failed'));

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
