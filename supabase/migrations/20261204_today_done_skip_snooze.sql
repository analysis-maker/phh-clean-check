-- 4 Dec 2026 (Ian: "2: yes"). Today tab: done/skip/snooze/undo are also saved to qa_today_decisions so the Hub
-- housekeeping manager AI can learn from Bella's choices. 'done' added to qa_today_log for the hide state.
-- Additive only: the live today-api never writes 'done' and keeps working.
alter table public.qa_today_decisions drop constraint if exists qa_today_decisions_action_check;
alter table public.qa_today_decisions add constraint qa_today_decisions_action_check
  check (action in ('approve', 'edit', 'suggest', 'undo', 'done', 'skipped', 'snoozed'));
alter table public.qa_today_log drop constraint if exists qa_today_log_action_check;
alter table public.qa_today_log add constraint qa_today_log_action_check
  check (action in ('shown', 'opened', 'skipped', 'snoozed', 'reason', 'undo', 'done'));
