# maint-extras-staging

Staging copy of the maintenance extras function. Live `maint-extras` is not in this folder and is not changed by this PR.

Deploy only after Ian approves, and only the staging slug `maint-extras-staging`. Apply `supabase/migrations/20261229_owner_opt_out_raw.sql` before or with that deploy so `/owner-sync` can store the raw cell and condition note. After deploy, the existing n8n owner-contact sync needs to run once so annotated Yes cells are rewritten.

This change does not send email.
