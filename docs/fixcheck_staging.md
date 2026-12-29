# FixCheck staging (29 Dec 2026)

Staff dashboard: `staging/fixcheck.html`  
Tradie portal: `staging/fixcheck-tradie.html`  
API source: `tools/functions/fixcheck-api/`  
Staging pages call `fixcheck-api-staging` by default (`staging/fixcheck-api.js`). `?api=` may switch only to `fixcheck-api` or `fixcheck-api-staging`.  
Migration (not applied): `supabase/migrations/20261229_fixcheck.sql`

Nothing here is live. Ian approves every deploy, migration, n8n workflow, HomHero read change, and outbound message separately.

## Assumptions
- Slack channel undecided (both maintenance channels archived). Broadcast still writes a Slack outbox row with a null channel.
- Blank or unknown opt-out goes to Needs review.
- Property Database column AA is the source of truth. Hub STAGING is secondary. If the two tabs disagree, routing uses Property Database and staff see both values.
- Conditional opt-out, including trade exceptions such as a named electrician, goes to Needs review.
- Angus may approve each broadcast during the pilot (`broadcast_requires_approval`, default on).
- Owner email on opted-out jobs is shown for staff confirmation before any outbox row is written.
- Most contractors have no service area, so auto-match is empty and staff pick tradies by hand.
- Occupancy uses `qa_stay_info` and `qa_cleans`. HomHero is not called.

## n8n workflows to add later
1. Outbox delivery (email + Slack), only after approval. Use `/outbox-claim` then `/outbox-result`. `/outbox-pending` is a read-only preview and skips TEST and blank-channel Slack rows.
2. New-job intake from housekeeper maintenance issues.
3. `/tick-reminders` for 24-hour reminders, and `/tick-overdue` for reopen and one strike per miss.
