// PHH Clean Check - cover-api (Supabase Edge Function, Deno). v1.3, 3 Dec 2026 (Slack #phh-housekeeping post, pick someone who said yes in Slack).
// v1.2, 15 Nov 2026 (test requests hidden from real housekeepers). Live slug cover-api, staging cover-api-staging (same code).
// Cover shifts (Ian, 13 Nov: "build it on staging ... I want a pick button").
// The office asks for cover on a clean, chosen housekeepers get a phone ping and a card in the app, they tap
// "I can do it" or "Can't this time", the office picks one (not first come, first served). Pick queues the HomHero change
// (n8n "PHH Clean Check - Cover Assign" sets the clean's cleaner in HomHero; Clean Check never touches bookings or blocks).
// 3 Dec (Ian): the ask can also go to Slack #phh-housekeeping in the CST cover-shift format (n8n "PHH Clean Check - Cover to Slack"
// posts it from qa_cover_requests.slack_status = 'pending'; pick / cancel add a thread reply). Test requests go to Ian's DM only.
// Routes (POST, JSON):
//   office (office/staff code, not maintenance, or the shared office code):
//     /cleans {code, date, test?}            -> cleans that day that can be covered
//     /candidates {code, res, test?}         -> clean details + housekeepers (local to the suburb, cleans that day, phone on)
//     /create {code, res, fee, note, to[], slack?, test?} -> request + pings (+ Slack post when slack: true; to[] may then be empty)
//     /board {code, test?}                   -> open and recent requests with answers
//     /people {code, test?}                  -> every housekeeper (for "someone who said yes in Slack")
//     /pick {code, id, cleaner_id, outside?} -> assign; queues the HomHero change (test requests never reach HomHero)
//     /cancel {code, id}
//   housekeeper (cleaner code; team members act for their lead):
//     /mine {code}                           -> open requests sent to me + ones I was picked for (last 2 days)
//     /answer {code, id, answer: yes|no, note?}
// Pings: until qa_secrets cover_push_live = 'on', only tester codes (TEST1-3) get pings. TEST- bookings only ever go to testers.
// HomHero: until qa_secrets cover_hh_live = 'on', Pick says "Change the cleaner in HomHero by hand" (Cover Assign not used).
import { createClient } from "jsr:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const ORIGINS = ["https://analysis-maker.github.io", "https://professionalholidayhomes.com.au"];
const SUBJECT = "https://professionalholidayhomes.com.au";
const FROM = "Professional Holiday Homes";
const TESTERS = ["TEST1", "TEST2", "TEST3"];
const isOwnerClean = (name: unknown) => /\(owners?\)/i.test(String(name ?? ""));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const clean = (s: unknown, n: number) => String(s ?? "").replace(/[\u0000-\u001f]+/g, " ").trim().slice(0, n);
const sydToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney" }).format(new Date());
const dayLabel = (d: string) => { const x = new Date(d + "T12:00:00Z"); return x.toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).replace(",", ""); };
const suburbOf = (a: unknown) => { const p = String(a ?? "").split(",").map((s) => s.trim()).filter(Boolean); return p.length > 1 ? p[p.length - 1].replace(/\s+(NSW|ACT|VIC|QLD)\b.*$/i, "").replace(/\s+\d{4}$/, "").trim() : ""; };
const money = (f: unknown) => (f === null || f === undefined || f === "" || isNaN(Number(f))) ? "" : "$" + Number(f).toFixed(Number(f) % 1 ? 2 : 0);

function corsFor(req: Request) {
  const o = req.headers.get("origin") ?? "";
  return { "access-control-allow-origin": ORIGINS.includes(o) ? o : ORIGINS[0], "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "content-type", "vary": "origin" };
}

let vapidReady = false;
async function vapid() {
  if (vapidReady) return;
  const { data } = await sb.from("qa_secrets").select("name, value").in("name", ["vapid_public", "vapid_private"]);
  const m = new Map((data ?? []).map((r: any) => [r.name, r.value]));
  if (!m.get("vapid_public") || !m.get("vapid_private")) throw new Error("no vapid keys");
  webpush.setVapidDetails(SUBJECT, m.get("vapid_public")!, m.get("vapid_private")!);
  vapidReady = true;
}
async function sendTo(sub: { endpoint: string; p256dh: string; auth: string }, payload: Record<string, unknown>) {
  await vapid();
  try {
    await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, JSON.stringify(payload), { TTL: 6 * 3600, urgency: "high" });
    await sb.from("qa_push_subs").update({ last_sent_at: new Date().toISOString(), last_error: null }).eq("endpoint", sub.endpoint);
    return true;
  } catch (e: any) {
    const code = Number(e?.statusCode ?? 0);
    await sb.from("qa_push_subs").update({ last_error: `${code} ${String(e?.body ?? e?.message ?? e).slice(0, 200)}`, ...(code === 404 || code === 410 ? { active: false } : {}) }).eq("endpoint", sub.endpoint);
    return false;
  }
}
async function pushLive() {
  const { data } = await sb.from("qa_secrets").select("value").eq("name", "cover_push_live").maybeSingle();
  return String(data?.value ?? "") === "on";
}
// One ping to one housekeeper (lead id). Returns {devices, note}.
async function ping(cid: string, body: string, url: string, tag: string, live: boolean) {
  if (!live && !TESTERS.includes(cid)) return { devices: 0, note: "trial: testers only for now" };
  const { data: phones } = await sb.from("qa_push_subs").select("endpoint, p256dh, auth").eq("active", true).eq("role", "cleaner").eq("cleaner_id", cid);
  if (!(phones ?? []).length) return { devices: 0, note: "notifications not on" };
  let ok = 0;
  for (const p of phones ?? []) if (await sendTo(p, { title: FROM, body, url, tag })) ok++;
  return { devices: ok, note: ok ? "sent" : "send failed" };
}

async function officeWho(code: unknown): Promise<string | null> {
  const c = String(code ?? "").replace(/\s+/g, "");
  if (!/^\d{4,10}$/.test(c)) return null;
  const { data: st } = await sb.from("qa_staff_codes").select("active, view, staff_name").eq("code", c).maybeSingle();
  if (st && st.active && st.view !== "maintenance") return st.staff_name || "Office";
  const { data: cl } = await sb.from("qa_cleaner_codes").select("cleaner_id, active").eq("code", c).maybeSingle();
  return cl && cl.active && cl.cleaner_id === "*" ? "Office" : null;
}
async function cleanerWho(code: unknown): Promise<{ id: string; name: string } | null> {
  const c = String(code ?? "").replace(/\s+/g, "");
  if (!/^\d{4,10}$/.test(c)) return null;
  const { data: k } = await sb.from("qa_cleaner_codes").select("cleaner_id, cleaner_name, member_name, team_of, active").eq("code", c).maybeSingle();
  if (!k || !k.active || k.cleaner_id === "*") return null;
  return { id: String(k.team_of || k.cleaner_id), name: String(k.member_name || k.cleaner_name || "") };
}
// Real housekeepers (lead rows with a HomHero id) plus testers when asked.
async function housekeepers(test: boolean) {
  const { data } = await sb.from("qa_cleaner_codes").select("cleaner_id, cleaner_name, active, team_of").eq("active", true).is("team_of", null);
  return (data ?? []).filter((k: any) => (/^\d+$/.test(String(k.cleaner_id)) && !isOwnerClean(k.cleaner_name)) || (test && TESTERS.includes(String(k.cleaner_id))))
    .map((k: any) => ({ id: String(k.cleaner_id), name: String(k.cleaner_name || "") }));
}
// Everyone HomHero knows as an active housekeeper (Slack replies can come from people without a Clean Check code yet).
async function everyone(test: boolean) {
  const out = new Map<string, string>();
  for (const h of await housekeepers(test)) out.set(h.id, h.name);
  const { data } = await sb.from("qa_hh_cleaners").select("cleaner_id, name, active, owner").eq("active", true);
  for (const k of data ?? []) if (!k.owner && /^\d+$/.test(String(k.cleaner_id)) && !isOwnerClean(k.name) && !out.has(String(k.cleaner_id))) out.set(String(k.cleaner_id), String(k.name || ""));
  return [...out.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
}

Deno.serve(async (req) => {
  const cors = corsFor(req);
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, "content-type": "application/json", "cache-control": "no-store" } });
  const fail = (msg: string, status = 400) => json({ error: msg }, status);
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") return fail("Use POST.", 405);
  const route = new URL(req.url).pathname.split("/").pop();
  let body: any = {};
  try { body = await req.json(); } catch { body = {}; }
  const test = body.test === true;

  // ---------------- housekeeper ----------------
  if (route === "mine" || route === "answer") {
    const me = await cleanerWho(body.code);
    if (!me) { await sleep(500); return fail("Not available.", 403); }
    if (route === "mine") {
      const today = sydToday();
      const { data: rec } = await sb.from("qa_cover_recipients").select("request_id, answer").eq("cleaner_id", me.id);
      const ids = (rec ?? []).map((r: any) => r.request_id);
      if (!ids.length) return json({ open: [], won: [] });
      const ans = new Map((rec ?? []).map((r: any) => [r.request_id, r.answer]));
      const { data: reqs } = await sb.from("qa_cover_requests").select("id, res, property_name, suburb, clean_date, back_to_back, guests, bedrooms, bathrooms, fee, note, status, assigned_cleaner_id, assigned_at, test").in("id", ids).gte("clean_date", today);
      const open: any[] = [], won: any[] = [];
      for (const r of reqs ?? []) {
        if ((r.test || String(r.res).startsWith("TEST-")) && !TESTERS.includes(me.id)) continue; // test requests never show to real housekeepers (v1.2, 15 Nov)
        const card = { id: r.id, property: r.property_name, suburb: r.suburb, date: r.clean_date, day: dayLabel(r.clean_date), backToBack: r.back_to_back, guests: r.guests, bedrooms: r.bedrooms, bathrooms: r.bathrooms, fee: money(r.fee), note: r.note || "", answer: ans.get(r.id) || null };
        if (r.status === "open") open.push(card);
        else if (r.status === "assigned" && r.assigned_cleaner_id === me.id && r.assigned_at && Date.now() - new Date(r.assigned_at).getTime() < 2 * 86400000) won.push(card);
      }
      open.sort((a, b) => String(a.date).localeCompare(String(b.date)));
      return json({ open, won });
    }
    const id = String(body.id ?? ""); const answer = String(body.answer ?? "");
    if (!/^[0-9a-f-]{36}$/.test(id) || !["yes", "no"].includes(answer)) return fail("Bad request.");
    const { data: r } = await sb.from("qa_cover_requests").select("status").eq("id", id).maybeSingle();
    if (!r) return fail("Not available.", 404);
    if (r.status !== "open") return json({ ok: false, closed: true, message: "This one has already been sorted. Thanks anyway." });
    const { data: up } = await sb.from("qa_cover_recipients").update({ answer, answered_at: new Date().toISOString(), note: clean(body.note, 300) || null }).eq("request_id", id).eq("cleaner_id", me.id).select("request_id");
    if (!(up ?? []).length) return fail("Not available.", 404);
    return json({ ok: true });
  }

  // ---------------- office ----------------
  const who = await officeWho(body.code);
  if (!who) { await sleep(500); return fail("Not available.", 403); }

  if (route === "cleans") {
    const date = String(body.date ?? "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < sydToday()) return fail("Pick today or a later date.");
    const { data } = await sb.from("qa_cleans").select("res, property_name, address, cleaner_id, cleaner_name, back_to_back, hh_status, hh_cleaned_at").eq("clean_date", date).order("property_name");
    const { data: open } = await sb.from("qa_cover_requests").select("res, status").eq("clean_date", date).in("status", ["open", "assigned"]);
    const st = new Map((open ?? []).map((o: any) => [o.res, o.status]));
    const rows = (data ?? []).filter((c: any) => c.hh_status !== "Cancelled" && !c.hh_cleaned_at && !isOwnerClean(c.cleaner_name) && (test || !String(c.res).startsWith("TEST-")))
      .map((c: any) => ({ res: c.res, property: c.property_name, suburb: suburbOf(c.address), cleaner: c.cleaner_name || "", backToBack: !!c.back_to_back, cover: st.get(c.res) || null }));
    return json({ date, day: dayLabel(date), cleans: rows });
  }

  if (route === "people") {
    return json({ people: await everyone(test) });
  }

  if (route === "candidates") {
    const res = String(body.res ?? "");
    const { data: c } = await sb.from("qa_cleans").select("res, property_name, address, clean_date, cleaner_id, cleaner_name, back_to_back, guests_adults, guests_children, bedrooms, bathrooms, hh_status").eq("res", res).maybeSingle();
    if (!c || c.hh_status === "Cancelled") return fail("That clean isn't in Clean Check.", 404);
    const suburb = suburbOf(c.address);
    const since = new Date(Date.now() - 120 * 86400000).toISOString().slice(0, 10);
    const hks = (await housekeepers(test || res.startsWith("TEST-"))).filter((h) => !res.startsWith("TEST-") || TESTERS.includes(h.id));
    const { data: recent } = suburb ? await sb.from("qa_cleans").select("cleaner_id").gte("clean_date", since).ilike("address", `%${suburb}%`).limit(5000) : { data: [] as any[] };
    const local = new Map<string, number>(); for (const r of recent ?? []) local.set(String(r.cleaner_id), (local.get(String(r.cleaner_id)) ?? 0) + 1);
    const { data: day } = await sb.from("qa_cleans").select("cleaner_id, hh_status").eq("clean_date", c.clean_date);
    const busy = new Map<string, number>(); for (const r of day ?? []) if (r.hh_status !== "Cancelled") busy.set(String(r.cleaner_id), (busy.get(String(r.cleaner_id)) ?? 0) + 1);
    const { data: subs } = await sb.from("qa_push_subs").select("cleaner_id").eq("active", true).eq("role", "cleaner");
    const phones = new Set((subs ?? []).map((s: any) => String(s.cleaner_id)));
    const list = hks.filter((h) => h.id !== String(c.cleaner_id ?? ""))
      .map((h) => ({ id: h.id, name: h.name, local: local.get(h.id) ?? 0, cleansThatDay: busy.get(h.id) ?? 0, phone: phones.has(h.id), tester: TESTERS.includes(h.id) }))
      .sort((a, b) => (b.local - a.local) || a.name.localeCompare(b.name));
    const guests = (Number(c.guests_adults) || 0) + (Number(c.guests_children) || 0);
    return json({ clean: { res: c.res, property: c.property_name, address: c.address || "", suburb, date: c.clean_date, day: dayLabel(c.clean_date), cleaner: c.cleaner_name || "", cleanerId: c.cleaner_id || "", backToBack: !!c.back_to_back, guests: guests || null, bedrooms: c.bedrooms, bathrooms: c.bathrooms }, housekeepers: list, live: await pushLive() });
  }

  if (route === "create") {
    const res = String(body.res ?? "");
    const { data: c } = await sb.from("qa_cleans").select("res, property_name, address, clean_date, cleaner_id, cleaner_name, back_to_back, guests_adults, guests_children, bedrooms, bathrooms, hh_status, hh_cleaned_at").eq("res", res).maybeSingle();
    if (!c || c.hh_status === "Cancelled") return fail("That clean isn't in Clean Check.", 404);
    if (c.hh_cleaned_at) return fail("That clean is already done in HomHero.");
    if (String(c.clean_date) < sydToday()) return fail("That clean is in the past.");
    const isTest = res.startsWith("TEST-") || test;
    const slack = body.slack === true;
    const pool = new Map((await housekeepers(isTest)).map((h) => [h.id, h.name]));
    const to = [...new Set((Array.isArray(body.to) ? body.to : []).map((x: unknown) => String(x)))].filter((id) => pool.has(id) && id !== String(c.cleaner_id ?? "") && (!res.startsWith("TEST-") || TESTERS.includes(id)));
    if (!to.length && !slack) return fail("Tick at least one housekeeper to ask, or post it in Slack.");
    const fee = body.fee === "" || body.fee === null || body.fee === undefined ? null : Number(body.fee);
    if (fee !== null && (!isFinite(fee) || fee < 0 || fee > 5000)) return fail("Check the fee.");
    const guests = (Number(c.guests_adults) || 0) + (Number(c.guests_children) || 0);
    const row = { res, property_name: c.property_name, address: c.address, suburb: suburbOf(c.address), clean_date: c.clean_date, back_to_back: !!c.back_to_back, guests: guests || null, bedrooms: c.bedrooms, bathrooms: c.bathrooms, fee, note: clean(body.note, 300) || null, prev_cleaner_id: c.cleaner_id, prev_cleaner_name: c.cleaner_name, created_by: who, test: isTest, slack_status: slack ? "pending" : null };
    const { data: ins, error } = await sb.from("qa_cover_requests").insert(row).select("id").maybeSingle();
    if (error || !ins) return fail(/duplicate|unique/i.test(error?.message ?? "") ? "There's already an open cover request for this clean." : "Couldn't save that. Try again.", 409);
    const live = await pushLive();
    const text = `Cover needed: ${c.property_name}${row.suburb ? ", " + row.suburb : ""}, ${dayLabel(c.clean_date)}.${fee !== null ? " " + money(fee) + "." : ""}${row.back_to_back ? " Back to back." : ""} Tap if you can do it.`;
    const results: any[] = [];
    for (const id of to) {
      const p = await ping(id, text, "./?cover=1", `phhcc-cover-${ins.id}`, live);
      results.push({ request_id: ins.id, cleaner_id: id, name: pool.get(id), devices: p.devices, pinged_at: p.devices ? new Date().toISOString() : null, ping_note: p.note });
    }
    if (results.length) await sb.from("qa_cover_recipients").insert(results);
    return json({ ok: true, id: ins.id, asked: results.length, pinged: results.filter((r) => r.devices > 0).length, noPhone: results.filter((r) => r.ping_note === "notifications not on").map((r) => r.name), trial: !live, text, slack: slack ? (isTest ? "Test: goes to Ian's Slack DM, not the channel." : "Posting in #phh-housekeeping within 2 minutes.") : null });
  }

  if (route === "board") {
    const from = new Date(Date.now() - 14 * 86400000).toISOString().slice(0, 10);
    let q = sb.from("qa_cover_requests").select("*").gte("clean_date", from).order("clean_date", { ascending: true }).limit(200);
    if (!test) q = q.eq("test", false);
    const { data: reqs } = await q;
    const ids = (reqs ?? []).map((r: any) => r.id);
    const { data: recs } = ids.length ? await sb.from("qa_cover_recipients").select("*").in("request_id", ids) : { data: [] as any[] };
    const by = new Map<string, any[]>(); for (const r of recs ?? []) { const a = by.get(r.request_id) ?? []; a.push({ id: r.cleaner_id, name: r.name, answer: r.answer, answeredAt: r.answered_at, note: r.note, pinged: r.devices > 0, pingNote: r.ping_note }); by.set(r.request_id, a); }
    const order = (a: any) => a.answer === "yes" ? 0 : a.answer === null ? 1 : 2;
    return json({ live: await pushLive(), requests: (reqs ?? []).map((r: any) => ({ id: r.id, res: r.res, property: r.property_name, suburb: r.suburb, address: r.address, date: r.clean_date, day: dayLabel(r.clean_date), backToBack: r.back_to_back, guests: r.guests, fee: money(r.fee), note: r.note, status: r.status, prevCleaner: r.prev_cleaner_name, createdBy: r.created_by, createdAt: r.created_at, assignedName: r.assigned_name, assignedBy: r.assigned_by, assignedAt: r.assigned_at, hhStatus: r.hh_status, hhNote: r.hh_note, test: r.test, slack: r.slack_status, slackNote: r.slack_note, answers: (by.get(r.id) ?? []).sort((a, b) => order(a) - order(b) || String(a.name).localeCompare(String(b.name))) })) });
  }

  if (route === "pick" || route === "cancel") {
    const id = String(body.id ?? "");
    if (!/^[0-9a-f-]{36}$/.test(id)) return fail("Bad request.");
    const { data: r } = await sb.from("qa_cover_requests").select("*").eq("id", id).maybeSingle();
    if (!r) return fail("Not available.", 404);
    if (r.status !== "open") return fail(r.status === "assigned" ? `Already given to ${r.assigned_name}.` : "That request was cancelled.", 409);
    if (route === "cancel") {
      await sb.from("qa_cover_requests").update({ status: "cancelled", cancelled_by: who, cancelled_at: new Date().toISOString(), updated_at: new Date().toISOString(), slack_follow: r.slack_status ? "cancelled" : null }).eq("id", id).eq("status", "open");
      return json({ ok: true });
    }
    const cid = String(body.cleaner_id ?? "");
    let { data: rec } = await sb.from("qa_cover_recipients").select("cleaner_id, name, answer").eq("request_id", id).eq("cleaner_id", cid).maybeSingle();
    if (!rec && body.outside === true) {
      // 3 Dec: someone who put their hand up in Slack (not asked in the app). Recorded as a yes "in Slack".
      const isTestReq = r.test || String(r.res).startsWith("TEST-");
      const p = (await everyone(isTestReq)).find((x) => x.id === cid && (!isTestReq || TESTERS.includes(x.id)));
      if (!p) return fail("Pick a housekeeper from the list.");
      if (cid === String(r.prev_cleaner_id ?? "")) return fail("That's the housekeeper who already has this clean.");
      const ins = { request_id: id, cleaner_id: cid, name: p.name, answer: "yes", answered_at: new Date().toISOString(), note: "Said yes in Slack", devices: 0, ping_note: "asked in Slack" };
      await sb.from("qa_cover_recipients").insert(ins);
      rec = { cleaner_id: cid, name: p.name, answer: "yes" };
    }
    if (!rec) return fail("Pick someone who was asked.");
    if (r.test && !TESTERS.includes(cid)) return fail("Test requests can only go to testers.");
    // The automatic HomHero change (n8n Cover Assign) runs only once qa_secrets cover_hh_live = 'on'; until then the office changes it by hand.
    const { data: hf } = await sb.from("qa_secrets").select("value").eq("name", "cover_hh_live").maybeSingle();
    const hhLive = String(hf?.value ?? "") === "on";
    const isTestReq = r.test || String(r.res).startsWith("TEST-") || !/^\d+$/.test(cid);
    const hh = isTestReq || !hhLive ? "skipped" : "pending";
    const hhNote = isTestReq ? "Test request, HomHero not changed." : hhLive ? "Waiting to change the cleaner in HomHero." : "Change the cleaner in HomHero by hand.";
    const now = new Date().toISOString();
    const { data: up } = await sb.from("qa_cover_requests").update({ status: "assigned", assigned_cleaner_id: cid, assigned_name: rec.name, assigned_by: who, assigned_at: now, hh_status: hh, hh_note: hhNote, updated_at: now, slack_follow: r.slack_status ? "covered" : null }).eq("id", id).eq("status", "open").select("id");
    if (!(up ?? []).length) return fail("Someone else just sorted this one. Refresh.", 409);
    const live = await pushLive();
    const p = await ping(cid, `You've got it: ${r.property_name}, ${dayLabel(r.clean_date)}. Thanks for covering. It'll show in your cleans for that day.`, "./?cover=1", `phhcc-cover-${id}`, live);
    // Let the others who said yes know it's covered (no ping for people who didn't answer or said no).
    const { data: others } = await sb.from("qa_cover_recipients").select("cleaner_id").eq("request_id", id).eq("answer", "yes").neq("cleaner_id", cid);
    let told = 0;
    for (const o of others ?? []) { const q = await ping(String(o.cleaner_id), `${r.property_name}, ${dayLabel(r.clean_date)} is covered now. Thanks for putting your hand up.`, "./", `phhcc-cover-${id}`, live); if (q.devices) told++; }
    return json({ ok: true, hhStatus: hh, pinged: p.devices > 0, pingNote: p.note, othersTold: told, trial: !live });
  }

  return fail("Not found.", 404);
});
