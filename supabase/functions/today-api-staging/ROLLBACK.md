# Rollback for today-api-staging

Current live (unchanged): the separate function `today-api`. Do not deploy this folder to that slug.

Staging function `today-api-staging` was at version 5 (sha256 of source 98c4014abc7bff8b43c517a3ade28d67c77e6bd3d5f9c1e477bc9396f270dd2c, ezbr 5a339129d86fba72431b9b944f55d147d1f3c8433c789dad225c81ced9a9c0a5) before the 2 Dec v6 update.

To roll the function back, deploy `index.v5.rollback.ts` as `today-api-staging` with verify_jwt false.

To roll the table back (only if no decisions must be kept):

```sql
drop table if exists public.qa_today_decisions;
```

The table is staging-only, RLS on, no policies, grants only to postgres and service_role. It is not used by the live Today function.
