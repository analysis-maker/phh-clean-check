// PHH Clean Check - attn-api-staging (5 Dec 2026, Clean Check "do it for me" upgrades, A8). STAGING ONLY.
// Copy of attn-api v1 (deployed 16 Nov; source saved in tools/functions/attn-api) so staging can change without touching live.
// Same data tables as live (one Clean Check database), so every write here is a real write. Changes from attn-api v1:
//  - Lockout (qa_login_fails, source "attn"): 8 wrong tries of one code, or 30 from one IP, in 15 minutes (v3: per code, 5 Dec).
//  - POST /handle_batch {code, items:[{res, keys[], note}]} (max 450 items, one per key from attn-auto-staging) -> {ok, done}: one upsert instead of 150 calls.
//  - "With CST" / "Waiting on housekeeper" (qa_attn_states): a parked card leaves the open list until reopen_at, then comes back
//    with state.reopened = true. Handling a card clears its state.
//  - Test office codes (staff name starting "TEST") never write: handle / handle_batch / undo answer {ok, dry:true}.
// PHH Clean Check - attn-api (16 Nov 2026, Bella via Ian): the office "Needs attention" queue. Every open item from the last
// few days on one screen, across properties, one card per clean, each AI flag shown with the photo it came from, so nobody has
// to open each clean and scroll the photos. One function for staging and live (the page decides who sees it). Office codes only.
//   POST /queue  {code, days?=7 (1-14), handled?=false} -> {ok, name, items:[card], counts}
//   POST /handle {code, res, keys[], note?, agree?(true|false), submissionId?} -> {ok}   (also ticks the Slack post, so
//        #cleancheck-attention gets its "Handled by" reply, and saves "AI was right / wrong" when agree is given)
//   POST /undo   {code, res} -> {ok}
//   POST /noclean {code, id, decision:"approve"|"decline", note?} -> {ok, status, res}   (14 Dec, Summer: "No clean needed" requests)
// noclean items (14 Dec, staging): a housekeeper asked "No clean needed?" with a reason (qa_noclean_requests). Pending ones are red;
//   while pending or approved, that clean is not shown as a missed check. Test requests (TEST- bookings / testers) show on staging only.
// 30 Dec (staging, Bella): extra guests (with a photo) and housekeeper notes count as handled once the CST inbox email has gone (qa_alerts).
// Items: ai (AI review not "to standard"), note (housekeeper's note to the office), guests (more guests than booked), missed
// (done in HomHero with no clean check, housekeeper live on Clean Check). TEST- bookings, testers and owner cleans never show.
import { createClient } from "jsr:@supabase/supabase-js@2";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const BUCKET = "clean-photos";
const ORIGINS = ["https://analysis-maker.github.io", "https://professionalholidayhomes.com.au", "https://www.professionalholidayhomes.com.au"];
const corsFor = (req: Request) => {
  const o = req.headers.get("origin") ?? "";
  return { "access-control-allow-origin": ORIGINS.includes(o) ? o : ORIGINS[0], "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "content-type", "vary": "origin" };
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ipOf = (req: Request) => String(req.headers.get("x-forwarded-for") ?? req.headers.get("cf-connecting-ip") ?? "").split(",")[0].trim().slice(0, 60) || "unknown";
// Lockout (5 Dec, Ian: "fix the lockout to per code"): 8 wrong tries of the SAME code in 15 min lock that code; a loose 30-per-IP cap
// stops brute force without locking the office Wi-Fi after a few typos. Codes are never stored: only an HMAC (keyed with the server secret).
const LOCK_CODE = 8, LOCK_IP = 30, LOCK_MIN = 15;
async function codeHash(c: string) {
  if (!c) return null;
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "x"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const s = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode("attn:" + c));
  return [...new Uint8Array(s)].map((x) => x.toString(16).padStart(2, "0")).join("").slice(0, 40);
}
async function locked(ip: string, ch: string | null) {
  const since = new Date(Date.now() - LOCK_MIN * 60000).toISOString();
  const { count: ipN } = await sb.from("qa_login_fails").select("id", { count: "exact", head: true }).eq("ip", ip).eq("source", "attn").gte("at", since);
  if ((ipN ?? 0) >= LOCK_IP) return true;
  if (!ch) return false;
  const { count: cN } = await sb.from("qa_login_fails").select("id", { count: "exact", head: true }).eq("code_hash", ch).eq("source", "attn").gte("at", since);
  return (cN ?? 0) >= LOCK_CODE;
}
const noteFail = (ip: string, ch: string | null) => sb.from("qa_login_fails").insert({ ip, source: "attn", code_hash: ch });
const isTestStaff = (n: string) => /^test/i.test(n);
const sydDate = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney" }).format(new Date(ms));
const isOwner = (s: unknown) => /\(owners?\)/i.test(String(s ?? ""));
const isTester = (id: unknown, name: unknown) => /^TEST/i.test(String(id ?? "")) || String(id ?? "") === "*" || /^test/i.test(String(name ?? ""));

async function staff(code: unknown) {
  const c = String(code ?? "").replace(/\s+/g, "");
  if (!/^\d{4,10}$/.test(c)) { await sleep(600); return null; }
  const { data } = await sb.from("qa_staff_codes").select("staff_name, active, view").eq("code", c).maybeSingle();
  if (!data || !data.active || String(data.view ?? "office") === "maintenance") { await sleep(600); return null; }
  return { code: c, name: String(data.staff_name) };
}
const chunk = <T,>(a: T[], n: number) => { const o: T[][] = []; for (let i = 0; i < a.length; i += n) o.push(a.slice(i, i + n)); return o; };
async function inList(table: string, cols: string, col: string, vals: string[], extra?: (q: any) => any) {
  const out: any[] = [];
  for (const part of chunk([...new Set(vals)], 150)) {
    if (!part.length) continue;
    let q = sb.from(table).select(cols).in(col, part);
    if (extra) q = extra(q);
    const { data } = await q;
    out.push(...(data ?? []));
  }
  return out;
}

Deno.serve(async (req) => {
  const cors = corsFor(req);
  const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "content-type": "application/json", "cache-control": "no-store" } });
  const fail = (m: string, s = 400) => json({ error: m }, s);
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") return fail("Use POST.", 405);
  const route = new URL(req.url).pathname.split("/").pop() ?? "";
  let body: any = {};
  try { body = await req.json(); } catch { return fail("Bad request."); }
  const ip = ipOf(req);
  const ch = await codeHash(String(body.code ?? "").replace(/\s+/g, ""));
  if (await locked(ip, ch)) return fail("Too many wrong tries. Wait 15 minutes, then try again.", 429);
  const who = await staff(body.code);
  if (!who) { await noteFail(ip, ch); return fail("Sign in again with your office code.", 403); }
  const dry = isTestStaff(who.name);
  const clearState = (res: string[], by: string) => res.length ? sb.from("qa_attn_states").update({ cleared_at: new Date().toISOString(), cleared_by: by }).in("res", res).is("cleared_at", null) : null;

  if (route === "handle_batch") {
    const items = (Array.isArray(body.items) ? body.items : []).slice(0, 450);
    const now = new Date().toISOString(); const rows: any[] = []; const resDone: string[] = [];
    for (const it of items) {
      const res = String(it.res ?? "").slice(0, 40);
      const keys = (Array.isArray(it.keys) ? it.keys : []).map(String).filter((k: string) => /^(ai|note|guests|missed):[\w-]{1,40}$/.test(k)).slice(0, 10);
      if (!res || !keys.length) continue;
      const note = String(it.note ?? "").replace(/\s+/g, " ").trim().slice(0, 300) || "Checked in the dashboard";
      for (const k of keys) rows.push({ key: k, kind: k.split(":")[0], res, handled_by: who.name, handled_at: now, note });
      if (!resDone.includes(res)) resDone.push(res);
    }
    if (dry) return json({ ok: true, dry: true, done: resDone.length });
    if (!rows.length) return json({ ok: true, done: 0 });
    const { error } = await sb.from("qa_attn_done").upsert(rows, { onConflict: "key", ignoreDuplicates: true });
    if (error) return fail("Could not save. Try again.", 500);
    for (const part of chunk(rows, 100)) {
      const byNote = new Map<string, string[]>(); for (const r of part) byNote.set(r.note, [...(byNote.get(r.note) ?? []), r.key]);
      for (const [note, keys] of byNote) await sb.from("qa_attention_posts").update({ handled_at: now, handled_by: who.name, handled_note: note }).in("key", keys).eq("test", false).not("posted_at", "is", null).is("handled_at", null);
    }
    await clearState(resDone, who.name);
    return json({ ok: true, done: resDone.length, by: who.name, at: now });
  }

  if (route === "handle" || route === "undo") {
    const res = String(body.res ?? "").slice(0, 40);
    if (!res) return fail("Bad request.");
    const now = new Date().toISOString();
    if (dry) return json({ ok: true, dry: true, by: who.name, at: now });
    if (route === "undo") {
      const { data: rows } = await sb.from("qa_attn_done").select("key").eq("res", res);
      const keys = (rows ?? []).map((r: any) => r.key);
      await sb.from("qa_attn_done").delete().eq("res", res);
      if (keys.length) await sb.from("qa_attention_posts").update({ handled_at: null, handled_by: null, handled_note: null }).in("key", keys).eq("test", false).is("thread_posted_at", null);
      return json({ ok: true });
    }
    const keys = (Array.isArray(body.keys) ? body.keys : []).map(String)
      .filter((k: string) => /^(ai|note|guests|missed):[\w-]{1,40}$/.test(k)).slice(0, 10);
    if (!keys.length) return fail("Nothing to mark.");
    const agree = typeof body.agree === "boolean" ? body.agree : null;
    let note = String(body.note ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
    if (!note) note = agree === true ? "Checked in the dashboard, AI was right" : agree === false ? "Checked in the dashboard, AI was wrong" : "Checked in the dashboard";
    const kindOf = (k: string) => k.split(":")[0];
    const { error } = await sb.from("qa_attn_done").upsert(keys.map((k: string) => ({ key: k, kind: kindOf(k), res, handled_by: who.name, handled_at: now, note })), { onConflict: "key", ignoreDuplicates: true });
    if (error) return fail("Could not save. Try again.", 500);
    await clearState([res], who.name);
    // The same item posted in #cleancheck-attention gets marked too, so its thread shows "Handled by" (n8n, within 10 minutes).
    await sb.from("qa_attention_posts").update({ handled_at: now, handled_by: who.name, handled_note: note }).in("key", keys).eq("test", false).not("posted_at", "is", null).is("handled_at", null);
    const sid = String(body.submissionId ?? "");
    if (agree !== null && /^[0-9a-f-]{36}$/.test(sid)) {
      await sb.from("qa_ai_reviews").update({ checked_by: who.name, checked_at: now, checked_agree: agree, checked_note: String(body.note ?? "").slice(0, 500) || null }).eq("submission_id", sid);
    }
    return json({ ok: true, by: who.name, at: now, note });
  }

  if (route === "noclean") {
    const id = String(body.id ?? "");
    const decision = String(body.decision ?? "");
    if (!/^[0-9a-f-]{36}$/.test(id) || !["approve", "decline"].includes(decision)) return fail("Bad request.");
    const note = String(body.note ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
    if (decision === "decline" && note.length < 3) return fail("Say why, so the housekeeper knows (it goes to them).");
    const { data: rq } = await sb.from("qa_noclean_requests").select("id, res, status, test").eq("id", id).maybeSingle();
    if (!rq) return fail("Request not found.", 404);
    if (rq.status !== "pending") return fail("Already " + rq.status + ".", 409);
    const now = new Date().toISOString();
    if (dry) return json({ ok: true, dry: true, status: decision === "approve" ? "approved" : "declined", res: rq.res, by: who.name, at: now });
    const status = decision === "approve" ? "approved" : "declined";
    const { data: upd, error } = await sb.from("qa_noclean_requests").update({ status, decided_at: now, decided_by: who.name, decided_note: note || null, updated_at: now })
      .eq("id", id).eq("status", "pending").select("id");
    if (error || !upd || !upd.length) return fail("Could not save. Try again.", 500);
    await sb.from("qa_attn_done").upsert([{ key: "noclean:" + id, kind: "noclean", res: rq.res, handled_by: who.name, handled_at: now, note: (status === "approved" ? "No clean needed: approved" : "No clean needed: declined") + (note ? ": " + note : "") }], { onConflict: "key", ignoreDuplicates: true });
    if (status === "approved") { await sb.from("qa_attn_done").upsert([{ key: "missed:" + rq.res, kind: "missed", res: rq.res, handled_by: who.name, handled_at: now, note: "No clean needed (approved)" }], { onConflict: "key", ignoreDuplicates: true }); }
    await clearState([rq.res], who.name);
    return json({ ok: true, status, res: rq.res, by: who.name, at: now, note });
  }

  if (route !== "queue") return fail("Not found.", 404);
  const days = Math.max(1, Math.min(14, Math.floor(Number(body.days) || 7)));
  const showHandled = body.handled === true;
  const sinceMs = Date.now() - days * 86400000;
  const since = new Date(sinceMs).toISOString();
  const sinceDay = sydDate(sinceMs), today = sydDate(Date.now());

  const { data: subsRaw } = await sb.from("qa_submissions").select("id, res, cleaner_name, submitted_at, extra, photos")
    .gte("submitted_at", since).not("res", "like", "TEST-%").order("submitted_at", { ascending: false }).limit(1500);
  const subs = (subsRaw ?? []).filter((s: any) => !isTester("", s.cleaner_name) && !isOwner(s.cleaner_name));
  const cl = await inList("qa_cleans", "res, property_name, clean_date, cleaner_id, cleaner_name, hh_status", "res", subs.map((s: any) => String(s.res)));
  const clOf = new Map(cl.map((c: any) => [String(c.res), c]));
  const ai = await inList("qa_ai_reviews", "submission_id, status, score, verdict, summary, flags, suggestions, checked_by, checked_agree, checked_note", "submission_id", subs.map((s: any) => String(s.id)), (q) => q.eq("status", "done"));
  const aiOf = new Map(ai.map((a: any) => [String(a.submission_id), a]));

  type Card = any;
  const cards = new Map<string, Card>();
  const card = (res: string, base: any) => { if (!cards.has(res)) cards.set(res, { res, keys: [], kinds: [], ...base }); return cards.get(res); };
  for (const s of subs) {
    const c: any = clOf.get(String(s.res)) ?? {};
    if (isTester(c.cleaner_id, c.cleaner_name) || isOwner(c.cleaner_name)) continue;
    const base = { submissionId: s.id, property: c.property_name ?? "A property", cleanDate: c.clean_date ?? null, housekeeper: s.cleaner_name, at: s.submitted_at, photos: s.photos };
    const ex: any = s.extra ?? {};
    const a: any = aiOf.get(String(s.id));
    if (a && String(a.verdict ?? "") !== "to_standard") { const k = card(String(s.res), base); k.keys.push("ai:" + s.id); k.kinds.push("ai"); k.ai = a; }
    const note = String(ex.note ?? "").trim();
    if (note) { const k = card(String(s.res), base); k.keys.push("note:" + s.res); k.kinds.push("note"); k.note = note.slice(0, 1200); }
    if (ex.guestsOver) { const k = card(String(s.res), base); k.keys.push("guests:" + s.res); k.kinds.push("guests"); k.guestsNote = String(ex.guestsNote ?? "").slice(0, 600);
      k.guestsPhotos = (Array.isArray(ex.photos) ? ex.photos : []).filter((p: any) => /extra guests|bed|towel/i.test(String(p.caption ?? ""))).length; }
    // Context: the housekeeper's note sits on the AI card even when the note itself isn't new (e.g. "beds done tomorrow am").
  }

  // No clean needed requests (14 Dec): pending ones, plus ones decided in the window (shown as handled).
  const { data: ncRaw } = await sb.from("qa_noclean_requests").select("id, res, property_name, clean_date, cleaner_name, requested_by, reason, note, status, test, created_at, decided_at, decided_by, decided_note")
    .gte("created_at", since).neq("status", "withdrawn").order("created_at", { ascending: false }).limit(300);
  const ncSkipMissed = new Set<string>();
  const ncHandled = new Map<string, any>();
  for (const r of ncRaw ?? []) {
    const res = String(r.res);
    if (r.status === "pending" || r.status === "approved") ncSkipMissed.add(res);
    if (cards.has(res) && cards.get(res).kinds.includes("noclean")) continue; // newest request only
    const k = card(res, { submissionId: null, property: r.property_name ?? "A property", cleanDate: r.clean_date, housekeeper: r.requested_by || r.cleaner_name, at: r.created_at, photos: [] });
    k.keys.push("noclean:" + r.id); k.kinds.push("noclean");
    k.noclean = { id: r.id, reason: r.reason, note: r.note, status: r.status, test: !!r.test, at: r.created_at, decidedBy: r.decided_by, decidedAt: r.decided_at, decidedNote: r.decided_note };
    if (r.status !== "pending") ncHandled.set("noclean:" + r.id, { by: r.decided_by, at: r.decided_at, note: (r.status === "approved" ? "Approved" : "Declined") + (r.decided_note ? ": " + r.decided_note : "") });
  }

  // Missed: done in HomHero, no clean check, and the housekeeper was live on Clean Check that day.
  const { data: live } = await sb.from("qa_cleaner_codes").select("cleaner_id, checks_from").eq("active", true).is("team_of", null).not("checks_from", "is", null);
  const liveFrom = new Map((live ?? []).filter((x: any) => !isTester(x.cleaner_id, "")).map((x: any) => [String(x.cleaner_id), String(x.checks_from)]));
  const { data: done } = await sb.from("qa_cleans").select("res, property_name, clean_date, cleaner_id, cleaner_name, hh_status, hh_cleaned_at")
    .gte("clean_date", sinceDay).lte("clean_date", today).not("hh_cleaned_at", "is", null).not("res", "like", "TEST-%").limit(2000);
  const cand = (done ?? []).filter((c: any) => c.hh_status !== "Cancelled" && liveFrom.has(String(c.cleaner_id)) && String(c.clean_date) >= String(liveFrom.get(String(c.cleaner_id))) && !isOwner(c.cleaner_name));
  const hasSub = new Set((await inList("qa_submissions", "res", "res", cand.map((c: any) => String(c.res)))).map((r: any) => String(r.res)));
  for (const c of cand) {
    if (hasSub.has(String(c.res)) || ncSkipMissed.has(String(c.res))) continue;
    const k = card(String(c.res), { submissionId: null, property: c.property_name, cleanDate: c.clean_date, housekeeper: c.cleaner_name, at: c.hh_cleaned_at, photos: [] });
    k.keys.push("missed:" + c.res); k.kinds.push("missed"); k.missedAt = c.hh_cleaned_at;
  }

  // Handled: in the queue (qa_attn_done) or from the Slack link (qa_attention_posts).
  const allKeys = [...cards.values()].flatMap((k: any) => k.keys);
  const doneRows = await inList("qa_attn_done", "key, handled_by, handled_at, note", "key", allKeys);
  const postRows = await inList("qa_attention_posts", "key, handled_by, handled_at, handled_note, posted_at", "key", allKeys, (q) => q.eq("test", false));
  const hOf = new Map<string, any>();
  for (const p of postRows) if (p.handled_at) hOf.set(p.key, { by: p.handled_by, at: p.handled_at, note: p.handled_note });
  for (const d of doneRows) hOf.set(d.key, { by: d.handled_by, at: d.handled_at, note: d.note });
  for (const [k2, v2] of ncHandled) hOf.set(k2, v2);
  // 30 Dec (Bella, 23 Dec catch-up): extra guests and housekeeper notes already reach the CST inbox by themselves
  // (n8n "Office Notes to CST", qa_alerts guests_over / office_note, Help Scout tag clean-check-note). Once that has gone, those parts
  // count as handled ("Sent to CST automatically"), so nobody has to tap Send to CST. Extra guests with no photo stay for the office
  // (CST can't act without one: a conversation with the housekeeper).
  const autoRows = await inList("qa_alerts", "res, kind, sent_at", "res", [...cards.keys()], (q) => q.in("kind", ["guests_over", "office_note"]).eq("test", false).not("sent_at", "is", null));
  for (const r of autoRows) {
    const c: any = cards.get(String(r.res)); if (!c) continue;
    const key = (r.kind === "guests_over" ? "guests:" : "note:") + r.res;
    if (!c.keys.includes(key) || hOf.has(key)) continue;
    if (r.kind === "guests_over" && !(c.guestsPhotos > 0)) continue;
    hOf.set(key, { by: "Sent to CST automatically", at: r.sent_at, note: "In the CST inbox (Help Scout, tag clean-check-note)" });
  }
  const slackKeys = new Set(postRows.filter((p: any) => p.posted_at).map((p: any) => p.key));

  // With CST / Waiting on housekeeper (staging): parked until reopen_at, then back in the list as "reopened".
  const stRows = await inList("qa_attn_states", "res, state, set_by, set_at, reopen_at", "res", [...cards.keys()], (q) => q.is("cleared_at", null).order("set_at", { ascending: true }));
  const stOf = new Map<string, any>(); for (const r of stRows) stOf.set(String(r.res), r);
  const nowIso = new Date().toISOString();
  const list: any[] = [];
  for (const k of cards.values()) {
    const handled = k.keys.every((x: string) => hOf.has(x)) ? hOf.get(k.keys[0]) : null;
    if (handled && !showHandled) continue;
    const score = k.ai ? Number(k.ai.score) || null : null;
    const prio = k.kinds.includes("missed") || k.kinds.includes("noclean") || (score !== null && score <= 2) ? 1 : (k.kinds.includes("note") || k.kinds.includes("guests")) ? 2 : 3;
    const st = stOf.get(String(k.res));
    const state = st ? { state: st.state, by: st.set_by, at: st.set_at, reopenAt: st.reopen_at, reopened: String(st.reopen_at) <= nowIso } : null;
    list.push({ ...k, handled, prio: state && state.reopened ? 1 : prio, score, state, parked: !!(state && !state.reopened), slack: k.keys.some((x: string) => slackKeys.has(x)) });
  }
  list.sort((a, b) => (a.handled ? 1 : 0) - (b.handled ? 1 : 0) || (a.parked ? 1 : 0) - (b.parked ? 1 : 0) || a.prio - b.prio || String(b.at).localeCompare(String(a.at)));
  const shown = list.slice(0, 120);

  // Photos: each AI flag gets the photo it came from (its slot), signed for an hour. Minor notes are listed without photos.
  const want: string[] = [];
  for (const k of shown) {
    const byId = new Map((Array.isArray(k.photos) ? k.photos : []).map((p: any) => [String(p.id ?? ""), p]));
    k._byId = byId;
    for (const f of (k.ai && Array.isArray(k.ai.flags) ? k.ai.flags : [])) { const p: any = byId.get(String(f.slot ?? "")); if (p && p.path && f.severity !== "minor") want.push(p.path); }
  }
  const urlOf = new Map<string, string>();
  for (const part of chunk([...new Set(want)], 100)) {
    const { data: signed } = await sb.storage.from(BUCKET).createSignedUrls(part, 3600);
    for (const s of signed ?? []) if (s.signedUrl) urlOf.set(s.path!, s.signedUrl);
  }
  const rank: Record<string, number> = { high: 0, medium: 1, low: 2, minor: 3 };
  const items = shown.map((k: any) => {
    const flags = (k.ai && Array.isArray(k.ai.flags) ? k.ai.flags : []).slice().sort((a: any, b: any) => (rank[a.severity] ?? 2) - (rank[b.severity] ?? 2));
    const out: any = {
      res: k.res, keys: k.keys, kinds: k.kinds, submissionId: k.submissionId, property: k.property, cleanDate: k.cleanDate, housekeeper: k.housekeeper,
      at: k.at, prio: k.prio, slack: k.slack, state: k.state ?? null, parked: !!k.parked, handled: k.handled, note: k.note ?? null, guestsNote: k.guestsNote ?? null, guestsPhotos: k.guestsPhotos ?? null, missedAt: k.missedAt ?? null, noclean: k.noclean ?? null,
      portalUrl: /^\d{1,12}$/.test(k.res) ? `https://cleaner.homhero.com.au/app/cleans/${k.res}?departure=1` : null,
    };
    if (k.ai) {
      out.ai = {
        score: k.ai.score, verdict: k.ai.verdict, summary: k.ai.summary ?? "",
        flags: flags.filter((f: any) => f.severity !== "minor").map((f: any) => { const p: any = k._byId.get(String(f.slot ?? "")); return { label: f.label, note: f.note ?? "", severity: f.severity ?? "low", slot: f.slot ?? null, photo: p && p.path ? { url: urlOf.get(p.path) ?? null, label: p.label ?? "", at: p.stampedAt ?? null } : null }; }),
        minor: flags.filter((f: any) => f.severity === "minor").map((f: any) => f.label),
        checked: k.ai.checked_by ? { by: k.ai.checked_by, agree: k.ai.checked_agree, note: k.ai.checked_note } : null,
      };
    }
    return out;
  });
  const counts = { parked: list.filter((x) => !x.handled && x.parked).length, open: list.filter((x) => !x.handled && !x.parked).length, urgent: list.filter((x) => !x.handled && x.prio === 1).length };
  return json({ ok: true, name: who.name, days, items, counts });
});
