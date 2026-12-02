# Rollback for today-api-staging

Current live (unchanged): the separate function `today-api`. Do not deploy this folder to that slug.

Staging function `today-api-staging` was at version 6 (source sha256 34462e491a61f2f42ac87fb9045474c2ddbfe4d06e23d74cd465cbd711dbe9f1, ezbr f0cc9e31bffa484226cdc90f85371f08d310d2864629ca84ecf00be8e5c7bdf9) before the 2 Dec v7 update.

To roll the function back, deploy `index.v6.rollback.ts` as `today-api-staging` with verify_jwt false.

v5 remains at `index.v5.rollback.ts` if you need to go back further.

The `qa_today_decisions` table is still used by v6 and v7. Do not drop it to roll back from v7 to v6.
