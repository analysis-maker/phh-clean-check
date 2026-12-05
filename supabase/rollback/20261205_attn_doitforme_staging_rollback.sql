-- Rollback for 20261205_attn_doitforme_staging.sql. Only staging functions use these tables.
-- First point staging/office.html back at attn-api / attn-auto (git revert of the PR), then:
drop table if exists public.qa_attn_plans;
drop table if exists public.qa_attn_states;
drop table if exists public.qa_maint_job_drafts;
-- Functions: delete attn-api-staging and attn-auto-staging in the Supabase dashboard (Edge Functions), and redeploy
-- today-api-staging from tools/functions/today-api-staging/index.v11.rollback.ts.
-- Test rows from the 5 Dec staging run: delete from qa_today_log where test and pattern in ('attn_plan') or action like 'plan_%';
