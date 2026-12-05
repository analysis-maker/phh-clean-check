-- Clean Check (5 Dec 2026, Ian): master role + per-code lockout.
-- 1) master_staff (qa_app_config): staff names that get EVERY Clean Check feature. Lives in the database, not the codes sheet,
--    so the hourly codes-sheet regeneration can't remove it. 2) public.qa_attn_perms: one place that says what a login may do.
-- 3) qa_login_fails.code_hash: HMAC of a wrong code (never the code) so the lockout counts per code.
-- Rollback: supabase/rollback/20261205_master_perms_lockout_rollback.sql
alter table public.qa_login_fails add column if not exists code_hash text;
create index if not exists qa_login_fails_code on public.qa_login_fails (code_hash, at) where code_hash is not null;
create index if not exists qa_login_fails_ip on public.qa_login_fails (ip, source, at);

insert into public.qa_app_config (key, value, note, updated_by, updated_at)
select 'master_staff', coalesce(jsonb_agg(staff_name), '[]'::jsonb),
       'Master logins: every Clean Check feature, now and future (Ian, 5 Dec 2026). Staff names, never codes.', 'PHH Hub Bot', now()
from public.qa_staff_codes where staff_name ilike 'Ian McDermott%' and active and admin
on conflict (key) do update set value = excluded.value, note = excluded.note, updated_by = excluded.updated_by, updated_at = now();

create or replace function public.qa_attn_perms(p_staff_name text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare s record; m jsonb; is_master boolean; is_test boolean; is_bella boolean; is_maint boolean; a text[] := '{}';
begin
  select staff_name, view, admin into s from qa_staff_codes where staff_name = p_staff_name and active order by admin desc nulls last limit 1;
  if s.staff_name is null then return jsonb_build_object('ok', false, 'allowed', '[]'::jsonb); end if;
  select value into m from qa_app_config where key = 'master_staff';
  is_master := coalesce(jsonb_typeof(m) = 'array' and m ? s.staff_name, false);
  is_test := s.staff_name ~* '^test'; is_bella := s.staff_name ~* '^bella\M'; is_maint := coalesce(s.view, 'office') = 'maintenance';
  if is_master or not is_maint then a := a || array['send_to_cst', 'with_cst', 'waiting_hk', 'back_to_list', 'undo', 'raise_maint', 'b2b']; end if;
  if is_master or coalesce(s.admin, false) or is_bella or is_test then a := a || array['do_this_for_me', 'close', 'ai_wrong']; end if;
  if is_master or is_maint or coalesce(s.admin, false) or is_test then a := a || array['maint_list', 'maint_confirm', 'maint_dismiss']; end if;
  if is_master or (coalesce(s.admin, false) and not is_maint) then a := a || array['today']; end if;
  return jsonb_build_object('ok', true, 'master', is_master, 'admin', coalesce(s.admin, false), 'view', coalesce(s.view, 'office'), 'allowed', to_jsonb(a));
end $$;
revoke all on function public.qa_attn_perms(text) from public, anon, authenticated;
grant execute on function public.qa_attn_perms(text) to service_role;
comment on function public.qa_attn_perms(text) is 'Clean Check permissions per login (5 Dec 2026). master_staff gets everything. Used by attn-auto.';
