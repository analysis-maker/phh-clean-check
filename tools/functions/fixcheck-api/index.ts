// PHH FixCheck - fixcheck-api (Supabase Edge Function, Deno). STAGING ONLY until Ian says go live.
// Staff dashboard + first-come tradie portal. Personal numeric codes. HomHero is not called.
// Occupancy comes from qa_stay_info and qa_cleans. Nothing is emailed or posted to Slack:
// messages are written to fixcheck_outbox with idempotency keys. delivery_enabled stays false.
//
// Staff (qa_staff_codes), POST JSON {code, ...}:
//   /login /board /job /create /review /confirm-owner-email /match /broadcast /approve-broadcast
//   /intake /seed-test /settings /settings-save /audit /photo-url /tick
// Tradie (fixcheck_tradie_codes):
//   /tradie-login /tradie-jobs /tradie-accept /tradie-parts /tradie-release /tradie-complete /tradie-upload
// n8n (header x-sync-key), still no send:
//   /intake-hk /tick-overdue /tick-reminders /outbox-pending /outbox-claim /outbox-result
import { createClient } from "jsr:@supabase/supabase-js@2";
import {
  broadcastCopy, categoriseTrade, dueWindow, hhJobId, inferDueMode, isOverdue, isTestName,
  locationConfidence, matchPlan, missKey, needsReview, occupancyAt, outboxDeliverable, ownerEmailForQueue,
  pendingOutboxRows, reminderDue, routeOptOut, shouldReopen, shouldStrike,
  stripAccess, suburbOf, type Contractor, type DueMode,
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
  created_by: string;
  test?: boolean;
  ownerOverride?: any;
  hh_job_id?: number | null;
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
  const due = dueWindow({ mode, nowMs: Date.now(), propertyId: String(snap.property_id ?? ""), stays, cleans });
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
    status, opt_out_state: opt.state, opt_out_kind: opt.kind, opt_out_raw: opt.raw, opt_out_note: opt.note,
    opt_out_hub_raw: opt.hubValue, opt_out_conflict: !!opt.conflict,
    opt_out_exceptions: opt.exceptions, owner_email: opt.email, owner_email_confirmed: false,
    review_reason, hh_job_id: input.hh_job_id ?? null,
    test: !!input.test || isTestName(input.property_name), created_by: input.created_by,
  };
  const { data: job, error } = await sb.from("fixcheck_jobs").insert(row).select("*").maybeSingle();
  if (error) throw new Error(error.message);
  await audit(job.id, input.created_by, "created", { status, opt: opt.kind, trade: trade.trade, due: due.label, emailQueued: false });
  return { job, duplicate: false, due };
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

async function runOverdue(actor: string) {
  const now = Date.now();
  const { data: jobs } = await sb.from("fixcheck_jobs").select("*").in("status", ["broadcast", "assigned", "reopened"]);
  const reopened: string[] = [];
  for (const j of jobs ?? []) {
    if (!shouldReopen(j, now)) continue;
    const key = missKey(j);
    if (shouldStrike(j)) {
      const { data: co } = await sb.from("fixcheck_contractors").select("strike_count, name").eq("id", j.claimed_by).maybeSingle();
      const strikes = (Number(co?.strike_count) || 0) + 1;
      await sb.from("fixcheck_contractors").update({ strike_count: strikes }).eq("id", j.claimed_by);
      await audit(j.id, actor, "strike", { contractor: co?.name, strikes, warn: strikes >= 3, miss_key: key });
    }
    await sb.from("fixcheck_jobs").update({ status: "reopened", claimed_by: null, claimed_at: null, miss_key: key, updated_at: new Date().toISOString() }).eq("id", j.id);
    await sb.from("fixcheck_claims").update({ released_at: new Date().toISOString() }).eq("job_id", j.id).is("released_at", null);
    await audit(j.id, actor, "reopened", { reason: "Not done by due window" });
    reopened.push(j.ref);
  }
  return { reopened };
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
  await audit(null, actor, "tick_reminders", { reminders });
  return { reminders };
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
        const open = (jobs ?? []).filter((j: any) => j.status === "broadcast" || j.claimed_by === cid);
        return json({ ok: true, name: who.name, strikes: who.contractor.strike_count, jobs: open.map((j: any) => ({
          id: j.id, ref: j.ref, property_name: j.property_name, suburb: j.suburb, trade: j.trade, issue_text: j.issue_text,
          due_mode: j.due_mode, due_start: j.due_start, due_end: j.due_end, status: j.status, photos: j.photos,
          mine: j.claimed_by === cid, parts_note: j.claimed_by === cid ? j.parts_note : null,
        })) });
      }
      if (route === "tradie-accept") {
        const id = String(body.id ?? "");
        const { data: offer } = await sb.from("fixcheck_offers").select("id").eq("job_id", id).eq("contractor_id", cid).maybeSingle();
        if (!offer) return fail("This job was not offered to you.", 403);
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
        await sb.from("fixcheck_jobs").update({ status: "awaiting_parts", parts_note: clean(body.note, 500), updated_at: new Date().toISOString() }).eq("id", id);
        await audit(id, who.name, "awaiting_parts", { note: clean(body.note, 500) });
        return json({ ok: true });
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

    if (route === "login") return json({ ok: true, name: who.name, view: who.view, admin: who.admin });

    if (route === "board") {
      const test = body.test === true;
      let q = sb.from("fixcheck_jobs").select("*").order("created_at", { ascending: false }).limit(400);
      if (test) q = q.eq("test", true);
      const { data: jobs, error } = await q;
      if (error) return fail("FixCheck tables are not applied yet. " + error.message, 500);
      const { data: cos } = await sb.from("fixcheck_contractors").select("id, name, strike_count, trades, areas, test");
      const cmap = new Map((cos ?? []).map((c: any) => [c.id, c]));
      const views: Record<string, any[]> = { needs_review: [], broadcast: [], assigned: [], awaiting_parts: [], overdue: [], completed: [], opted_out: [] };
      for (const j of jobs ?? []) {
        const card = { ...j, tradie: j.claimed_by ? cmap.get(j.claimed_by) ?? null : null, overdue: isOverdue(Date.now(), j.due_end, j.status) };
        if (j.status === "needs_review" || j.status === "broadcast_pending") views.needs_review.push(card);
        else if (j.status === "broadcast") views.broadcast.push(card);
        else if (j.status === "assigned") views.assigned.push(card);
        else if (j.status === "awaiting_parts") views.awaiting_parts.push(card);
        else if (j.status === "reopened" || card.overdue) views.overdue.push(card);
        else if (j.status === "completed" || j.status === "closed") views.completed.push(card);
        else if (j.status === "opted_out" || (j.opt_out_kind === "yes" && j.owner_email_confirmed)) views.opted_out.push(card);
      }
      const settings = {
        broadcast_requires_approval: (await setting("broadcast_requires_approval", true)) !== false,
        delivery_enabled: (await setting("delivery_enabled", false)) === true,
        slack_channel: await setting("slack_channel", null),
      };
      return json({ ok: true, name: who.name, views, settings, contractors: cos ?? [] });
    }

    if (route === "job") {
      const bundle = await jobBundle(String(body.id ?? ""));
      if (!bundle) return fail("Not found.", 404);
      const paths = [...(bundle.job.photos ?? []), ...(bundle.attachments ?? []).map((a: any) => a.path)];
      return json({ ok: true, ...bundle, signed: await signedPhotos(paths) });
    }

    if (route === "create") {
      const property = clean(body.property, 200);
      const issue = clean(body.issue, 4000);
      if (!property || !issue) return fail("Add the property and the issue.");
      if (body.due_mode === "urgent" && body.guest_approval !== true) return fail("Urgent jobs need guest approval recorded.");
      const r = await openJob({
        source: "staff", property_name: property, property_id: body.property_id ?? null, issue_text: issue,
        photos: Array.isArray(body.photos) ? body.photos : [], urgent: body.due_mode === "urgent",
        due_mode: ["urgent", "occupied", "vacant"].includes(body.due_mode) ? body.due_mode : null,
        guest_approval: body.guest_approval === true, guest_approval_by: who.name, created_by: who.name, test: body.test === true,
      });
      return json({ ok: true, job: r.job, duplicate: r.duplicate });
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
        const due = dueWindow({ mode: body.due_mode, nowMs: Date.now(), propertyId: String(job.property_id ?? ""), stays, cleans });
        patch.due_mode = body.due_mode; patch.due_start = due.start; patch.due_end = due.end;
      }
      if (body.guest_approval === true) { patch.guest_approval = true; patch.guest_approval_by = who.name; patch.guest_approval_at = new Date().toISOString(); }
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
      return json({ ok: true, ...plan, needsManualPick: plan.needsManualPick });
    }

    if (route === "broadcast" || route === "approve-broadcast") {
      const id = String(body.id ?? "");
      const { data: job } = await sb.from("fixcheck_jobs").select("*").eq("id", id).maybeSingle();
      if (!job) return fail("Not found.", 404);
      if (job.opt_out_kind === "yes" || job.opt_out_state === "opted_out" || job.status === "opted_out") return fail("Owner opted out. Do not dispatch.");
      if (job.opt_out_kind === "conditional" || job.opt_out_kind === "unknown") return fail("Opt-out is conditional or unknown. Review it first.");
      if (job.due_mode === "urgent" && !job.guest_approval) return fail("Urgent jobs need guest approval recorded.");
      const needApproval = (await setting("broadcast_requires_approval", true)) !== false;
      if (route === "broadcast" && needApproval) {
        await sb.from("fixcheck_jobs").update({ status: "broadcast_pending", updated_at: new Date().toISOString() }).eq("id", id);
        await audit(id, who.name, "broadcast_pending", { approval: true });
        return json({ ok: true, pending: true });
      }
      const pool = (await contractors()).filter((c: any) => job.test ? c.test : !c.test);
      const plan = matchPlan(String(job.trade ?? ""), String(job.suburb ?? ""), pool);
      const picked = Array.isArray(body.contractor_ids) ? body.contractor_ids.map(String) : [];
      let use = plan.matches;
      if (picked.length) use = pool.filter((c) => picked.includes(c.id));
      if (!use.length) return json({ ok: false, error: "No area match. Pick tradies manually.", needsManualPick: true, tradeMatches: plan.tradeMatches }, 409);
      const copy = broadcastCopy({ trade: job.trade, issue_text: job.issue_text, property_name: job.property_name, suburb: job.suburb, due_label: `${job.due_mode} ${job.due_end}`, photos: job.photos });
      for (const c of use) {
        await sb.from("fixcheck_offers").upsert({ job_id: id, contractor_id: c.id, status: "offered" }, { onConflict: "job_id,contractor_id" });
        await queueOutbox({
          idempotency_key: `broadcast:${id}:${c.id}`,
          channel: "email", kind: "tradie_broadcast", to_addr: c.email ?? null,
          subject: copy.subject, body: copy.body, payload: { trade: job.trade, suburb: job.suburb, photos: job.photos, ref: job.ref },
          job_id: id, test: job.test,
        });
      }
      const slack = await setting("slack_channel", null);
      await queueOutbox({
        idempotency_key: `broadcast-slack:${id}`,
        channel: "slack", kind: "slack_broadcast", to_addr: slack ? String(slack) : null,
        subject: copy.subject, body: copy.body, payload: { channel: slack, undecided: !slack },
        job_id: id, test: job.test,
      });
      await sb.from("fixcheck_jobs").update({ status: "broadcast", updated_at: new Date().toISOString() }).eq("id", id);
      await audit(id, who.name, "broadcast", { tradies: use.map((c) => c.name), sent: false });
      return json({ ok: true, offered: use.length, pending: false });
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
          guest_approval_by: who.name, created_by: who.name, test: true, ownerOverride: s.owner,
        });
        made.push({ ref: r.job.ref, status: r.job.status, duplicate: r.duplicate });
      }
      await audit(null, who.name, "seed_test", { made });
      return json({ ok: true, made, note: "TEST- data only. No messages sent." });
    }

    if (route === "settings") {
      return json({
        ok: true,
        broadcast_requires_approval: (await setting("broadcast_requires_approval", true)) !== false,
        delivery_enabled: (await setting("delivery_enabled", false)) === true,
        slack_channel: await setting("slack_channel", null),
      });
    }
    if (route === "settings-save") {
      if (typeof body.broadcast_requires_approval === "boolean") {
        await sb.from("fixcheck_settings").upsert({ key: "broadcast_requires_approval", value: body.broadcast_requires_approval, updated_by: who.name, updated_at: new Date().toISOString() });
      }
      await audit(null, who.name, "settings", { broadcast_requires_approval: body.broadcast_requires_approval });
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
    return fail("Not found.", 404);
  } catch (e: any) {
    const msg = String(e?.message ?? e);
    if (/fixcheck_|does not exist|schema cache/i.test(msg)) return fail("FixCheck tables are not applied yet. Ask Ian before any live migration.", 500);
    return fail(msg.slice(0, 200), 500);
  }
});
