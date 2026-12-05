-- Rollback: first redeploy attn-api v2 / attn-auto v5 / today-api v5 from tools/functions/*/index.v{2,5}.rollback.ts, then:
drop function if exists public.qa_attn_perms(text);
delete from public.qa_app_config where key = 'master_staff';
drop index if exists public.qa_login_fails_code;
drop index if exists public.qa_login_fails_ip;
alter table public.qa_login_fails drop column if exists code_hash;
