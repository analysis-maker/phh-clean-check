// Claim atomicity at the function boundary: two accepts on one broadcast job, only the first wins.
import { firstClaimWins, tryClaim } from "./logic.ts";

Deno.test("two tradies accepting together: first wins, second is already_claimed", () => {
  const job = { id: "job-1", status: "broadcast", claimed_by: null as string | null };
  const first = tryClaim(job, "tradie-a");
  if (!first.ok) throw new Error("first accept should win");
  const second = tryClaim(first.job, "tradie-b");
  if (second.ok) throw new Error("second accept must lose");
  if (second.error !== "already_claimed") throw new Error("loser should see already_claimed");
});

Deno.test("claim is refused unless the job is still on broadcast", () => {
  const assigned = tryClaim({ id: "job-2", status: "assigned", claimed_by: "tradie-a" }, "tradie-b");
  if (assigned.ok) throw new Error("assigned jobs cannot be claimed");
  const review = tryClaim({ id: "job-3", status: "needs_review", claimed_by: null }, "tradie-a");
  if (review.ok) throw new Error("needs_review jobs cannot be claimed");
});

Deno.test("three simultaneous accepts still produce one winner", () => {
  const r = firstClaimWins({ id: "job-4", status: "broadcast", claimed_by: null }, ["a", "b", "c"]);
  if (r.winner !== "a") throw new Error("winner " + r.winner);
  if (r.losers.join(",") !== "b,c") throw new Error("losers " + r.losers.join(","));
});
