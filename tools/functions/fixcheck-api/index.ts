// PHH FixCheck - fixcheck-api (Supabase Edge Function, Deno). STAGING ONLY until Ian says go live.
// Staff dashboard + first-come tradie portal. Personal numeric codes. HomHero is not called.
// Occupancy comes from qa_stay_info and qa_cleans. Nothing is emailed or posted to Slack:
// messages are written to fixcheck_outbox with idempotency keys. delivery_enabled stays false.
//
// Staff (qa_staff_codes), POST JSON {code, ...}:
//   /login /board /job /create /review /confirm-owner-email /match /broadcast /approve-broadcast
//   /intake /seed-test /settings /settings-save /audit /photo-url /tick
//   /edit-job /reassign /close /propose-deadline /approve-deadline /reject-deadline /kpis /similar
// Tradie (fixcheck_tradie_codes):
//   /tradie-login /tradie-jobs /tradie-accept /tradie-parts /tradie-release /tradie-complete /tradie-upload
// n8n (header x-sync-key), still no send:
//   /intake-hk /tick-overdue /tick-reminders /outbox-pending /outbox-claim /outbox-result
import { createClient } from "jsr:@supabase/supabase-js@2";
import {
  approvalGate, broadcastCopy, buildKpis, capAttendanceWindow, categoriseTrade, dueWindow, guestNoteOk,
  hhJobId, inferDueMode, isOverdue, isTestName, locationConfidence, matchPlan, missKey, needsReview,
  nextCheckinMs, occupancyAt, offerRoundKey, outboxDeliverable, ownerEmailForQueue, parseDeadline,
  pendingOutboxRows, reminderDue, reopenNextStatus, reopenOfferIds, routeOptOut, shouldReopen, shouldStrike,
  similarOpenJobs, stripAccess, suburbOf, unclaimedAlertDue, unclaimedPeriodKey,
  type Contractor, type DueMode,
} from "./logic.ts";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const ORIGINS = ["https://analysis-maker.github.io", "https://professionalholidayhomes.com.au", "https://www.professionalholidayhomes.com.au"];
const SYNC_KEY_SHA256 = "a2579f8029fdd60249a3354216c54ad6d0659a57dc33222d9090227437b4428f";
const BUCKET = "clean-photos";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const clean = (s: unknown, n: number) => String(s ?? "").replace(/[\u0000-\u001f]+/g, " ").trim().slice(0, n);
const norm = (s: unknown) => String(s ?? "").toLowerCase().replace(/\s+-\s+po$/i, "").replace(/@.*$/, "").replace(/&/g, "and").replace(/^the\s+/, "").replace(/[^a-z0-9]+/g, "");

function corsFor(req: Request) {
  const o = req.headers.get("origin") ?? "";
  return { "access-control-allow-origin": ORIGINS.includes(o) ? o : ORIGINS[0], "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "content-type, x-sync-key", "vary": "origin" };
}

async function syncKeyOk(v: string | null) {
  if (!v) return false;
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v));
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, "0")).join("") === SYNC_KEY_SHA256;
}

async function staff(code: unknown) {
  const c = String(code ?? "").replace(/\s+/g, "");
  if (!/^\d{4,10}$/.test(c)) { await sleep(400); return null; }
  const { data } = await sb.from("qa_staff_codes").select("staff_name, active, view, admin").eq("code", c).maybeSingle();
  if (!data || !data.active) { await sleep(400); return null; }
  return { name: String(data.staff_name ?? "Staff"), view: String(data.view ?? "office"), admin: !!data.admin };
}

async function tradie(code: unknown) {
  const c = String(code ?? "").replace(/\s+/g, "");
  if (!/^\d{4,10}$/.test(c)) { await sleep(400); return null; }
  const { data } = await sb.from("fixcheck_tradie_codes").select("code, contractor_id, tradie_name, active").eq("code", c).maybeSingle();
  if (!data || !data.active) { await sleep(400); return null; }
  const { data: co } = await sb.from("fixcheck_contractors").select("*").eq("id", data.contractor_id).maybeSingle();
  if (!co || !co.active) return null;
  await sb.from("fixcheck_tradie_codes").update({ last_used_at: new Date().toISOString() }).eq("code", c);
  return { code: c, name: String(data.tradie_name), contractor: co };
}

async function setting(key: string, fallback: unknown) {
  const { data } = await sb.from("fixcheck_settings").select("value").eq("key", key).maybeSingle();
  return data?.value ?? fallback;
}

async function pilotSettings() {
  return {
    broadcast_requires_approval: (await setting("broadcast_requires_approval", true)) !== false,
    delivery_enabled: (await setting("delivery_enabled", false)) === true,
    slack_channel: await setting("slack_channel", null),
    broadcast_approver_names: await setting("broadcast_approver_names", []),
    unclaimed_alert_urgent_minutes: Number(await setting("unclaimed_alert_urgent_minutes", 30)) || 30,
    unclaimed_alert_minutes: Number(await setting("unclaimed_alert_minutes", 240)) || 240,
    window_short_minutes: Number(await setting("window_short_minutes", 60)) || 60,
    unclaimed_alert_to: await setting("unclaimed_alert_to", null),
  };
}

function gate(who: { name: string }, job: { test?: boolean } | null, approvers: unknown, action: "approve" | "manage" | "settings") {
  return approvalGate({ test: !!job?.test, staffName: who.name, approvers, action });
}

async function audit(jobId: string | null, actor: string, action: string, detail: Record<string, unknown> = {}) {
  await sb.from("fixcheck_audit").insert({ job_id: jobId, actor, action, detail });
}

async function queueOutbox(row: {
  idempotency_key: string; channel: "email" | "slack"; kind: string; to_addr?: string | null;
  subject?: string | null; body?: string | null; payload?: Record<string, unknown>; job_id?: string | null; test?: boolean;
}) {
  const { data: existing } = await sb.from("fixcheck_outbox").select("id").eq("idempotency_key", row.idempotency_key).maybeSingle();
  if (existing) return existing.id as string;
  const { data, error } = await sb.from("fixcheck_outbox").insert({
    ...row, payload: row.payload ?? {}, status: "queued", test: !!row.test,
  }).select("id").maybeSingle();
  if (error && !/duplicate|unique/i.test(error.message)) throw new Error(error.message);
  return data?.id ?? null;
}

async function ownerFor(property: string) {
  const k = norm(property);
  if (!k) return null;
  const { data } = await sb.from("qa_owner_contacts").select("*").eq("property_key", k).maybeSingle();
  if (data) return data;
  const { data: all } = await sb.from("qa_owner_contacts").select("*");
  return (all ?? []).find((o: any) => o.property_key.length >= 4 && (k.startsWith(o.property_key) || o.property_key.startsWith(k))) ?? null;
}

async function propertySnap(name: string, propertyId?: string | null) {
  const k = norm(name);
  const { data: snap } = k ? await sb.from("fixcheck_properties").select("*").eq("property_key", k).maybeSingle() : { data: null };
  if (snap) return snap;
  let q = sb.from("qa_cleans").select("property_id, property_name, address").order("synced_at", { ascending: false }).limit(1);
  if (propertyId) q = q.eq("property_id", propertyId);
  else q = q.ilike("property_name", name);
  const { data: cl } = await q.maybeSingle();
  const suburb = suburbOf(cl?.address) || "";
  const row = {
    property_key: k || norm(cl?.property_name) || "unknown",
    property_id: propertyId || cl?.property_id || null,
    property_name: name || cl?.property_name || "Unknown property",
    suburb, address: cl?.address ?? null, area: suburb, rules: {}, test: isTestName(name) || String(propertyId ?? "").startsWith("TEST"),
    snapshot_at: new Date().toISOString(),
  };
  if (row.property_key && row.property_key !== "unknown") {
    await sb.from("fixcheck_properties").upsert(row, { onConflict: "property_key" });
  }
  return row;
}

async function staysAndCleans(propertyId: string | null) {
  const pid = String(propertyId ?? "");
  const stays = pid ? (await sb.from("qa_stay_info").select("property_id, arrival_at, departure_date, kind").eq("property_id", pid)).data ?? [] : [];
  const cleans = pid ? (await sb.from("qa_cleans").select("property_id, property_name, departure_date, clean_date, back_to_back, next_arrival_at, address").eq("property_id", pid).order("clean_date", { ascending: false }).limit(20)).data ?? [] : [];
  return { stays, cleans };
}

async function contractors(): Promise<Contractor[]> {
  const { data } = await sb.from("fixcheck_contractors").select("id, name, email, trades, areas, exclude_areas, active, strike_count, test");
  return (data ?? []) as Contractor[];
}

async function openJob(input: {
  source: "hk" | "staff" | "intake";
  source_key?: string | null;
  property_name: string;
  property_id?: string | null;
  issue_text: string;
  photos?: unknown[];
  urgent?: boolean;
  due_mode?: DueMode | null;
  guest_approval?: boolean;
  guest_approval_by?: string | null;
  guest_approval_note?: string | null;
  created_by: string;
  test?: boolean;
  ownerOverride?: any;
  hh_job_id?: number | null;
  priority?: string | null;
}) {
  if (input.source_key) {
    const { data: had } = await sb.from("fixcheck_jobs").select("id, ref, status").eq("source_key", input.source_key).maybeSingle();
    if (had) return { job: had, duplicate: true };
  }
  const snap: any = await propertySnap(input.property_name, input.property_id);
  const owner = input.ownerOverride ?? await ownerFor(input.property_name);
  const trade = categoriseTrade(input.issue_text);
  const opt = routeOptOut(owner ? { ...owner, email: owner.email ?? input.ownerOverride?.email ?? null } : owner, trade.trade);
  const loc = locationConfidence(String(snap.suburb ?? ""), input.property_name);
  const { stays, cleans } = await staysAndCleans(snap.property_id);
  const occ = occupancyAt(Date.now(), String(snap.property_id ?? ""), stays, cleans);
  const mode: DueMode = input.due_mode || inferDueMode(!!input.urgent, occ.occupied);
  const nowMs = Date.now();
  const rawDue = dueWindow({ mode, nowMs, propertyId: String(snap.property_id ?? ""), stays, cleans });
  const settings = await pilotSettings();
  const capped = capAttendanceWindow({
    start: rawDue.start, end: rawDue.end, mode, guestApproval: !!input.guest_approval,
    nextCheckinMs: nextCheckinMs(nowMs, String(snap.property_id ?? ""), stays, cleans),
    nowMs, shortMinutes: settings.window_short_minutes,
  });
  const due = { ...rawDue, start: capped.start, end: capped.end, label: rawDue.label + capped.labelSuffix };
  const review = needsReview({ tradeConfidence: trade.confidence, locationConfidence: loc, optOut: opt.state, optOutKind: opt.kind });
  let status = "needs_review";
  let review_reason: string | null = opt.reason;
  if (opt.kind === "yes") {
    status = "needs_review";
    review_reason = "Owner opted out. Confirm the owner email shown here before anything is queued. qa_owner_contacts.email may not match the sheet.";
    if (opt.conflict) review_reason += " Tabs disagree. Property Database: \"" + (opt.mainValue || "") + "\". Hub STAGING: \"" + (opt.hubValue || "") + "\". Routing uses Property Database.";
  } else if (review) {
    status = "needs_review";
    review_reason = opt.state === "review" ? opt.reason : (review === "trade" ? "Trade guess is low confidence." : "Property location is unclear.");
  } else if (opt.conflict) {
    status = "needs_review";
    review_reason = opt.reason;
  }

  if (mode === "urgent" && !input.guest_approval && opt.kind !== "yes") {
    status = "needs_review";
    review_reason = "Urgent jobs need guest approval to enter, recorded by whoever logs it.";
  }

  const row = {
    source: input.source, source_key: input.source_key ?? null,
    property_key: snap.property_key, property_id: snap.property_id, property_name: input.property_name,
    suburb: snap.suburb, issue_text: stripAccess(clean(input.issue_text, 4000)), photos: input.photos ?? [],
    trade: trade.trade, trade_confidence: trade.confidence, location_confidence: loc,
    due_mode: mode, due_start: due.start, due_end: due.end,
    guest_approval: !!input.guest_approval, guest_approval_by: input.guest_approval ? (input.guest_approval_by ?? input.created_by) : null,
    guest_approval_at: input.guest_approval ? new Date().toISOString() : null,
    guest_approval_note: input.guest_approval ? (input.guest_approval_note ?? null) : null,
    status, opt_out_state: opt.state, opt_out_kind: opt.kind, opt_out_raw: opt.raw, opt_out_note: opt.note,
    opt_out_hub_raw: opt.hubValue, opt_out_conflict: !!opt.conflict,
    opt_out_exceptions: opt.exceptions, owner_email: opt.email, owner_email_confirmed: false,
    review_reason, hh_job_id: input.hh_job_id ?? null,
    priority: input.priority && ["urgent", "high", "normal", "low"].includes(input.priority) ? input.priority : (mode === "urgent" ? "urgent" : "normal"),
    window_short: capped.windowShort, next_checkin_at: capped.nextCheckinAt,
    test: !!input.test || isTestName(input.property_name), created_by: input.created_by,
  };
  const { data: job, error } = await sb.from("fixcheck_jobs").insert(row).select("*").maybeSingle();
  if (error) throw new Error(error.message);
  await audit(job.id, input.created_by, "created", { status, opt: opt.kind, trade: trade.trade, due: due.label, window_short: capped.windowShort, emailQueued: false });
  const { data: open } = await sb.from("fixcheck_jobs").select("id, ref, property_key, property_name, trade, issue_text, status").eq("test", row.test).in("status", ["needs_review", "broadcast_pending", "broadcast", "assigned", "awaiting_parts", "overdue", "reopened"]);
  const similar = similarOpenJobs(job, open ?? []).map((j: any) => ({ id: j.id, ref: j.ref, status: j.status, trade: j.trade, issue_text: j.issue_text }));
  return { job, duplicate: false, due, similar };
}

async function jobBundle(id: string) {
  const { data: job } = await sb.from("fixcheck_jobs").select("*").eq("id", id).maybeSingle();
  if (!job) return null;
  const [{ data: offers }, { data: claims }, { data: attachments }, { data: invoices }, { data: auditRows }, { data: outbox }] = await Promise.all([
    sb.from("fixcheck_offers").select("*").eq("job_id", id),
    sb.from("fixcheck_claims").select("*").eq("job_id", id).order("claimed_at", { ascending: false }),
    sb.from("fixcheck_attachments").select("*").eq("job_id", id),
    sb.from("fixcheck_invoices").select("*").eq("job_id", id),
    sb.from("fixcheck_audit").select("*").eq("job_id", id).order("at", { ascending: false }).limit(80),
    sb.from("fixcheck_outbox").select("id, kind, channel, status, to_addr, subject, created_at, idempotency_key").eq("job_id", id),
  ]);
  let tradieStatus = null;
  if (job.claimed_by) {
    const { data: co } = await sb.from("fixcheck_contractors").select("id, name, strike_count, email").eq("id", job.claimed_by).maybeSingle();
    tradieStatus = co;
  }
  return { job, offers: offers ?? [], claims: claims ?? [], attachments: attachments ?? [], invoices: invoices ?? [], audit: auditRows ?? [], outbox: outbox ?? [], tradie: tradieStatus };
}

async function signedPhotos(paths: string[]) {
  const out: { path: string; url: string }[] = [];
  for (const path of paths.filter(Boolean).slice(0, 12)) {
    const { data } = await sb.storage.from(BUCKET).createSignedUrl(path, 3600);
    if (data?.signedUrl) out.push({ path, url: data.signedUrl });
  }
  return out;
}

async function intakeHousekeeper(actor: string, testOnly: boolean) {
  const since = new Date(Date.now() - 21 * 86400000).toISOString();
  let q = sb.from("qa_submissions").select("id, res, cleaner_name, submitted_at, maintenance, hh_maint_jobs").gte("submitted_at", since).not("maintenance", "is", null).order("submitted_at", { ascending: false }).limit(200);
  if (testOnly) q = q.like("res", "TEST-%");
  const { data: subs } = await q;
  const created: any[] = [];
  for (const s of subs ?? []) {
    const items = Array.isArray(s.maintenance) ? s.maintenance : [];
    if (!items.length) continue;
    const { data: cl } = await sb.from("qa_cleans").select("property_id, property_name, address").eq("res", s.res).maybeSingle();
    for (const m of items) {
      const n = Number(m?.n ?? 1);
      const key = `${s.id}:${n}`;
      const photos = (m.photos ?? []).map((p: any) => p.path).filter(Boolean);
      const r = await openJob({
        source: "hk", source_key: key, property_name: cl?.property_name || "Unknown property", property_id: cl?.property_id,
        issue_text: String(m?.text ?? ""), photos, urgent: !!m?.urgent, created_by: actor,
        test: String(s.res).startsWith("TEST-") || testOnly, hh_job_id: hhJobId(s.hh_maint_jobs, n),
      });
      if (!r.duplicate) created.push({ id: r.job.id, ref: r.job.ref, status: r.job.status });
    }
  }
  return created;
}

async function notifyTakenBack(job: any, contractorId: string | null, reason: string) {
  if (!contractorId) return;
  const { data: co } = await sb.from("fixcheck_contractors").select("email, name").eq("id", contractorId).maybeSingle();
  await queueOutbox({
    idempotency_key: `taken-back:${job.id}:${contractorId}:${job.claimed_at || job.miss_key || "open"}`,
    channel: "email", kind: "tradie_taken_back", to_addr: co?.email ?? null,
    subject: `FixCheck ${job.ref} taken back`,
    body: `${co?.name || "Tradie"}, job ${job.ref} at ${job.property_name} has been taken back (${reason}). Queued only; nothing was sent.`,
    job_id: job.id, test: job.test,
  });
}

async function offerJob(job: any, actor: string, contractorIds: string[] | null) {
  const pool = (await contractors()).filter((c: any) => job.test ? c.test : !c.test);
  const plan = matchPlan(String(job.trade ?? ""), String(job.suburb ?? ""), pool);
  const picked = contractorIds ?? [];
  let use = plan.matches;
  if (picked.length) use = pool.filter((c) => picked.includes(c.id));
  const allowed = reopenOfferIds(use.map((c) => c.id), job.missed_by);
  use = use.filter((c) => allowed.includes(c.id));
  if (!use.length) return { ok: false as const, needsManualPick: true, tradeMatches: plan.tradeMatches.filter((c) => c.id !== job.missed_by) };
  const reopenCount = Number(job.reopen_count) || 0;
  const copy = broadcastCopy({ trade: job.trade, issue_text: job.issue_text, property_name: job.property_name, suburb: job.suburb, due_label: `${job.due_mode} ${job.due_end}`, photos: job.photos });
  await sb.from("fixcheck_offers").update({ status: "expired" }).eq("job_id", job.id).in("status", ["offered", "accepted", "lost", "released"]);
  for (const c of use) {
    await sb.from("fixcheck_offers").upsert({ job_id: job.id, contractor_id: c.id, status: "offered" }, { onConflict: "job_id,contractor_id" });
    await queueOutbox({
      idempotency_key: offerRoundKey(job.id, c.id, reopenCount),
      channel: "email", kind: "tradie_broadcast", to_addr: c.email ?? null,
      subject: copy.subject, body: copy.body, payload: { trade: job.trade, suburb: job.suburb, photos: job.photos, ref: job.ref, reopen: reopenCount },
      job_id: job.id, test: job.test,
    });
  }
  const slack = await setting("slack_channel", null);
  await queueOutbox({
    idempotency_key: reopenCount > 0 ? `broadcast-slack:${job.id}:r${reopenCount}` : `broadcast-slack:${job.id}`,
    channel: "slack", kind: "slack_broadcast", to_addr: slack ? String(slack) : null,
    subject: copy.subject, body: copy.body, payload: { channel: slack, undecided: !slack },
    job_id: job.id, test: job.test,
  });
  const now = new Date().toISOString();
  await sb.from("fixcheck_jobs").update({
    status: "broadcast", broadcast_at: now, unclaimed_alert_key: null, claimed_by: null, claimed_at: null, updated_at: now,
  }).eq("id", job.id);
  await audit(job.id, actor, "broadcast", { tradies: use.map((c) => c.name), excluded: job.missed_by ?? null, reopen: reopenCount, sent: false });
  return { ok: true as const, offered: use.length };
}

async function runOverdue(actor: string) {
  const now = Date.now();
  const settings = await pilotSettings();
  const { data: jobs } = await sb.from("fixcheck_jobs").select("*").in("status", ["broadcast", "assigned", "reopened"]);
  const reopened: string[] = [];
  for (const j of jobs ?? []) {
    const stuck = j.status === "reopened" && !j.claimed_by && !(Number(j.reopen_count) > 0);
    if (!stuck && !shouldReopen(j, now)) continue;
    const key = stuck ? (j.miss_key || missKey(j)) : missKey(j);
    let missedBy = j.claimed_by ? String(j.claimed_by) : (j.missed_by ? String(j.missed_by) : null);
    if (stuck && !missedBy) {
      const { data: last } = await sb.from("fixcheck_claims").select("contractor_id").eq("job_id", j.id).order("claimed_at", { ascending: false }).limit(1).maybeSingle();
      missedBy = last?.contractor_id ? String(last.contractor_id) : null;
    }
    if (!stuck && shouldStrike(j)) {
      const { data: co } = await sb.from("fixcheck_contractors").select("strike_count, name").eq("id", j.claimed_by).maybeSingle();
      const strikes = (Number(co?.strike_count) || 0) + 1;
      await sb.from("fixcheck_contractors").update({ strike_count: strikes }).eq("id", j.claimed_by);
      await audit(j.id, actor, "strike", { contractor: co?.name, strikes, warn: strikes >= 3, miss_key: key });
    }
    if (!stuck && missedBy) await notifyTakenBack(j, missedBy, "not done by the due window");
    await sb.from("fixcheck_claims").update({ released_at: new Date().toISOString() }).eq("job_id", j.id).is("released_at", null);
    const reopenCount = (Number(j.reopen_count) || 0) + 1;
    const next = reopenNextStatus(settings.broadcast_requires_approval);
    await sb.from("fixcheck_jobs").update({
      status: next === "broadcast_pending" ? "broadcast_pending" : "reopened",
      claimed_by: null, claimed_at: null, miss_key: key, missed_by: missedBy, reopen_count: reopenCount,
      review_reason: next === "broadcast_pending" ? "Reopened after a missed window. Approve the rebroadcast." : "Reopened after a missed window.",
      updated_at: new Date().toISOString(),
    }).eq("id", j.id);
    await audit(j.id, actor, "reopened", { reason: "Not done by due window", missed_by: missedBy, approval: settings.broadcast_requires_approval });
    if (next === "broadcast") {
      const fresh = { ...j, missed_by: missedBy, reopen_count: reopenCount, claimed_by: null };
      const offered = await offerJob(fresh, actor, null);
      if (!offered.ok) {
        await sb.from("fixcheck_jobs").update({ status: "reopened", review_reason: "Reopened. No matching contractor left to offer. Pick tradies manually.", updated_at: new Date().toISOString() }).eq("id", j.id);
      }
    }
    reopened.push(j.ref);
  }
  return { reopened };
}

async function runUnclaimedAlerts(actor: string) {
  const now = Date.now();
  const settings = await pilotSettings();
  const { data: jobs } = await sb.from("fixcheck_jobs").select("*").eq("status", "broadcast").is("claimed_by", null);
  const alerts: string[] = [];
  for (const j of jobs ?? []) {
    const started = j.broadcast_at || j.updated_at;
    if (!unclaimedAlertDue({ ...j, broadcast_at: started }, now, settings.unclaimed_alert_urgent_minutes, settings.unclaimed_alert_minutes)) continue;
    const key = unclaimedPeriodKey(j.id, started);
    if (j.unclaimed_alert_key === key) continue;
    await queueOutbox({
      idempotency_key: key,
      channel: "email", kind: "unclaimed_alert",
      to_addr: settings.unclaimed_alert_to ? String(settings.unclaimed_alert_to) : null,
      subject: `Unclaimed FixCheck ${j.ref}`,
      body: `Job ${j.ref} at ${j.property_name} has sat unclaimed since ${started}. Queued only; nothing was sent.`,
      job_id: j.id, test: j.test,
    });
    await sb.from("fixcheck_jobs").update({ unclaimed_alert_key: key, broadcast_at: j.broadcast_at || started }).eq("id", j.id);
    await audit(j.id, actor, "unclaimed_alert", { key, sent: false });
    alerts.push(j.ref);
  }
  return { alerts };
}

async function runReminders(actor: string) {
  const now = Date.now();
  const { data: assigned } = await sb.from("fixcheck_jobs").select("*").eq("status", "assigned");
  let reminders = 0;
  for (const j of assigned ?? []) {
    if (!j.claimed_at || !reminderDue(j.claimed_at, now)) continue;
    const { data: co } = await sb.from("fixcheck_contractors").select("email, name").eq("id", j.claimed_by).maybeSingle();
    await queueOutbox({
      idempotency_key: `tradie-remind:${j.id}:${j.claimed_by}`,
      channel: "email", kind: "tradie_reminder", to_addr: co?.email ?? null,
      subject: `Reminder: FixCheck ${j.ref} still open`,
      body: `${co?.name || "Tradie"}, job ${j.ref}${j.hh_job_id ? " / HomHero " + j.hh_job_id : ""} at ${j.property_name} is still open. Due window ends ${j.due_end}. Queued only; nothing was sent.`,
      job_id: j.id, test: j.test,
    });
    reminders++;
  }
  const unclaimed = await runUnclaimedAlerts(actor);
  await audit(null, actor, "tick_reminders", { reminders, unclaimed: unclaimed.alerts.length });
  return { reminders, unclaimed_alerts: unclaimed.alerts };
}

async function signedOutboxRow(row: any) {
  const paths: string[] = [];
  const payload = row.payload || {};
  if (Array.isArray(payload.photos)) paths.push(...payload.photos.map(String));
  if (payload.path) paths.push(String(payload.path));
  if (row.job_id) {
    const { data: job } = await sb.from("fixcheck_jobs").select("photos, ref, hh_job_id, property_name").eq("id", row.job_id).maybeSingle();
    if (Array.isArray(job?.photos)) paths.push(...job.photos.map(String));
    const { data: atts } = await sb.from("fixcheck_attachments").select("path").eq("job_id", row.job_id);
    for (const a of atts ?? []) if (a.path) paths.push(String(a.path));
    const { data: inv } = await sb.from("fixcheck_invoices").select("path").eq("job_id", row.job_id);
    for (const a of inv ?? []) if (a.path) paths.push(String(a.path));
    row.job_ref = job?.ref ?? null;
    row.hh_job_id = job?.hh_job_id ?? null;
  }
  const attachments = [];
  for (const path of [...new Set(paths.filter(Boolean))].slice(0, 20)) {
    const { data } = await sb.storage.from(BUCKET).createSignedUrl(path, 3600);
    attachments.push({ path, signedUrl: data?.signedUrl ?? null });
  }
  return { ...row, attachments };
}

Deno.serve(async (req) => {
  const cors = corsFor(req);
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, "content-type": "application/json", "cache-control": "no-store" } });
  const fail = (m: string, status = 400) => json({ error: m }, status);
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") return fail("Use POST.", 405);
  const route = new URL(req.url).pathname.split("/").pop();
  let body: any = {};
  try { body = await req.json(); } catch { body = {}; }

  try {
    if (["intake-hk", "tick-overdue", "tick-reminders", "outbox-pending", "outbox-claim", "outbox-result"].includes(String(route))) {
      if (!(await syncKeyOk(req.headers.get("x-sync-key")))) return fail("Forbidden.", 403);
      if (route === "intake-hk") return json({ ok: true, created: await intakeHousekeeper("n8n", body.test === true) });
      if (route === "tick-overdue") return json({ ok: true, ...(await runOverdue("n8n")) });
      if (route === "tick-reminders") return json({ ok: true, ...(await runReminders("n8n")) });
      if (route === "outbox-pending") {
        const delivery = (await setting("delivery_enabled", false)) === true;
        const slack = await setting("slack_channel", null);
        const limit = Math.min(100, Math.max(1, Number(body.limit) || 100));
        const offset = Math.max(0, Number(body.offset) || 0);
        const { data } = await sb.from("fixcheck_outbox").select("*").eq("status", "queued").eq("test", false).order("created_at").range(0, 499);
        const rows = pendingOutboxRows(data ?? [], { slackChannel: slack, limit, offset });
        return json({ ok: true, delivery_enabled: delivery, rows, next_offset: offset + rows.length, note: "Delivery stays off until Ian approves n8n." });
      }
      if (route === "outbox-claim") {
        const delivery = (await setting("delivery_enabled", false)) === true;
        if (!delivery) return json({ ok: true, delivery_enabled: false, rows: [], note: "delivery_enabled is off. Nothing claimed." });
        const slack = String((await setting("slack_channel", null)) ?? "").trim();
        const { data, error } = await sb.rpc("fixcheck_outbox_claim", { p_limit: Math.min(100, Math.max(1, Number(body.limit) || 20)), p_allow_slack: !!slack });
        if (error) return fail("Could not claim outbox rows.", 500);
        const rows = [];
        for (const row of data ?? []) {
          if (!outboxDeliverable({ ...row, status: "queued" }, { deliveryEnabled: true, slackChannel: slack })) continue;
          rows.push(await signedOutboxRow(row));
        }
        return json({ ok: true, delivery_enabled: true, rows });
      }
      if (route === "outbox-result") {
        const key = String(body.idempotency_key ?? "");
        const result = String(body.status ?? "");
        if (!key) return fail("idempotency_key is required.");
        if (result !== "sent" && result !== "failed") return fail("status must be sent or failed.");
        const { data: row } = await sb.from("fixcheck_outbox").select("*").eq("idempotency_key", key).maybeSingle();
        if (!row) return fail("Not found.", 404);
        if (row.status !== "claimed" && row.status !== "failed") return fail("Row is not claimed.");
        const patch = result === "sent"
          ? { status: "sent", sent_at: new Date().toISOString(), last_error: null }
          : { status: "failed", failed_at: new Date().toISOString(), last_error: String(body.error ?? "").slice(0, 500) || "failed" };
        const { error } = await sb.from("fixcheck_outbox").update(patch).eq("id", row.id);
        if (error) return fail("Could not save result.", 500);
        return json({ ok: true });
      }
    }

    if (String(route).startsWith("tradie-")) {
      const who = await tradie(body.code);
      if (!who) return fail("That code is not right.", 403);
      const cid = who.contractor.id;
      if (route === "tradie-login") return json({ ok: true, name: who.name, trades: who.contractor.trades, areas: who.contractor.areas, strikes: who.contractor.strike_count });
      if (route === "tradie-jobs") {
        const { data: offers } = await sb.from("fixcheck_offers").select("job_id, status").eq("contractor_id", cid).in("status", ["offered", "accepted"]);
        const ids = [...new Set((offers ?? []).map((o: any) => o.job_id))];
        const { data: jobs } = ids.length ? await sb.from("fixcheck_jobs").select("*").in("id", ids) : { data: [] as any[] };
        const open = (jobs ?? []).filter((j: any) => (j.status === "broadcast" && j.missed_by !== cid) || j.claimed_by === cid);
        return json({ ok: true, name: who.name, strikes: who.contractor.strike_count, jobs: open.map((j: any) => ({
          id: j.id, ref: j.ref, property_name: j.property_name, suburb: j.suburb, trade: j.trade, issue_text: j.issue_text,
          due_mode: j.due_mode, due_start: j.due_start, due_end: j.due_end, status: j.status, photos: j.photos,
          mine: j.claimed_by === cid, parts_note: j.claimed_by === cid ? j.parts_note : null,
        })) });
      }
      if (route === "tradie-accept") {
        const id = String(body.id ?? "");
        const { data: offer } = await sb.from("fixcheck_offers").select("id, status").eq("job_id", id).eq("contractor_id", cid).maybeSingle();
        if (!offer || offer.status !== "offered") return fail("This job was not offered to you.", 403);
        const { data: pending } = await sb.from("fixcheck_jobs").select("missed_by, status").eq("id", id).maybeSingle();
        if (pending?.missed_by === cid) return fail("This job was taken back after a missed window.", 403);
        const parts = body.parts === true;
        const { data: claimed, error } = await sb.rpc("fixcheck_claim_job", { p_job: id, p_contractor: cid, p_parts: parts, p_note: clean(body.parts_note, 500) });
        if (error) return fail(error.message.includes("already_claimed") ? "Someone else accepted this job first." : "Could not accept.", 409);
        const job = Array.isArray(claimed) ? claimed[0] : claimed;
        await audit(id, who.name, "accepted", { parts });
        await queueOutbox({
          idempotency_key: `tradie-accept:${id}:${cid}`,
          channel: "email", kind: "tradie_accept", to_addr: who.contractor.email,
          subject: `Accepted: FixCheck ${job.ref}`,
          body: `You accepted ${job.ref} at ${job.property_name}. Access details can now be sent by the office. Queued only; nothing was sent.`,
          job_id: id, test: job.test,
        });
        return json({ ok: true, job });
      }
      if (route === "tradie-parts") {
        const id = String(body.id ?? "");
        const { data: job } = await sb.from("fixcheck_jobs").select("*").eq("id", id).eq("claimed_by", cid).maybeSingle();
        if (!job) return fail("Not your job.", 403);
        const proposed = parseDeadline(body.proposed_due_end);
        const patch: any = { status: "awaiting_parts", parts_note: clean(body.note, 500), updated_at: new Date().toISOString() };
        if (proposed) {
          patch.proposed_due_end = proposed;
          patch.proposed_due_by = who.name;
          patch.proposed_due_note = clean(body.note, 500) || "Parts delay";
        }
        await sb.from("fixcheck_jobs").update(patch).eq("id", id);
        await audit(id, who.name, "awaiting_parts", { note: clean(body.note, 500), proposed_due_end: proposed });
        return json({ ok: true, proposed: !!proposed });
      }
      if (route === "tradie-release") {
        const id = String(body.id ?? "");
        const { data: job } = await sb.from("fixcheck_jobs").select("*").eq("id", id).eq("claimed_by", cid).maybeSingle();
        if (!job) return fail("Not your job.", 403);
        await sb.from("fixcheck_claims").update({ released_at: new Date().toISOString() }).eq("job_id", id).is("released_at", null);
        await sb.from("fixcheck_jobs").update({ status: "broadcast", claimed_by: null, claimed_at: null, parts_note: null, updated_at: new Date().toISOString() }).eq("id", id);
        await sb.from("fixcheck_offers").update({ status: "offered" }).eq("job_id", id);
        await audit(id, who.name, "released", {});
        return json({ ok: true });
      }
      if (route === "tradie-upload") {
        const id = String(body.id ?? "");
        const { data: job } = await sb.from("fixcheck_jobs").select("id, claimed_by, ref").eq("id", id).maybeSingle();
        if (!job || job.claimed_by !== cid) return fail("Not your job.", 403);
        const kind = body.kind === "invoice" ? "invoice" : "completion";
        const ext = kind === "invoice" ? "pdf" : "jpg";
        const path = `fixcheck/${job.ref}/${kind}-${Date.now()}.${ext}`;
        const { data, error } = await sb.storage.from(BUCKET).createSignedUploadUrl(path);
        if (error) return fail("Could not start upload.", 500);
        return json({ ok: true, path, signedUrl: data.signedUrl, token: data.token });
      }
      if (route === "tradie-complete") {
        const id = String(body.id ?? "");
        const { data: job } = await sb.from("fixcheck_jobs").select("*").eq("id", id).eq("claimed_by", cid).maybeSingle();
        if (!job) return fail("Not your job.", 403);
        const photos = Array.isArray(body.photos) ? body.photos.map((p: unknown) => String(p)).filter(Boolean).slice(0, 8) : [];
        if (!photos.length) return fail("Add at least one completion photo.");
        for (const path of photos) await sb.from("fixcheck_attachments").insert({ job_id: id, kind: "completion", path, uploaded_by: who.name });
        if (body.invoice_path) {
          const invEmail = String(await setting("invoice_email", "phh@scans.homhero.com.au"));
          const outId = await queueOutbox({
            idempotency_key: `invoice:${id}`,
            channel: "email", kind: "invoice", to_addr: invEmail,
            subject: `${job.property_name} ${job.ref}${job.hh_job_id ? " HH" + job.hh_job_id : ""} invoice`,
            body: `Invoice for ${job.property_name}, FixCheck ${job.ref}${job.hh_job_id ? ", HomHero job " + job.hh_job_id : ""}. Queued only; nothing was sent.`,
            payload: { path: body.invoice_path, property: job.property_name, ref: job.ref, hh_job_id: job.hh_job_id ?? null },
            job_id: id, test: job.test,
          });
          await sb.from("fixcheck_invoices").insert({ job_id: id, path: String(body.invoice_path), uploaded_by: who.name, outbox_id: outId });
        }
        await sb.from("fixcheck_jobs").update({ status: "completed", completed_at: new Date().toISOString(), completed_note: clean(body.note, 1000), updated_at: new Date().toISOString() }).eq("id", id);
        await audit(id, who.name, "completed", { photos: photos.length, invoice: !!body.invoice_path });
        return json({ ok: true });
      }
      return fail("Not found.", 404);
    }

    const who = await staff(body.code);
    if (!who) return fail("That code is not right.", 403);

    if (route === "login") {
      const settings = await pilotSettings();
      return json({
        ok: true, name: who.name, view: who.view, admin: who.admin,
        can_approve_real: approvalGate({ test: false, staffName: who.name, approvers: settings.broadcast_approver_names, action: "approve" }).ok,
        approver_configured: Array.isArray(settings.broadcast_approver_names) && settings.broadcast_approver_names.length > 0,
      });
    }

    if (route === "board") {
      const test = body.test === true;
      const settings = await pilotSettings();
      await runUnclaimedAlerts(who.name);
      const { data: jobs, error } = await sb.from("fixcheck_jobs").select("*").eq("test", test).order("created_at", { ascending: false }).limit(500);
      if (error) return fail("FixCheck tables are not applied yet. " + error.message, 500);
      const { data: cos } = await sb.from("fixcheck_contractors").select("id, name, strike_count, trades, areas, test").eq("test", test);
      const cmap = new Map((cos ?? []).map((c: any) => [c.id, c]));
      const hhIds = [...new Set((jobs ?? []).map((j: any) => j.hh_job_id).filter(Boolean))];
      const hhStatus = new Map<number, string>();
      if (hhIds.length) {
        const { data: hh } = await sb.from("qa_maint_jobs").select("job_id, status").in("job_id", hhIds);
        for (const row of hh ?? []) hhStatus.set(Number(row.job_id), String(row.status ?? ""));
      }
      const views: Record<string, any[]> = { needs_review: [], broadcast: [], assigned: [], awaiting_parts: [], overdue: [], completed: [], opted_out: [] };
      const alerts: any[] = [];
      for (const j of jobs ?? []) {
        const similar = similarOpenJobs(j, jobs ?? []).map((s: any) => ({ id: s.id, ref: s.ref, status: s.status, trade: s.trade }));
        const started = j.broadcast_at || j.updated_at;
        const unclaimed = unclaimedAlertDue({ ...j, broadcast_at: started }, Date.now(), settings.unclaimed_alert_urgent_minutes, settings.unclaimed_alert_minutes);
        const card = {
          ...j,
          tradie: j.claimed_by ? cmap.get(j.claimed_by) ?? null : null,
          overdue: isOverdue(Date.now(), j.due_end, j.status),
          similar,
          unclaimed_alert: unclaimed,
          hh_status: j.hh_job_id ? hhStatus.get(Number(j.hh_job_id)) ?? null : null,
        };
        if (unclaimed) alerts.push({ id: j.id, ref: j.ref, property_name: j.property_name, due_mode: j.due_mode, broadcast_at: started });
        if (j.status === "needs_review" || j.status === "broadcast_pending") views.needs_review.push(card);
        else if (j.status === "broadcast") views.broadcast.push(card);
        else if (j.status === "assigned") views.assigned.push(card);
        else if (j.status === "awaiting_parts") views.awaiting_parts.push(card);
        else if (j.status === "reopened" || card.overdue) views.overdue.push(card);
        else if (j.status === "completed" || j.status === "closed") views.completed.push(card);
        else if (j.status === "opted_out" || (j.opt_out_kind === "yes" && j.owner_email_confirmed)) views.opted_out.push(card);
      }
      return json({
        ok: true, name: who.name, scope: test ? "test" : "real", views, alerts,
        settings: {
          broadcast_requires_approval: settings.broadcast_requires_approval,
          delivery_enabled: settings.delivery_enabled,
          slack_channel: settings.slack_channel,
          unclaimed_alert_urgent_minutes: settings.unclaimed_alert_urgent_minutes,
          unclaimed_alert_minutes: settings.unclaimed_alert_minutes,
          window_short_minutes: settings.window_short_minutes,
          approver_configured: Array.isArray(settings.broadcast_approver_names) && settings.broadcast_approver_names.length > 0,
        },
        can_approve_real: approvalGate({ test: false, staffName: who.name, approvers: settings.broadcast_approver_names, action: "approve" }).ok,
        can_manage: test || approvalGate({ test: false, staffName: who.name, approvers: settings.broadcast_approver_names, action: "manage" }).ok,
        contractors: cos ?? [],
      });
    }

    if (route === "job") {
      const bundle = await jobBundle(String(body.id ?? ""));
      if (!bundle) return fail("Not found.", 404);
      const { data: open } = await sb.from("fixcheck_jobs").select("id, ref, property_key, property_name, trade, issue_text, status").eq("test", !!bundle.job.test).in("status", ["needs_review", "broadcast_pending", "broadcast", "assigned", "awaiting_parts", "overdue", "reopened"]);
      const similar = similarOpenJobs(bundle.job, open ?? []).map((s: any) => ({ id: s.id, ref: s.ref, status: s.status, trade: s.trade, issue_text: s.issue_text }));
      const paths = [...(bundle.job.photos ?? []), ...(bundle.attachments ?? []).map((a: any) => a.path)];
      return json({ ok: true, ...bundle, similar, signed: await signedPhotos(paths) });
    }

    if (route === "create") {
      const property = clean(body.property, 200);
      const issue = clean(body.issue, 4000);
      if (!property || !issue) return fail("Add the property and the issue.");
      if (body.due_mode === "urgent" && body.guest_approval !== true) return fail("Urgent jobs need guest approval recorded.");
      let guestNote: string | null = null;
      if (body.guest_approval === true) {
        const note = guestNoteOk(body.guest_approval_note);
        if (!note.ok) return fail(note.error);
        guestNote = note.note;
      }
      const r = await openJob({
        source: "staff", property_name: property, property_id: body.property_id ?? null, issue_text: issue,
        photos: Array.isArray(body.photos) ? body.photos : [], urgent: body.due_mode === "urgent",
        due_mode: ["urgent", "occupied", "vacant"].includes(body.due_mode) ? body.due_mode : null,
        guest_approval: body.guest_approval === true, guest_approval_by: who.name, guest_approval_note: guestNote,
        created_by: who.name, test: body.test === true, priority: body.priority ?? null,
      });
      return json({ ok: true, job: r.job, duplicate: r.duplicate, similar: r.similar ?? [], warning: (r.similar ?? []).length ? "A similar job is already open at this property." : null });
    }

    if (route === "review") {
      const id = String(body.id ?? "");
      const { data: job } = await sb.from("fixcheck_jobs").select("*").eq("id", id).maybeSingle();
      if (!job) return fail("Not found.", 404);
      const patch: any = { updated_at: new Date().toISOString() };
      if (body.trade) patch.trade = clean(body.trade, 40);
      if (body.suburb) patch.suburb = clean(body.suburb, 80);
      if (body.due_mode && ["urgent", "occupied", "vacant"].includes(body.due_mode)) {
        const { stays, cleans } = await staysAndCleans(job.property_id);
        const nowMs = Date.now();
        const due = dueWindow({ mode: body.due_mode, nowMs, propertyId: String(job.property_id ?? ""), stays, cleans });
        const settings = await pilotSettings();
        const guest = body.guest_approval === true || job.guest_approval;
        const capped = capAttendanceWindow({
          start: due.start, end: due.end, mode: body.due_mode, guestApproval: !!guest,
          nextCheckinMs: nextCheckinMs(nowMs, String(job.property_id ?? ""), stays, cleans),
          nowMs, shortMinutes: settings.window_short_minutes,
        });
        patch.due_mode = body.due_mode; patch.due_start = capped.start; patch.due_end = capped.end;
        patch.window_short = capped.windowShort; patch.next_checkin_at = capped.nextCheckinAt;
      }
      if (body.guest_approval === true) {
        const note = guestNoteOk(body.guest_approval_note ?? job.guest_approval_note);
        if (!note.ok) return fail(note.error);
        patch.guest_approval = true; patch.guest_approval_by = who.name; patch.guest_approval_at = new Date().toISOString();
        patch.guest_approval_note = note.note;
      }
      if (body.clear_review === true && job.status === "needs_review" && job.opt_out_kind !== "yes") { patch.review_reason = null; }
      if (body.opt_out_decision === "dispatch" && (job.opt_out_kind === "conditional" || job.opt_out_kind === "unknown")) {
        patch.opt_out_kind = "no"; patch.opt_out_state = "clear"; patch.review_reason = "Staff cleared opt-out after review.";
      }
      if (body.opt_out_decision === "opt_out") {
        patch.opt_out_kind = "yes"; patch.opt_out_state = "opted_out";
        patch.review_reason = "Staff marked opted out. Confirm the owner email before anything is queued.";
      }
      await sb.from("fixcheck_jobs").update(patch).eq("id", id);
      await audit(id, who.name, "reviewed", patch);
      return json({ ok: true });
    }

    if (route === "confirm-owner-email") {
      const id = String(body.id ?? "");
      const { data: job } = await sb.from("fixcheck_jobs").select("*").eq("id", id).maybeSingle();
      if (!job) return fail("Not found.", 404);
      if (job.opt_out_kind !== "yes" && job.opt_out_state !== "opted_out") return fail("This job is not a clear owner opt-out.");
      const email = clean(body.email ?? job.owner_email, 200).toLowerCase();
      const check = ownerEmailForQueue({ confirmed: body.confirmed === true, email });
      if (!check.ok) return fail(check.error || "Confirm the owner email.");
      await queueOutbox({
        idempotency_key: `owner-optout:${job.id}`,
        channel: "email", kind: "owner_optout", to_addr: email,
        subject: `${job.property_name} - Maintenance ${job.ref}`,
        body: `Owner opted out. Job ${job.ref} at ${job.property_name}.\n\n${job.issue_text}\n\nPhotos stay in FixCheck. This row is queued only; nothing was sent.`,
        payload: { job: job.ref, photos: job.photos, confirmedBy: who.name },
        job_id: job.id, test: job.test,
      });
      await sb.from("fixcheck_jobs").update({
        status: "opted_out", owner_email: email, owner_email_confirmed: true,
        owner_email_confirmed_by: who.name, owner_email_confirmed_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }).eq("id", id);
      await audit(id, who.name, "owner_email_confirmed", { email, queued: true, sent: false });
      return json({ ok: true, queued: true, sent: false });
    }

    if (route === "match") {
      const id = String(body.id ?? "");
      const { data: job } = await sb.from("fixcheck_jobs").select("*").eq("id", id).maybeSingle();
      if (!job) return fail("Not found.", 404);
      const plan = matchPlan(String(job.trade ?? ""), String(job.suburb ?? ""), (await contractors()).filter((c: any) => job.test ? c.test : !c.test));
      const matches = plan.matches.filter((c) => c.id !== job.missed_by);
      const tradeMatches = plan.tradeMatches.filter((c) => c.id !== job.missed_by);
      return json({ ok: true, matches, tradeMatches, needsManualPick: matches.length === 0 });
    }

    if (route === "broadcast" || route === "approve-broadcast") {
      const id = String(body.id ?? "");
      const { data: job } = await sb.from("fixcheck_jobs").select("*").eq("id", id).maybeSingle();
      if (!job) return fail("Not found.", 404);
      if (job.opt_out_kind === "yes" || job.opt_out_state === "opted_out" || job.status === "opted_out") return fail("Owner opted out. Do not dispatch.");
      if (job.opt_out_kind === "conditional" || job.opt_out_kind === "unknown") return fail("Opt-out is conditional or unknown. Review it first.");
      if (job.due_mode === "urgent" && !job.guest_approval) return fail("Urgent jobs need guest approval recorded.");
      const settings = await pilotSettings();
      const needApproval = settings.broadcast_requires_approval;
      if (route === "broadcast" && needApproval) {
        await sb.from("fixcheck_jobs").update({ status: "broadcast_pending", updated_at: new Date().toISOString() }).eq("id", id);
        await audit(id, who.name, "broadcast_pending", { approval: true });
        return json({ ok: true, pending: true });
      }
      if (route === "approve-broadcast") {
        const allowed = gate(who, job, settings.broadcast_approver_names, "approve");
        if (!allowed.ok) return fail(allowed.error, 403);
      }
      const picked = Array.isArray(body.contractor_ids) ? body.contractor_ids.map(String) : [];
      const offered = await offerJob(job, who.name, picked.length ? picked : null);
      if (!offered.ok) return json({ ok: false, error: "No area match. Pick tradies manually.", needsManualPick: true, tradeMatches: offered.tradeMatches }, 409);
      return json({ ok: true, offered: offered.offered, pending: false });
    }

    if (route === "intake") return json({ ok: true, created: await intakeHousekeeper(who.name, body.test === true) });

    if (route === "seed-test") {
      const props = [
        { property_key: "testfixcheckhouse", property_id: "TEST-P1", property_name: "TEST-FixCheck House", suburb: "Callala Beach", address: "1 TEST St, Callala Beach", area: "Callala Beach", rules: {}, test: true },
        { property_key: "testoptouthouse", property_id: "TEST-P2", property_name: "TEST-OptOut House", suburb: "Culburra Beach", address: "2 TEST St, Culburra Beach", area: "Culburra Beach", rules: {}, test: true },
        { property_key: "testreviewhouse", property_id: "TEST-P3", property_name: "TEST-Review House", suburb: "Currarong", address: "3 TEST St, Currarong", area: "Currarong", rules: {}, test: true },
      ];
      await sb.from("fixcheck_properties").upsert(props, { onConflict: "property_key" });
      const cos = [
        { id: "11111111-1111-4111-8111-111111111111", name: "TEST-Plumber Callala", email: "test-plumber@example.test", trades: ["plumbing"], areas: ["Callala Beach", "Callala Bay"], exclude_areas: ["Currarong"], active: true, strike_count: 0, test: true },
        { id: "22222222-2222-4222-8222-222222222222", name: "TEST-Electrician Coast", email: "test-elec@example.test", trades: ["electrical"], areas: ["Callala Beach", "Culburra Beach", "Currarong"], exclude_areas: [], active: true, strike_count: 1, test: true },
        { id: "33333333-3333-4333-8333-333333333333", name: "TEST-Handyman South", email: "test-handy@example.test", trades: ["handyman", "carpentry/building"], areas: ["Callala Beach"], exclude_areas: [], active: true, strike_count: 2, test: true },
        { id: "44444444-4444-4444-8444-444444444444", name: "TEST-Plumber No Area", email: "test-plumber-noarea@example.test", trades: ["Plumber"], trades_raw: ["Plumber"], areas: [], exclude_areas: [], active: true, strike_count: 0, test: true },
      ];
      await sb.from("fixcheck_contractors").upsert(cos, { onConflict: "id" });
      await sb.from("fixcheck_tradie_codes").upsert([
        { code: "900001", contractor_id: cos[0].id, tradie_name: cos[0].name, active: true },
        { code: "900002", contractor_id: cos[1].id, tradie_name: cos[1].name, active: true },
        { code: "900003", contractor_id: cos[2].id, tradie_name: cos[2].name, active: true },
        { code: "900004", contractor_id: cos[3].id, tradie_name: cos[3].name, active: true },
      ], { onConflict: "code" });
      const samples = [
        { property: "TEST-FixCheck House", property_id: "TEST-P1", issue: "Kitchen tap is leaking and the drain is slow.", owner: { maint_opt_out: false, maint_opt_out_raw: "No" }, due: "vacant" as DueMode },
        { property: "TEST-OptOut House", property_id: "TEST-P2", issue: "Power point sparking in laundry.", owner: { maint_opt_out: true, maint_opt_out_raw: "Yes", email: "test-owner-optout@example.test" }, due: "vacant" as DueMode },
        { property: "TEST-Review House", property_id: "TEST-P3", issue: "Power point not working in kitchen.", owner: { maint_opt_out: true, maint_opt_out_raw: "Yes - Call Wayne Parrot for electrical issues.", maint_opt_out_note: "Call Wayne Parrot for electrical issues.", email: "test-owner-review@example.test" }, due: "occupied" as DueMode },
        { property: "TEST-Review House", property_id: "TEST-P3", issue: "Owner electrician note.", owner: { maint_opt_out_raw: "Owner is an electrician. He will do Electrical work.", email: "test-owner-free@example.test" }, due: "vacant" as DueMode },
        { property: "TEST-FixCheck House", property_id: "TEST-P1", issue: "Bathroom light globe needs changing.", owner: { maint_opt_out: false, maint_opt_out_raw: "No" }, due: "urgent" as DueMode },
      ];
      const made = [];
      for (const s of samples) {
        const r = await openJob({
          source: "staff", source_key: `seed:${s.property}:${s.issue.slice(0, 24)}`, property_name: s.property, property_id: s.property_id,
          issue_text: s.issue, due_mode: s.due, urgent: s.due === "urgent", guest_approval: s.due === "urgent",
          guest_approval_by: who.name, guest_approval_note: s.due === "urgent" ? "TEST guest, phone, seed" : null,
          created_by: who.name, test: true, ownerOverride: s.owner,
        });
        made.push({ ref: r.job.ref, status: r.job.status, duplicate: r.duplicate });
      }
      await audit(null, who.name, "seed_test", { made });
      return json({ ok: true, made, note: "TEST- data only. No messages sent." });
    }

    if (route === "settings") {
      const settings = await pilotSettings();
      return json({
        ok: true,
        broadcast_requires_approval: settings.broadcast_requires_approval,
        delivery_enabled: settings.delivery_enabled,
        slack_channel: settings.slack_channel,
        unclaimed_alert_urgent_minutes: settings.unclaimed_alert_urgent_minutes,
        unclaimed_alert_minutes: settings.unclaimed_alert_minutes,
        window_short_minutes: settings.window_short_minutes,
        approver_configured: Array.isArray(settings.broadcast_approver_names) && settings.broadcast_approver_names.length > 0,
      });
    }
    if (route === "settings-save") {
      const settings = await pilotSettings();
      const allowed = gate(who, null, settings.broadcast_approver_names, "settings");
      if (!allowed.ok) return fail(allowed.error, 403);
      if (typeof body.broadcast_requires_approval === "boolean") {
        await sb.from("fixcheck_settings").upsert({ key: "broadcast_requires_approval", value: body.broadcast_requires_approval, updated_by: who.name, updated_at: new Date().toISOString() });
      }
      if (body.unclaimed_alert_urgent_minutes != null) {
        const n = Math.max(1, Math.min(24 * 60, Number(body.unclaimed_alert_urgent_minutes) || 30));
        await sb.from("fixcheck_settings").upsert({ key: "unclaimed_alert_urgent_minutes", value: n, updated_by: who.name, updated_at: new Date().toISOString() });
      }
      if (body.unclaimed_alert_minutes != null) {
        const n = Math.max(1, Math.min(7 * 24 * 60, Number(body.unclaimed_alert_minutes) || 240));
        await sb.from("fixcheck_settings").upsert({ key: "unclaimed_alert_minutes", value: n, updated_by: who.name, updated_at: new Date().toISOString() });
      }
      await audit(null, who.name, "settings", {
        broadcast_requires_approval: body.broadcast_requires_approval,
        unclaimed_alert_urgent_minutes: body.unclaimed_alert_urgent_minutes,
        unclaimed_alert_minutes: body.unclaimed_alert_minutes,
      });
      return json({ ok: true });
    }
    if (route === "audit") {
      const { data } = await sb.from("fixcheck_audit").select("*").order("at", { ascending: false }).limit(100);
      return json({ ok: true, rows: data ?? [] });
    }
    if (route === "photo-url") {
      const path = `fixcheck/staff/${Date.now()}-${clean(body.name, 40) || "photo"}.jpg`;
      const { data, error } = await sb.storage.from(BUCKET).createSignedUploadUrl(path);
      if (error) return fail("Could not start upload.", 500);
      return json({ ok: true, path, signedUrl: data.signedUrl });
    }
    if (route === "tick") return json({ ok: true, ...(await runOverdue(who.name)), ...(await runReminders(who.name)) });

    if (route === "edit-job") {
      const id = String(body.id ?? "");
      const { data: job } = await sb.from("fixcheck_jobs").select("*").eq("id", id).maybeSingle();
      if (!job) return fail("Not found.", 404);
      const settings = await pilotSettings();
      const allowed = gate(who, job, settings.broadcast_approver_names, "manage");
      if (!allowed.ok) return fail(allowed.error, 403);
      const patch: any = { updated_at: new Date().toISOString() };
      if (body.trade) patch.trade = clean(body.trade, 40);
      if (body.priority && ["urgent", "high", "normal", "low"].includes(body.priority)) patch.priority = body.priority;
      if (body.due_end) {
        const end = parseDeadline(body.due_end);
        if (!end) return fail("Deadline must be a Sydney date and time.");
        const { stays, cleans } = await staysAndCleans(job.property_id);
        const nowMs = Date.now();
        const capped = capAttendanceWindow({
          start: job.due_start || new Date(nowMs).toISOString(), end, mode: job.due_mode || "vacant",
          guestApproval: !!job.guest_approval,
          nextCheckinMs: nextCheckinMs(nowMs, String(job.property_id ?? ""), stays, cleans),
          nowMs, shortMinutes: settings.window_short_minutes,
        });
        patch.due_end = capped.end; patch.due_start = capped.start;
        patch.window_short = capped.windowShort; patch.next_checkin_at = capped.nextCheckinAt;
      }
      await sb.from("fixcheck_jobs").update(patch).eq("id", id);
      await audit(id, who.name, "edited", patch);
      return json({ ok: true, window_short: !!patch.window_short });
    }

    if (route === "reassign") {
      const id = String(body.id ?? "");
      const contractorId = String(body.contractor_id ?? "");
      const { data: job } = await sb.from("fixcheck_jobs").select("*").eq("id", id).maybeSingle();
      if (!job) return fail("Not found.", 404);
      const settings = await pilotSettings();
      const allowed = gate(who, job, settings.broadcast_approver_names, "manage");
      if (!allowed.ok) return fail(allowed.error, 403);
      const { data: co } = await sb.from("fixcheck_contractors").select("*").eq("id", contractorId).maybeSingle();
      if (!co || !co.active) return fail("Pick an active contractor.");
      if (!!co.test !== !!job.test) return fail("TEST and real contractors stay separate.");
      if (job.claimed_by) await notifyTakenBack(job, String(job.claimed_by), "reassigned");
      await sb.from("fixcheck_claims").update({ released_at: new Date().toISOString() }).eq("job_id", id).is("released_at", null);
      const { error } = await sb.from("fixcheck_claims").insert({ job_id: id, contractor_id: contractorId });
      if (error) return fail("Could not keep a single open claim.", 409);
      await sb.from("fixcheck_offers").upsert({ job_id: id, contractor_id: contractorId, status: "accepted" }, { onConflict: "job_id,contractor_id" });
      await sb.from("fixcheck_jobs").update({
        status: "assigned", claimed_by: contractorId, claimed_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      }).eq("id", id);
      await audit(id, who.name, "reassigned", { from: job.claimed_by, to: contractorId });
      return json({ ok: true });
    }

    if (route === "close") {
      const id = String(body.id ?? "");
      const reason = clean(body.reason, 500);
      if (reason.length < 4) return fail("Add a close reason.");
      const { data: job } = await sb.from("fixcheck_jobs").select("*").eq("id", id).maybeSingle();
      if (!job) return fail("Not found.", 404);
      const settings = await pilotSettings();
      const allowed = gate(who, job, settings.broadcast_approver_names, "manage");
      if (!allowed.ok) return fail(allowed.error, 403);
      if (job.claimed_by) await notifyTakenBack(job, String(job.claimed_by), "closed");
      await sb.from("fixcheck_claims").update({ released_at: new Date().toISOString() }).eq("job_id", id).is("released_at", null);
      await sb.from("fixcheck_jobs").update({
        status: "closed", claimed_by: null, claimed_at: null, closed_reason: reason, closed_by: who.name,
        closed_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      }).eq("id", id);
      await audit(id, who.name, "closed", { reason });
      return json({ ok: true });
    }

    if (route === "propose-deadline") {
      const id = String(body.id ?? "");
      const { data: job } = await sb.from("fixcheck_jobs").select("*").eq("id", id).maybeSingle();
      if (!job) return fail("Not found.", 404);
      if (job.status !== "awaiting_parts") return fail("A revised deadline can be proposed only while the job is awaiting parts.");
      const end = parseDeadline(body.proposed_due_end);
      if (!end) return fail("Proposed deadline must be a Sydney date and time.");
      await sb.from("fixcheck_jobs").update({
        proposed_due_end: end, proposed_due_by: who.name, proposed_due_note: clean(body.note, 300) || null,
        updated_at: new Date().toISOString(),
      }).eq("id", id);
      await audit(id, who.name, "deadline_proposed", { proposed_due_end: end });
      return json({ ok: true, applied: false });
    }

    if (route === "approve-deadline" || route === "reject-deadline") {
      const id = String(body.id ?? "");
      const { data: job } = await sb.from("fixcheck_jobs").select("*").eq("id", id).maybeSingle();
      if (!job) return fail("Not found.", 404);
      const settings = await pilotSettings();
      const allowed = gate(who, job, settings.broadcast_approver_names, "approve");
      if (!allowed.ok) return fail(allowed.error, 403);
      if (!job.proposed_due_end) return fail("No revised deadline is waiting.");
      if (route === "reject-deadline") {
        await sb.from("fixcheck_jobs").update({ proposed_due_end: null, proposed_due_by: null, proposed_due_note: null, updated_at: new Date().toISOString() }).eq("id", id);
        await audit(id, who.name, "deadline_rejected", { proposed_due_end: job.proposed_due_end });
        return json({ ok: true, applied: false });
      }
      const { stays, cleans } = await staysAndCleans(job.property_id);
      const nowMs = Date.now();
      const capped = capAttendanceWindow({
        start: job.due_start || new Date(nowMs).toISOString(), end: job.proposed_due_end, mode: job.due_mode || "vacant",
        guestApproval: !!job.guest_approval,
        nextCheckinMs: nextCheckinMs(nowMs, String(job.property_id ?? ""), stays, cleans),
        nowMs, shortMinutes: settings.window_short_minutes,
      });
      await sb.from("fixcheck_jobs").update({
        due_end: capped.end, due_start: capped.start, window_short: capped.windowShort, next_checkin_at: capped.nextCheckinAt,
        proposed_due_end: null, proposed_due_by: null, proposed_due_note: null, updated_at: new Date().toISOString(),
      }).eq("id", id);
      await audit(id, who.name, "deadline_approved", { due_end: capped.end, window_short: capped.windowShort });
      return json({ ok: true, applied: true, due_end: capped.end });
    }

    if (route === "kpis") {
      const test = body.test === true;
      const { data: jobs } = await sb.from("fixcheck_jobs").select("status, created_at, completed_at, due_end, claimed_by, test").eq("test", test);
      const kpis = buildKpis(jobs ?? [], Date.now());
      const { data: cos } = await sb.from("fixcheck_contractors").select("id, name, strike_count, test").eq("test", test);
      const names = new Map((cos ?? []).map((c: any) => [c.id, c]));
      return json({
        ok: true, scope: test ? "test" : "real",
        kpis: {
          ...kpis,
          contractors: kpis.contractors.map((c) => ({ ...c, name: names.get(c.id)?.name ?? "Contractor", strikes: names.get(c.id)?.strike_count ?? 0 })),
        },
      });
    }

    if (route === "similar") {
      const property = clean(body.property, 200);
      const issue = clean(body.issue, 4000);
      const test = body.test === true;
      const { data: open } = await sb.from("fixcheck_jobs").select("id, ref, property_key, property_name, trade, issue_text, status").eq("test", test).in("status", ["needs_review", "broadcast_pending", "broadcast", "assigned", "awaiting_parts", "overdue", "reopened"]);
      const similar = similarOpenJobs({ property_name: property, property_key: property.toLowerCase().replace(/[^a-z0-9]+/g, ""), trade: body.trade ?? null, issue_text: issue, status: "needs_review" }, open ?? []);
      return json({ ok: true, similar: similar.map((s: any) => ({ id: s.id, ref: s.ref, status: s.status, trade: s.trade, issue_text: s.issue_text })), warning: similar.length ? "A similar job is already open at this property." : null });
    }

    return fail("Not found.", 404);
  } catch (e: any) {
    const msg = String(e?.message ?? e);
    if (/fixcheck_|does not exist|schema cache/i.test(msg)) return fail("FixCheck tables are not applied yet. Ask Ian before any live migration.", 500);
    return fail(msg.slice(0, 200), 500);
  }
});
