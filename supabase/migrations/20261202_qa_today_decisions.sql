-- STAGING Today tab decisions (2 Dec 2026). Used only by today-api-staging.
-- Applied to the Clean Check project. Not used by the live today-api function.
create table if not exists public.qa_today_decisions (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  day date not null,
  who text not null,
  role text not null check (role in ('manager', 'office')),
  item_key text not null,
  pattern text,
  type smallint,
  rank smallint,
  action text not null check (action in ('approve', 'edit', 'suggest', 'undo')),
  note text,
  test boolean not null default false
);
create index if not exists qa_today_decisions_day_who_idx on public.qa_today_decisions (day, who, at desc);
create index if not exists qa_today_decisions_day_key_idx on public.qa_today_decisions (day, item_key, at desc);
comment on table public.qa_today_decisions is 'STAGING Today tab: Approve/Edit/Suggest/Undo recorded so the Hub housekeeping manager AI can learn. Written only by today-api-staging (service role) after an office or manager login. No login codes stored. Nothing is sent to housekeepers or HomHero.';
alter table public.qa_today_decisions enable row level security;
revoke all on table public.qa_today_decisions from anon, authenticated, public;
grant select, insert, update, delete on table public.qa_today_decisions to service_role;
grant usage, select on sequence public.qa_today_decisions_id_seq to service_role;
