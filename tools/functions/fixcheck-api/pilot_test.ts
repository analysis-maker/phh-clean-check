import {
  approvalGate, buildKpis, capAttendanceWindow, guestNoteOk, isApprover, nextCheckinMs,
  offerRoundKey, parseDeadline, reopenNextStatus, reopenOfferIds, similarOpenJobs,
  sydneyWallToIso, unclaimedAlertDue, unclaimedPeriodKey, unclaimedWaitMinutes,
} from "./logic.ts";

function eq(a: unknown, b: unknown, msg: string) {
  const left = JSON.stringify(a), right = JSON.stringify(b);
  if (left !== right) throw new Error(`${msg}\n got: ${left}\nwant: ${right}`);
}
function ok(cond: unknown, msg: string) { if (!cond) throw new Error(msg); }

Deno.test("real-job approval fails closed until an approver name is configured", () => {
  ok(!approvalGate({ test: false, staffName: "Office", approvers: [], action: "approve" }).ok, "empty list");
  ok(!approvalGate({ test: false, staffName: "Office", approvers: ["Manager"], action: "approve" }).ok, "other staff");
  ok(approvalGate({ test: false, staffName: "Manager", approvers: ["Manager"], action: "approve" }).ok, "configured approver");
  ok(approvalGate({ test: true, staffName: "Office", approvers: [], action: "approve" }).ok, "TEST stays exercisable");
  ok(!approvalGate({ staffName: "Office", approvers: ["Manager"], action: "settings" }).ok, "staff cannot turn approval off");
  ok(!approvalGate({ staffName: "Manager", approvers: [], action: "settings" }).ok, "nobody turns approval off while unconfigured");
  ok(approvalGate({ staffName: "Manager", approvers: [" manager "], action: "settings" }).ok, "approver can change settings");
  ok(isApprover("Manager", ["Manager"]), "name match");
});

Deno.test("guest permission needs a short note", () => {
  ok(!guestNoteOk("").ok, "blank");
  ok(!guestNoteOk("ok").ok, "too short");
  const note = guestNoteOk("Guest Sam, phone, 9:10am");
  ok(note.ok, "note accepted");
  eq(note.ok ? note.note : "", "Guest Sam, phone, 9:10am", "trimmed note");
});

Deno.test("similar open jobs at the same property are a warning list", () => {
  const job = { id: "a", property_key: "testhouse", property_name: "TEST-House", trade: "plumbing", issue_text: "Kitchen tap leaking badly", status: "needs_review" };
  const others = [
    { id: "b", property_key: "testhouse", property_name: "TEST-House", trade: "plumbing", issue_text: "Bathroom drain slow", status: "assigned" },
    { id: "c", property_key: "other", property_name: "Other", trade: "plumbing", issue_text: "Kitchen tap leaking badly", status: "assigned" },
    { id: "d", property_key: "testhouse", property_name: "TEST-House", trade: "electrical", issue_text: "Kitchen tap leaking under sink", status: "broadcast" },
    { id: "e", property_key: "testhouse", property_name: "TEST-House", trade: "plumbing", issue_text: "Old tap", status: "completed" },
  ];
  eq(similarOpenJobs(job, others).map((j) => j.id), ["b", "d"], "same property open matches");
});

Deno.test("attendance window ends before the next guest check-in", () => {
  const now = Date.parse("2027-01-22T01:00:00Z");
  const checkin = Date.parse(sydneyWallToIso("2027-01-23", 15, 0));
  const stays = [{ property_id: "TEST-P1", arrival_at: "2027-01-23 15:00:00", departure_date: "2027-01-26" }];
  eq(nextCheckinMs(now, "TEST-P1", stays, []), checkin, "next arrival");
  const capped = capAttendanceWindow({
    start: new Date(now).toISOString(),
    end: new Date(now + 48 * 3600000).toISOString(),
    mode: "vacant",
    guestApproval: false,
    nextCheckinMs: checkin,
    nowMs: now,
    shortMinutes: 60,
  });
  eq(capped.end, new Date(checkin).toISOString(), "capped at check-in");
  ok(capped.capped, "flag capped");
  const urgent = capAttendanceWindow({
    start: new Date(now).toISOString(),
    end: new Date(now).toISOString(),
    mode: "urgent",
    guestApproval: true,
    nextCheckinMs: now + 30 * 60000,
    nowMs: now,
  });
  ok(!urgent.capped, "urgent with guest permission is the exception");
  const short = capAttendanceWindow({
    start: sydneyWallToIso("2027-01-22", 14, 30),
    end: sydneyWallToIso("2027-01-22", 15, 0),
    mode: "occupied",
    guestApproval: false,
    nextCheckinMs: Date.parse(sydneyWallToIso("2027-01-22", 15, 0)),
    nowMs: Date.parse(sydneyWallToIso("2027-01-22", 14, 20)),
    shortMinutes: 60,
  });
  ok(short.windowShort, "short window flagged");
});

Deno.test("unclaimed alert waits 30 minutes urgent and 4 hours otherwise, one key per period", () => {
  eq(unclaimedWaitMinutes("urgent", 30, 240), 30, "urgent default");
  eq(unclaimedWaitMinutes("vacant", 30, 240), 240, "other default");
  const start = "2027-01-22T00:00:00Z";
  const job = { status: "broadcast", claimed_by: null, broadcast_at: start, due_mode: "urgent" };
  ok(!unclaimedAlertDue(job, Date.parse("2027-01-22T00:20:00Z"), 30, 240), "too soon");
  ok(unclaimedAlertDue(job, Date.parse("2027-01-22T00:30:00Z"), 30, 240), "urgent due");
  ok(!unclaimedAlertDue({ ...job, due_mode: "vacant" }, Date.parse("2027-01-22T03:00:00Z"), 30, 240), "normal not yet");
  ok(unclaimedAlertDue({ ...job, due_mode: "vacant" }, Date.parse("2027-01-22T04:00:00Z"), 30, 240), "normal due");
  ok(!unclaimedAlertDue({ ...job, claimed_by: "t1" }, Date.parse("2027-01-22T05:00:00Z"), 30, 240), "claimed");
  eq(unclaimedPeriodKey("j1", start), unclaimedPeriodKey("j1", start), "stable key");
});

Deno.test("reopen excludes the contractor who missed and respects approval", () => {
  eq(reopenOfferIds(["a", "b", "c"], "b"), ["a", "c"], "missed contractor excluded");
  eq(reopenNextStatus(true), "broadcast_pending", "approval holds rebroadcast");
  eq(reopenNextStatus(false), "broadcast", "approval off rebroadcasts");
  eq(offerRoundKey("j1", "c1", 0), "broadcast:j1:c1", "first round");
  eq(offerRoundKey("j1", "c1", 2), "broadcast:j1:c1:r2", "later round");
});

Deno.test("deadline parser treats a bare local time as Sydney", () => {
  eq(parseDeadline("2027-01-23T15:00"), sydneyWallToIso("2027-01-23", 15, 0), "sydney wall");
  eq(parseDeadline("2027-01-23T04:00:00.000Z"), "2027-01-23T04:00:00.000Z", "iso kept");
});

Deno.test("KPI view counts age, completion, overdue and contractor load", () => {
  const now = Date.parse("2027-01-23T06:00:00Z");
  const k = buildKpis([
    { status: "assigned", created_at: "2027-01-22T06:00:00Z", due_end: "2027-01-23T04:00:00Z", claimed_by: "t1" },
    { status: "completed", created_at: "2027-01-21T06:00:00Z", completed_at: "2027-01-22T06:00:00Z", claimed_by: "t1" },
    { status: "needs_review", created_at: "2027-01-23T00:00:00Z" },
  ], now);
  eq(k.outstanding, 2, "open jobs");
  eq(k.completed, 1, "completed");
  eq(k.overdue, 1, "overdue assigned");
  eq(k.completionHoursAvg, 24, "completion hours");
  eq(k.contractors[0].completed, 1, "contractor completed");
  eq(k.contractors[0].overdue, 1, "contractor overdue");
});
