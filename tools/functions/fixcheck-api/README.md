# fixcheck-api

Staging FixCheck API. Not deployed. Live Clean Check functions are unchanged.

Deploy only after Ian approves, and only as a new slug `fixcheck-api` (or `fixcheck-api-staging`). Apply `supabase/migrations/20261229_fixcheck.sql` first. Do not apply `supabase/seed/fixcheck_test.sql` unless Ian asks; the dashboard **Load TEST- jobs** route seeds the same TEST- rows.

Nothing in this function sends email or Slack. Outbox rows stay queued while `delivery_enabled` is false.

Owner opt-out is modelled as yes / no / conditional / unknown. Conditional and unknown go to Needs review. Clear yes stays in Needs review until staff confirm the owner email, because `qa_owner_contacts.email` may not match the sheet.
