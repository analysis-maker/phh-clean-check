# FixCheck staging (30 Dec 2026)

Staff dashboard: `staging/fixcheck.html`  
Tradie portal: `staging/fixcheck-tradie.html`  
API source: `tools/functions/fixcheck-api/`  
Staging pages call `fixcheck-api-staging` by default (`staging/fixcheck-api.js`). `?api=` may switch only to `fixcheck-api` or `fixcheck-api-staging`.  
Migrations (not applied by this change): `supabase/migrations/20261229_fixcheck.sql`, `supabase/migrations/20261229_fixcheck_outbox_delivery.sql`, `supabase/migrations/20261230_fixcheck_pilot.sql`  
Pilot rollback: `supabase/rollback/20261230_fixcheck_pilot_rollback.sql`

Nothing here is live. Ian approves every deploy, migration, n8n workflow, HomHero read change, and outbound message separately.

## Pilot dashboard
- The dashboard opens on real jobs (`test=false`). TEST jobs stay on a separate TEST view.
- Any staff code can log a real or TEST job. A similar open job at the same property is a warning, not a block.
- Urgent jobs need guest permission and a short note saying who gave it and how. The note is shown on the job.
- Pre-broadcast approval stays on. Real-job approval, turning approval off, job edits, reassignment, deadline approval, and close are limited to staff names in `fixcheck_settings.broadcast_approver_names`.
- If that list is empty, real-job approval fails closed. TEST jobs can still be approved by any staff code.
- Attendance windows end before the next guest check-in, except urgent jobs with guest permission. Windows shorter than 60 minutes are flagged.
- A broadcast that sits unclaimed raises one dashboard alert and one outbox row per unclaimed period. Defaults: 30 minutes for urgent jobs, 4 hours otherwise.
- Missed jobs reopen and are offered again to matching contractors, excluding the contractor who missed. If approval is on, the rebroadcast waits as `broadcast_pending`.
- The previous contractor is queued a take-back notice on auto-reopen, reassignment, and close.
- A revised deadline on an awaiting-parts job takes effect only after the approver accepts it.
- KPI covers outstanding age, completion time, overdue jobs, and contractor load.
- The approver can close a job with a reason.

## Set the broadcast approver at deploy
Do this in the hosted database only after Ian approves the migration. Do not commit the name.

```sql
update public.fixcheck_settings
   set value = jsonb_build_array(staff_name),
       updated_by = 'deploy',
       updated_at = now()
  from public.qa_staff_codes
 where key = 'broadcast_approver_names'
   and active = true
   and staff_name = '<maintenance manager staff_name>';
```

Use the exact `staff_name` stored on that person's FixCheck staff code. Until this row is set, real jobs cannot be approved.

## Assumptions
- Slack channel undecided (both maintenance channels archived). Broadcast still writes a Slack outbox row with a null channel.
- Blank or unknown opt-out goes to Needs review.
- Property Database column AA is the source of truth. Hub STAGING is secondary. If the two tabs disagree, routing uses Property Database and staff see both values.
- Conditional opt-out, including trade exceptions, goes to Needs review.
- Owner email on opted-out jobs is shown for staff confirmation before any outbox row is written.
- Most contractors have no service area, so auto-match is empty and staff pick tradies by hand. Matching stays trade and area. Owner-nominated tradie allocation is not used.
- Occupancy uses `qa_stay_info` and `qa_cleans`. HomHero is not called.
- HomHero status is shown on a shadow job when `hh_job_id` matches `qa_maint_jobs`. Staff close the FixCheck job; the import does not close it.

## n8n workflows to add later
1. Outbox delivery (email + Slack), only after approval. Use `/outbox-claim` then `/outbox-result`. `/outbox-pending` is a read-only preview and skips TEST and blank-channel Slack rows. New outbox kinds (`unclaimed_alert`, `tradie_taken_back`) use the same claim routes. Leave delivery off.
2. New-job intake from housekeeper maintenance issues. `/intake-hk` is unchanged.
3. `/tick-reminders` still queues 24-hour reminders, and now also queues at most one unclaimed alert per broadcast period.
4. `/tick-overdue` still reopens and strikes once per miss. It now also takes the job back, notifies the previous contractor, and either rebroadcasts or sets `broadcast_pending` when approval is on. Existing drafts that only read `reopened` still work. If a draft assumed a missed job stays on `reopened`, update it to treat `broadcast_pending` and `broadcast` as the next states.
