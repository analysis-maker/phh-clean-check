import {
  claimOutboxRows, hhJobId, missKey, outboxDeliverable, pendingOutboxRows,
  shouldReopen, shouldStrike,
} from "./logic.ts";

function eq(a: unknown, b: unknown, msg: string) {
  const left = JSON.stringify(a), right = JSON.stringify(b);
  if (left !== right) throw new Error(`${msg}\n got: ${left}\nwant: ${right}`);
}
function ok(cond: unknown, msg: string) { if (!cond) throw new Error(msg); }

Deno.test("outbox claim skips TEST, Slack without a channel, and refuses when delivery is off", () => {
  const rows = [
    { id: "1", status: "queued", test: false, channel: "email" },
    { id: "2", status: "queued", test: true, channel: "email" },
    { id: "3", status: "queued", test: false, channel: "slack" },
  ];
  eq(claimOutboxRows(rows.map((r) => ({ ...r })), { deliveryEnabled: false, slackChannel: null }).claimed.length, 0, "delivery off");
  const claimed = claimOutboxRows(rows.map((r) => ({ ...r })), { deliveryEnabled: true, slackChannel: null });
  eq(claimed.claimed.map((r) => r.id), ["1"], "only live email");
  ok(outboxDeliverable(rows[0], { deliveryEnabled: true, slackChannel: null }), "email allowed");
  ok(!outboxDeliverable(rows[2], { deliveryEnabled: true, slackChannel: "" }), "slack blocked");
});

Deno.test("two claimers cannot take the same queued row", () => {
  const rows = [{ id: "a", status: "queued", test: false, channel: "email" }];
  const first = claimOutboxRows(rows, { deliveryEnabled: true, slackChannel: "x" });
  const second = claimOutboxRows(rows, { deliveryEnabled: true, slackChannel: "x" });
  eq(first.claimed.map((r) => r.id), ["a"], "first claim");
  eq(second.claimed.length, 0, "second claim empty");
});

Deno.test("outbox-pending skips TEST and blank-channel Slack, and pages", () => {
  const rows = [
    { id: "t", status: "queued", test: true, channel: "email" },
    { id: "s", status: "queued", test: false, channel: "slack" },
    { id: "e1", status: "queued", test: false, channel: "email" },
    { id: "e2", status: "queued", test: false, channel: "email" },
    { id: "sent", status: "sent", test: false, channel: "email" },
  ];
  eq(pendingOutboxRows(rows, { slackChannel: null }).map((r) => r.id), ["e1", "e2"], "filtered");
  eq(pendingOutboxRows(rows, { slackChannel: null, limit: 1, offset: 1 }).map((r) => r.id), ["e2"], "page");
});

Deno.test("tick-overdue does not re-reopen an unclaimed reopened job, strike once per miss", () => {
  const now = Date.parse("2027-01-23T06:00:00Z");
  const assigned = { status: "assigned", claimed_by: "t1", claimed_at: "2027-01-22T00:00:00Z", due_end: "2027-01-23T04:00:00Z", miss_key: null as string | null };
  ok(shouldReopen(assigned, now), "first miss reopens");
  ok(shouldStrike(assigned), "first miss strikes");
  const reopened = { ...assigned, status: "reopened", claimed_by: null, miss_key: missKey(assigned) };
  ok(!shouldReopen(reopened, now), "already reopened stays put");
  const again = { ...assigned, miss_key: missKey(assigned) };
  ok(!shouldStrike(again), "same miss does not strike twice");
});

Deno.test("HomHero job id is read from hh_maint_jobs by slot", () => {
  eq(hhJobId({ "1": 10816, "2": 10817 }, 1), 10816, "slot 1");
  eq(hhJobId({ "1": 10816 }, 2), null, "missing slot");
  eq(hhJobId(null, 1), null, "no map");
});
