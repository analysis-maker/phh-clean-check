# fixcheck-api

Staging FixCheck API. Not deployed. Live Clean Check functions are unchanged.

Deploy only after Ian approves, and only as the staging slug `fixcheck-api-staging`. Staging pages default to that slug. `?api=fixcheck-api` is allowed later for a live slug, and any other `?api=` value is ignored. Apply `supabase/migrations/20261229_fixcheck.sql` first. Do not apply `supabase/seed/fixcheck_test.sql` unless Ian asks; the dashboard **Load TEST- jobs** route seeds the same TEST- rows.

Nothing in this function sends email or Slack. Outbox rows stay queued while `delivery_enabled` is false.

Owner opt-out is modelled as yes / no / conditional / unknown. Conditional and unknown go to Needs review. Clear yes stays in Needs review until staff confirm the owner email, because `qa_owner_contacts.email` may not match the sheet. Property Database column AA is the source of truth. If Hub STAGING disagrees, routing still uses Property Database and staff see both values.
