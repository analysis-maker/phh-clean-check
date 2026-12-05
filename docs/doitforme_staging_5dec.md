# Clean Check "Do this for me" upgrades - STAGING (5 Dec 2026)
Staging page: https://analysis-maker.github.io/phh-clean-check/staging/office.html (Needs attention tab). Live office.html, attn-api and attn-auto are unchanged.
Same database as live: a real office code on staging closes / sends real cards. Test office codes (staff name starting "TEST") are dry-run.

| Part | Where | Status on staging |
|---|---|---|
| A8 attn-api source + attn-api-staging | tools/functions/attn-api (live v1 source, unchanged), tools/functions/attn-api-staging | deployed v1. Lockout: 8 wrong codes / IP / 15 min (qa_login_fails, source "attn"); /handle_batch |
| A5 server-checked plans | attn-auto-staging /plan /apply, table qa_attn_plans | deployed. Only "close" items in the stored plan; fingerprint per card; 30 min expiry; one use |
| A6 redaction | attn-auto-staging/redact.ts (+ redact_test.ts, 9 tests) | deployed. Codes from the clean's key codes, code-word digits, wifi passwords, phones, emails, guest names, 5+ digit runs. Key/lockbox photo flag shown on the card |
| A7 logging | qa_today_log (pattern = Hub HKM type) -> hk_actions_read -> Hub | deployed. done = closed unchanged, skipped = unticked, reason = AI wrong, undo = undone, opened = states/maint/heads-up. Close notes "Plan <id8>: ... [t:type]" under the closer's name |
| A1 guests already in | plan | AI "needs you" flags stay "needs you" with "check the photo, then Send to CST". Foil-only flags dropped; prompt knows foil is deliberate |
| A2 lost property in notes | plan | "needs you" unless a lost_property alert exists for the clean. No bag-and-label step |
| A4 + B1 | today-api-staging v12 | task-5 nudge drafts skip team jobs, known bug/sync misses and cleans ticked < 6 h ago (plus existing filters) |
| B7 maintenance job | /maint, /maint_list, /maint_decide, table qa_maint_job_drafts | draft + duplicate check vs open HomHero jobs (qa_maint_jobs mirror). Angus/admin confirm. No HomHero write |
| B3 + B4 | /b2b | CST-only heads-up drafts for today's back-to-backs with no check (from 1:30pm). Copy only |
| With CST / Waiting on housekeeper | qa_attn_states | Send to CST parks 24 h; Waiting parks 4 h; reopen as "Back in the list" |

Held (not built): A3/B5 bed photos (Craig 8 Dec), B2 bulk feedback, B6 cover, B8 early check-in, any auto-approve. Guest fault reports from Help Scout: source proposed only.

## Proposed button visibility (enforced server-side on staging)
- Do this for me, Close N, AI wrong: Bella + admin codes (Today-tab rule).
- Send to CST, With CST / Waiting on housekeeper, Back to the list, Undo, Raise maintenance job, Back-to-backs for CST: any active office code.
- Maintenance drafts confirm / dismiss: Angus's maintenance code + admin.
- Today-tab nudge drafts: unchanged (manager codes, admin, today_staff).

## Go live (each needs Ian's go)
1. Copy the attn-api-staging changes into attn-api (or point office.html at the staging names), and attn-auto-staging into attn-auto.
2. tools/make_live.py office.html (+ bump_build.py), commit to main.
3. today-api-staging v12 changes into today-api.
4. Hub: apply phh-ellie-inbox migration 139 (hk_cc_map) so plan taps count; works with or without 138.
5. B7 HomHero write: separate approval (Angus + Ian), only an approved write type.
6. Update the codes sheet and intranet the same session (drafts in docs/intranet_drafts).

## Rollback
- Staging page: revert this PR (staging/office.html back to attn-api / attn-auto).
- Functions: delete attn-api-staging, attn-auto-staging; redeploy today-api-staging from index.v11.rollback.ts.
- Tables: supabase/rollback/20261205_attn_doitforme_staging_rollback.sql.
- Hub 139: docs/rollback_139_hk_cc_map_plan_closes.sql in phh-ellie-inbox.
