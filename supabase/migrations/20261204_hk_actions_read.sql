-- Clean Check (rxhpnowszmetjxbwylil): hk_actions_read (4 Dec 2026, Ian approved "1: yes").
-- Read-only feed of office actions for the Hub housekeeping manager AI. One row per action.
-- Never returns message bodies, notes, drafts, key/lockbox codes, guest names, addresses, booking refs or free text.
create or replace function public.hk_actions_read(p_key text, p_since timestamptz default null)
returns table (source_table text, row_id text, at timestamptz, staff text, kind text, action text,
               edited boolean, feedback_type text, note_class text)
language plpgsql stable security definer
set search_path = public, extensions
as $$
declare s timestamptz := coalesce(p_since, now() - interval '30 days');
begin
  perform public.hk_daily_read(p_key, null, 1);  -- raises 'forbidden' unless the HK read key is right (same as hk_extra_read)
  if s < now() - interval '400 days' then s := now() - interval '400 days'; end if;
  return query
  with a as (
    -- Housekeeper feedback: sent (unchanged or edited) or dismissed
    select 'qa_hk_feedback'::text st, f.id::text rid, coalesce(f.sent_at, f.created_at) t, f.sent_by who,
           lower(regexp_replace(coalesce(f.source, 'unknown'), '[^A-Za-z]+', '_', 'g')) k, f.status act,
           case when f.status = 'sent' then coalesce(btrim(f.sent_text), '') is distinct from coalesce(btrim(f.draft), '') else false end ed,
           left(f.feedback_type, 40) ft, coalesce(f.channel, 'none') nc
    from qa_hk_feedback f where f.status in ('sent', 'dismissed') and not coalesce(f.test, false)
    union all
    -- Needs attention handled (key is hashed: it contains the booking ref)
    select 'qa_attn_done', md5(d.key), coalesce(d.handled_at, d.created_at),
           case when d.note ilike 'Auto:%' then 'Auto' else d.handled_by end,
           coalesce(d.kind, split_part(d.key, ':', 1)), 'handled', null::boolean, null::text,
           case when d.note ilike 'Auto:%' then 'auto'
                when d.note ilike 'Checked in the dashboard, AI was right%' then 'checked_ai_right'
                when d.note ilike 'Checked in the dashboard, AI was wrong%' then 'checked_ai_wrong'
                when d.note ilike 'Checked in the dashboard%' then 'checked_dashboard'
                when d.note ilike 'Sent to CST%' then 'sent_cst'
                when d.note ilike 'Supplies only%' then 'supplies_only'
                when d.note ilike 'Informational only%' then 'informational_only'
                when coalesce(btrim(d.note), '') = '' then 'empty' else 'free_text' end
    from qa_attn_done d
    union all
    -- Sent to CST (Help Scout)
    select 'qa_attn_cst', c.id::text, c.created_at, c.sent_by, coalesce(split_part(c.keys[1], ':', 1), 'unknown'),
           case when c.cancelled_at is not null then 'cancelled' else 'sent_to_cst' end, null::boolean, null::text,
           case when coalesce(btrim(c.note), '') = '' then 'empty' else 'free_text' end
    from qa_attn_cst c
    union all
    -- AI right / wrong
    select 'qa_ai_check_log', l.id::text, l.checked_at, l.checked_by, 'ai',
           case when l.agree is true then 'ai_right' when l.agree is false then 'ai_wrong' else 'checked' end, null::boolean, null::text,
           case when coalesce(btrim(l.note), '') = '' then 'empty' else 'free_text' end
    from qa_ai_check_log l
    union all
    -- Extras (spring cleans, drains, ...): office decision or housekeeper submission
    select 'qa_extras', e.id::text, coalesce(e.decided_at, e.submitted_at, e.created_at), e.decided_by,
           lower(regexp_replace(coalesce(e.extra_type, 'unknown'), '[^A-Za-z]+', '_', 'g')), e.status, null::boolean, null::text,
           case when coalesce(btrim(e.office_note), '') = '' then 'empty' else 'free_text' end
    from qa_extras e
    union all
    -- Messages to housekeepers (counts only, never the text)
    select 'qa_msgs', m.id::text, coalesce(m.sent_at, m.created_at), m.created_by, coalesce(m.audience, 'unknown'), coalesce(m.status, 'unknown'),
           null::boolean, null::text, coalesce(m.channel, 'none')
    from qa_msgs m where not coalesce(m.test, false)
    union all
    -- Today tab log (not 'shown')
    select 'qa_today_log', g.id::text, g.at, g.who, coalesce(g.pattern, 't' || g.type::text, 'unknown'), g.action, null::boolean, null::text,
           case when coalesce(btrim(g.reason), '') = '' then 'empty' else 'free_text' end
    from qa_today_log g where g.action <> 'shown' and not coalesce(g.test, false)
    union all
    -- Today tab decisions
    select 'qa_today_decisions', x.id::text, x.at, x.who, coalesce(x.pattern, 't' || x.type::text, 'unknown'), x.action,
           x.action = 'edit', null::text, case when coalesce(btrim(x.note), '') = '' then 'empty' else 'free_text' end
    from qa_today_decisions x where not coalesce(x.test, false)
  )
  select a.st, a.rid, a.t,
         case when a.who is null or btrim(a.who) = '' then null else left(initcap(split_part(btrim(a.who), ' ', 1)), 20) end,
         left(a.k, 40), left(a.act, 30), a.ed, a.ft, a.nc
  from a where a.t >= s order by a.t limit 5000;
end $$;
revoke all on function public.hk_actions_read(text, timestamptz) from public;
grant execute on function public.hk_actions_read(text, timestamptz) to anon, authenticated, service_role;
comment on function public.hk_actions_read(text, timestamptz) is 'Hub HKM learning feed (4 Dec 2026, Ian approved). SELECT only. Key-checked via hk_daily_read. No bodies, notes, codes, guest names, addresses or booking refs.';
