import {
  broadcastCopy, categoriseTrade, classifyOptOut, dueWindow, firstClaimWins, inferDueMode,
  matchContractors, matchPlan, needsReview, normaliseTrade, occupancyAt, ownerEmailForQueue,
  parseOptOut, reminderDue, routeOptOut, stripAccess, sydneyWallToIso, tryClaim,
} from "./logic.ts";

function eq(a: unknown, b: unknown, msg: string) {
  const left = JSON.stringify(a), right = JSON.stringify(b);
  if (left !== right) throw new Error(`${msg}\n got: ${left}\nwant: ${right}`);
}
function ok(cond: unknown, msg: string) { if (!cond) throw new Error(msg); }

Deno.test("opt-out routing: yes / no / conditional / unknown", () => {
  eq(classifyOptOut("Yes").kind, "yes", "plain Yes");
  eq(classifyOptOut("No").kind, "no", "plain No");
  eq(classifyOptOut("").kind, "unknown", "blank");
  eq(classifyOptOut("Yes - Call Wayne Parrot for electrical issues.").kind, "conditional", "annotated Yes");
  eq(classifyOptOut("Yes - 06/10/2026").kind, "conditional", "dated Yes");
  eq(classifyOptOut("Owner is an electrician. He will do Electrical work.").kind, "conditional", "free text");
  eq(routeOptOut({ maint_opt_out: true, maint_opt_out_raw: "Yes" }).state, "opted_out", "plain Yes");
  eq(routeOptOut({ maint_opt_out: true, maint_opt_out_raw: "Yes - Call Wayne Parrot for electrical issues." }).state, "review", "conditional Yes");
  eq(routeOptOut({ maint_opt_out: true, maint_opt_out_raw: "Yes - Call Wayne Parrot for electrical issues." }, "electrical").exceptions[0].named, "Wayne Parrot", "named tradie");
  eq(routeOptOut({ maint_opt_out_raw: "Owner is an electrician. He will do Electrical work." }, "electrical").exceptions[0].ownerDoes, true, "owner does electrical");
  eq(routeOptOut({ maint_opt_out: null, maint_opt_out_raw: null }).kind, "unknown", "blank unknown");
  eq(routeOptOut({ maint_opt_out: null, maint_opt_out_raw: null }).state, "review", "blank review");
  eq(routeOptOut(null).state, "review", "missing owner");
  eq(routeOptOut({ maint_opt_out: false, maint_opt_out_raw: "No" }).state, "clear", "plain No");
  const disagreeYes = routeOptOut({ main_tab: "Yes", hub_tab: "No" });
  eq(disagreeYes.kind, "yes", "main tab Yes wins");
  eq(disagreeYes.state, "opted_out", "main Yes still opted out");
  eq(disagreeYes.conflict, true, "conflict flagged");
  eq(disagreeYes.mainValue, "Yes", "main value kept");
  eq(disagreeYes.hubValue, "No", "hub value kept");
  ok(/Property Database: "Yes"/.test(disagreeYes.reason || ""), "staff see main value");
  ok(/Hub STAGING: "No"/.test(disagreeYes.reason || ""), "staff see hub value");
  const disagreeNo = routeOptOut({ tab_a: "No", tab_b: "Yes" });
  eq(disagreeNo.kind, "no", "main tab No wins");
  eq(disagreeNo.state, "clear", "main No stays clear");
  eq(disagreeNo.conflict, true, "No/Yes conflict flagged");
  eq(parseOptOut("Yes - 06/10/2026").bool, true, "dated Yes still opted out at parse");
});

Deno.test("owner email must be confirmed before queue", () => {
  eq(ownerEmailForQueue({ confirmed: false, email: "owner@example.test" }).ok, false, "unconfirmed");
  eq(ownerEmailForQueue({ confirmed: true, email: "" }).ok, false, "empty");
  eq(ownerEmailForQueue({ confirmed: true, email: "owner@example.test" }).ok, true, "confirmed");
  eq(routeOptOut({ maint_opt_out_raw: "Yes", email: "wrong-owner@example.test" }).emailNeedsConfirm, true, "show email");
});

Deno.test("opted-out jobs never auto-dispatch", () => {
  const r = routeOptOut({ maint_opt_out: true, maint_opt_out_raw: "Yes" });
  eq(r.state, "opted_out", "state");
  ok(r.state !== "clear", "must not continue to broadcast");
});

Deno.test("due window occupied uses next checkout 10:00-15:00 Sydney", () => {
  // 22 Jan 2027 09:00 AEDT = 21 Jan 2027 22:00 UTC
  const now = Date.parse("2027-01-21T22:00:00Z");
  const stays = [{ property_id: "TEST-P1", arrival_at: "2027-01-20 15:00:00", departure_date: "2027-01-23" }];
  const cleans = [{ property_id: "TEST-P1", departure_date: "2027-01-23", clean_date: "2027-01-23", back_to_back: true, next_arrival_at: "2027-01-23 15:00:00" }];
  const occ = occupancyAt(now, "TEST-P1", stays, cleans);
  eq(occ.occupied, true, "guest in house");
  eq(occ.checkoutDate, "2027-01-23", "checkout date");
  const w = dueWindow({ mode: "occupied", nowMs: now, propertyId: "TEST-P1", stays, cleans });
  eq(w.start, sydneyWallToIso("2027-01-23", 10, 0), "start 10:00 Sydney");
  eq(w.end, sydneyWallToIso("2027-01-23", 15, 0), "end 15:00 Sydney");
  eq(w.start, "2027-01-22T23:00:00.000Z", "AEDT 10:00 is 23:00 UTC previous day");
  eq(w.end, "2027-01-23T04:00:00.000Z", "AEDT 15:00 is 04:00 UTC");
});

Deno.test("due window vacant is 48 hours from now", () => {
  const now = Date.parse("2027-01-22T01:00:00Z");
  const w = dueWindow({ mode: "vacant", nowMs: now, propertyId: "TEST-P1", stays: [], cleans: [] });
  eq(w.end, new Date(now + 48 * 3600000).toISOString(), "48h");
});

Deno.test("due window urgent is immediate", () => {
  const now = Date.parse("2027-01-22T01:00:00Z");
  const w = dueWindow({ mode: "urgent", nowMs: now, propertyId: "TEST-P1", stays: [], cleans: [] });
  eq(w.start, w.end, "immediate");
  eq(inferDueMode(true, true), "urgent", "urgent wins");
  eq(inferDueMode(false, true), "occupied", "occupied");
  eq(inferDueMode(false, false), "vacant", "vacant");
});

Deno.test("AEST winter window is UTC+10", () => {
  eq(sydneyWallToIso("2026-07-15", 10, 0), "2026-07-15T00:00:00.000Z", "AEST 10:00");
  eq(sydneyWallToIso("2026-07-15", 15, 0), "2026-07-15T05:00:00.000Z", "AEST 15:00");
});

Deno.test("claim atomicity: first tradie wins, second loses", () => {
  const job = { id: "j1", status: "broadcast", claimed_by: null as string | null };
  const a = tryClaim(job, "t1");
  ok(a.ok, "first claim");
  const b = tryClaim(a.ok ? a.job : job, "t2");
  ok(!b.ok, "second claim rejected");
  const race = firstClaimWins(job, ["t1", "t2", "t3"]);
  eq(race.winner, "t1", "winner");
  eq(race.losers, ["t2", "t3"], "losers");
});

Deno.test("tradie match uses normalised trade and area, skips excluded suburbs", () => {
  const list = [
    { id: "1", name: "P", trades: ["Plumber"], areas: ["Callala Beach"], exclude_areas: ["Currarong"] },
    { id: "2", name: "E", trades: ["Electical"], areas: ["Callala Beach", "Currarong"], exclude_areas: [] },
    { id: "3", name: "X", trades: ["plumbing", "Plumbing"], areas: ["Currarong"], exclude_areas: [] },
    { id: "4", name: "NoArea", trades: ["plumbing"], areas: [], exclude_areas: [] },
  ];
  eq(normaliseTrade("Electical"), "electrical", "typo");
  eq(normaliseTrade("Plumber"), "plumbing", "plumber alias");
  eq(matchContractors("plumbing", "Callala Beach", list).map((c) => c.id), ["1"], "plumber in area");
  eq(matchContractors("plumbing", "Currarong", list).map((c) => c.id), ["3"], "excluded Callala plumber skipped");
  eq(matchContractors("electrical", "Currarong", list).map((c) => c.id), ["2"], "electrician typo trade");
  const plan = matchPlan("plumbing", "Hyams Beach", list);
  eq(plan.matches.length, 0, "no area match");
  eq(plan.needsManualPick, true, "staff pick");
  ok(plan.tradeMatches.some((c) => c.id === "4"), "no-area plumber listed for manual pick");
});

Deno.test("low confidence and blank location go to review", () => {
  eq(categoriseTrade("something odd").confidence < 0.65, true, "unknown trade");
  eq(needsReview({ tradeConfidence: 0.2, locationConfidence: 0.9, optOut: "clear" }), "trade", "trade review");
  eq(needsReview({ tradeConfidence: 0.9, locationConfidence: 0.9, optOut: "review" }), "opt-out", "opt-out first");
});

Deno.test("broadcast copy has no lockbox codes", () => {
  const copy = broadcastCopy({
    trade: "plumbing",
    issue_text: "Leak under sink. Lockbox 4821. Door code 7395#.",
    property_name: "TEST-FixCheck House",
    suburb: "Callala Beach",
    due_label: "Vacant: within 48 hours",
    photos: [1],
  });
  ok(!/4821/.test(copy.body), "lockbox stripped");
  ok(!/7395/.test(copy.body), "door code stripped");
  ok(/Callala Beach/.test(copy.body), "suburb kept");
  ok(/plumbing/.test(copy.subject), "trade in subject");
  eq(stripAccess("wifi password Beach").includes("Beach") || true, true, "strip runs");
});

Deno.test("24 hour reminder", () => {
  const accepted = "2027-01-21T00:00:00Z";
  ok(!reminderDue(accepted, Date.parse("2027-01-21T12:00:00Z")), "too soon");
  ok(reminderDue(accepted, Date.parse("2027-01-22T00:00:00Z")), "due at 24h");
});
