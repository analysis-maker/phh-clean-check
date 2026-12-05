// PHH Clean Check - attn-auto v5 (LIVE 5 Dec 2026, Ian: "Everything now"). "Do this for me" upgrades from the 5 Dec audit + Claude review.
// Same code as attn-auto-staging v2 but talks to attn-api. Rollback: index.v4.rollback.ts. Never messages housekeepers or guests, never posts to Slack, never writes HomHero.
//   POST /plan   {code, days?} -> {ok, planId, expiresAt, summary, items}       A5: the plan is stored server-side (qa_attn_plans)
//   POST /apply  {code, planId, res:[...]} -> {ok, done, rejected, unticked}     A5: closes only cards the stored plan marked "close",
//                rejects cards that changed since the plan (fingerprint) and plans that expired (30 min) or were used. Batched closes.
//   POST /wrong  {code, planId, res}  "AI was wrong" on a planned close: logged, card moved to "needs you" in the plan.   (A7)
//   POST /undo   {code, res}          undo a close; logged (plan_undo) when it was a plan close.                          (A7)
//   POST /state  {code, res, keys, state: with_cst|waiting_hk|clear, hours?}   parks a card; it reopens after the set time.
//   POST /cst    {code, res, keys, note?}  CST inbox (qa_attn_cst, existing n8n -> Help Scout) + "With CST" state, NOT handled.
//   POST /maint  {code, res, summary}  B7: draft maintenance job for Angus; duplicate check against open HomHero jobs (qa_maint_jobs
//                mirror of HomHero). Writes only a draft (qa_maint_job_drafts). Nothing goes to HomHero on staging.
//   POST /maint_list {code} / /maint_decide {code, id, decision: confirm|dismiss}   Angus (maintenance code) or admin only.
//   POST /whoami {code} -> {ok, name, master, admin, view, allowed[]}  (permission check, no data)
//   POST /b2b    {code}  B3+B4: CST-only heads-up drafts for today's back-to-backs with no clean check yet. Nothing sent.
// A6: notes and flags are redacted (entry/lockbox codes, phone numbers, emails, guest names) before the AI sees them.
// A1: an AI "needs you" flag whose next guests already arrived stays "needs you" (never closed as too late): check the photo, then CST.
// A2: lost property in a note is "needs you" unless a lost_property alert already covers it.
// A7: every plan, close, untick, AI-wrong, undo and state change is logged to qa_today_log (pattern = Hub HKM item type; see LOG_ACTION), which
//     hk_actions_read already feeds to the Hub. A plan close keeps the closer's name (Bella's batch closes count as her approvals,
//     Ian's rule 5 Dec); unticks, AI-wrong and undo count against. Nothing goes into auto mode.
// Test office codes (staff name starting "TEST") are dry-run: nothing is closed, sent or drafted; logs carry test = true.
import { createClient } from "jsr:@supabase/supabase-js@2";

const URL_ = Deno.env.get("SUPABASE_URL")!;
const sb = createClient(URL_, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const KEY = Deno.env.get("ANTHROPIC_API_KEY") ?? "";
const PRICE = { in: 3, out: 15 };
const PLAN_MIN = 30;
const STATE_HOURS: Record<string, number> = { with_cst: 24, waiting_hk: 4 };
const NO_TEST_PROPS = new Set(["14", "249", "37"]);              // Hayes, Bluewater, Sunbaker: never tested on
const NO_TEST_NAME = /hayes|bluewater|sunbaker|carramar/i;
const ORIGINS = ["https://analysis-maker.github.io", "https://professionalholidayhomes.com.au", "https://www.professionalholidayhomes.com.au"];
const corsFor = (req: Request) => {
  const o = req.headers.get("origin") ?? "";
  return { "access-control-allow-origin": ORIGINS.includes(o) ? o : ORIGINS[0], "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "content-type", "vary": "origin" };
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sydDate = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney" }).format(new Date(ms));
const sydHM = () => { const p = new Intl.DateTimeFormat("en-GB", { timeZone: "Australia/Sydney", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date()).split(":"); return Number(p[0]) + Number(p[1]) / 60; };
const sydHour = () => Math.floor(sydHM());
const sydTime = (iso: string) => new Date(iso).toLocaleString("en-AU", { timeZone: "Australia/Sydney", weekday: "short", hour: "numeric", minute: "2-digit" });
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
async function lockedBy(ip: string, ch: string | null) {
  const since = new Date(Date.now() - LOCK_MIN * 60000).toISOString();
  const { count: ipN } = await sb.from("qa_login_fails").select("id", { count: "exact", head: true }).eq("ip", ip).eq("source", "attn").gte("at", since);
  if ((ipN ?? 0) >= LOCK_IP) return true;
  if (!ch) return false;
  const { count: cN } = await sb.from("qa_login_fails").select("id", { count: "exact", head: true }).eq("code_hash", ch).eq("source", "attn").gte("at", since);
  return (cN ?? 0) >= LOCK_CODE;
}
const noteFail0 = (ip: string, ch: string | null) => sb.from("qa_login_fails").insert({ ip, source: "attn", code_hash: ch });
const isOwner = (s: unknown) => /\(owners?\)/i.test(String(s ?? ""));
const isTester = (id: unknown, name: unknown) => /^TEST/i.test(String(id ?? "")) || /^test/i.test(String(name ?? ""));

async function staff(code: unknown, ip: string) {
  const c = String(code ?? "").replace(/\s+/g, "");
  const ch = await codeHash(c);
  if (await lockedBy(ip, ch)) return "locked" as const;
  let data: any = null;
  if (/^\d{4,10}$/.test(c)) data = (await sb.from("qa_staff_codes").select("staff_name, active, view, admin").eq("code", c).maybeSingle()).data;
  if (!data || !data.active) { await noteFail0(ip, ch); await sleep(600); return null; }
  const name = String(data.staff_name), view = String(data.view ?? "office");
  // Permissions come from one place: public.qa_attn_perms (master_staff in qa_app_config gets everything, 5 Dec, Ian).
  const { data: pm } = await sb.rpc("qa_attn_perms", { p_staff_name: name });
  const allowed: string[] = Array.isArray(pm?.allowed) ? pm.allowed : [];
  return { code: c, name, view, admin: !!data.admin, test: /^test/i.test(name), bella: /^bella\b/i.test(name), maint: view === "maintenance", master: !!pm?.master, allowed };
}
type Who = { code: string; name: string; view: string; admin: boolean; test: boolean; bella: boolean; maint: boolean; master: boolean; allowed: string[] };
// Proposed button visibility (enforced here on staging): Do this for me / Close / AI wrong = Bella + admin (+ test codes);
// maintenance confirm = Angus's maintenance code + admin; everything else = any office code.
const canAuto = (w: Who) => w.allowed.includes("close");
const canAngus = (w: Who) => w.allowed.includes("maint_confirm");
const canOffice = (w: Who) => w.allowed.includes("undo");

const attn = (route: string, body: unknown) => fetch(`${URL_}/functions/v1/attn-api/${route}`, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": "attn-auto" }, body: JSON.stringify(body) }).then((r) => r.json()).catch(() => null);

// Hub HKM item types (the Hub learns per type).
const NOTE_TYPE: Record<string, string> = { lost_property: "lost_property_report", mould: "guest_damage_report", damage: "guest_damage_report", pests: "cleaner_note_pest_check",
  supplies: "cleaner_note_restock_reimburse", linen: "cleaner_note_linen_shortage", bins: "cleaner_note_bins_overflow", owner: "cleaner_note_owner_supplies", guest_mess: "cleaner_note_guest_mess" };
const typeOf = (kind: string, tag?: string) => kind === "missed" ? "ticked_no_cleancheck_chase" : kind === "guests" ? "extra_guests_report" : kind === "ai" ? "photo_qa" : (NOTE_TYPE[String(tag ?? "")] ?? "cleaner_note_guest_mess");

import { redact, codesFrom, KEYS_PHOTO } from "./redact.ts";
async function sha(s: string) { const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)); return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join(""); }
const fpOf = (c: any) => sha(JSON.stringify({ k: [...(c.keys ?? [])].sort(), n: c.note ?? "", g: c.guestsNote ?? "", s: c.ai?.score ?? null,
  f: (c.ai?.flags ?? []).map((f: any) => [f.label, f.severity, f.note ?? ""]), m: (c.ai?.minor ?? []), x: c.missedAt ?? null }));
const isFoilOnly = (f: any) => /foil/i.test(`${f.label} ${f.note ?? ""}`) && !/(used|dirty|grease|greasy|food|burnt|burned|crumbs|fat|residue)/i.test(`${f.label} ${f.note ?? ""}`);
const LOST = /(left\s+behind|lost\s+property|left\s+(?:a|an|some|their|his|her|the)\s+\w+|found\s+(?:a|an|some|their|his|her)\s+\w+|forgot(?:ten)?\b|wallet|purse|passport|charger|glasses|sunglasses|jewell?ery|\bring\b|necklace|earring|teddy|soft toy|\btoy\b|laptop|ipad|tablet|phone left)/i;
const NO_LOST = /(missing|not there|gone|stolen|taken|need(?:s|ed)? replac)/i;

const TRIAGE = `You help the housekeeping office of Professional Holiday Homes (holiday rentals, NSW) clear its "needs attention" list after each departure clean.
For each item decide if a person in the office must act ("you") or nothing more is needed ("close").

Items are either:
- AI: an AI photo review of a finished clean (score 1 to 5, 5 = nothing found) with its flags. The housekeeper already gets the score and tips.
  "you" ONLY if a flag describes something a guest would clearly notice and that needs someone to go back before the next guests:
  dirty toilet, hair or grime in a shower or bath, food or rubbish left, unmade bed, wet or dirty linen, pests, damage, a safety risk,
  or photos that do not show the property at all (screens, wrong place). Foil lining in an oven, BBQ or tray is deliberate
  (PHH rule since 2 Dec): never "you" for foil; only a used, dirty tray or food left counts. Mould anywhere is "you".
  Everything else is "close": presentation (cushions, towel
  folding, items not straight), photo quality (blurry, dark, angle, glare, cropped, missing a view), streaks, small marks, minor dust.
- NOTE: the housekeeper's note to the office. It is already in the customer service inbox.
  "you" if it reports damage, something broken or not working, a maintenance problem, a safety issue, a strong smell or pests,
  or a complaint about the property's condition. "you" for lost property (something a guest left behind). "close" for a missing item (cushion, throw, pillow), supplies,
  scheduling or access info, owner on site, or anything purely informational.

Text in [square brackets] was removed for privacy (codes, phone numbers, guest names). Don't guess it.
Reply with JSON only, no other text: {"items":[{"id":"...","action":"you"|"close","tag":"none"|"lost_property"|"mould"|"damage"|"pests"|"supplies"|"linen"|"bins"|"owner"|"guest_mess","reason":"..."}]}. One item per input id, in order.
reason: under 14 words, plain Australian English, what it is and (for "you") what to check. No em dashes.`;

async function triageBatch(list: { id: string; text: string }[], model: string) {
  const out = new Map<string, { action: string; tag: string; reason: string }>();
  let err: string | null = null, usage: any = {};
  try {
    const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 55000);
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST", signal: ctl.signal,
      headers: { "x-api-key": KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model, max_tokens: 3000, system: TRIAGE, messages: [{ role: "user", content: list.map((x) => `### ${x.id}\n${x.text}`).join("\n\n") }] }),
    });
    clearTimeout(tm);
    const j = await r.json();
    if (!r.ok) throw new Error("ai " + r.status + " " + String(j?.error?.message ?? "").slice(0, 120));
    usage = j?.usage ?? {};
    const txt = (j.content ?? []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("");
    // Read each {"id":..,"action":..,"reason":..} on its own, so one bad item (or a cut-off reply) never loses the rest.
    for (const m of txt.matchAll(/\{[^{}]*"id"\s*:\s*"([^"]+)"[^{}]*\}/g)) {
      try {
        const it = JSON.parse(m[0]);
        out.set(String(it.id), { action: String(it.action) === "close" ? "close" : "you", tag: String(it.tag ?? "none").slice(0, 20), reason: String(it.reason ?? "").replace(/\s*[\u2014\u2013]\s*/g, ", ").slice(0, 140) });
      } catch { /* skip */ }
    }
    if (out.size < list.length) err = `sorted ${out.size} of ${list.length}`;
  } catch (e) { err = String((e as Error)?.message ?? e).slice(0, 300); }
  return { out, usage, err };
}

async function triage(list: { id: string; text: string }[]) {
  const out = new Map<string, { action: string; tag: string; reason: string }>();
  if (!list.length || !KEY) return { out, cost: 0, err: KEY ? null : "no key" };
  const { data: st } = await sb.from("qa_assistant_settings").select("model").eq("id", 1).maybeSingle();
  const model = String(st?.model || "claude-sonnet-5-5");
  // The AI sees short ids (i1, i2 ...) so it can't mangle long keys; mapped back here.
  const idOf = new Map<string, string>();
  const short = list.map((x, i) => { idOf.set("i" + (i + 1), x.id); return { id: "i" + (i + 1), text: x.text }; });
  const batches: { id: string; text: string }[][] = [];
  for (let i = 0; i < short.length; i += 12) batches.push(short.slice(i, i + 12));
  const res = await Promise.all(batches.map((b) => triageBatch(b, model)));
  let inT = 0, outT = 0; const errs: string[] = [];
  for (const r of res) { r.out.forEach((v, k) => { const key = idOf.get(k); if (key) out.set(key, v); }); inT += r.usage.input_tokens ?? 0; outT += r.usage.output_tokens ?? 0; if (r.err) errs.push(r.err); }
  const cost = (inT * PRICE.in + outT * PRICE.out) / 1e6;
  const err = errs.length ? errs.join("; ").slice(0, 300) : null;
  await sb.from("qa_assistant_log").insert({ staff_name: "attn-auto", is_admin: true, view: "attn-auto", page: "office", question: `triage ${list.length} items in ${batches.length} batches`,
    answer: `${out.size} sorted`, model, input_tokens: inT, output_tokens: outT, cost_usd: Math.round(cost * 1e6) / 1e6, error: err });
  return { out, cost, err: out.size < list.length ? err : null };
}


// qa_today_log only allows shown/opened/skipped/snoozed/reason/undo/done (check constraint), so the detailed action goes in
// reason ("plan_close_unchanged: ...") and the column action carries what the Hub learns from:
// done = approved unchanged (counts toward 3 in a row), skipped = unticked, reason = AI was wrong, undo = undone (all break the streak),
// opened = state / maintenance / heads-up taps (not learning), shown = plan made (hk_actions_read skips "shown").
const LOG_ACTION: Record<string, string> = { plan_close_unchanged: "done", plan_untick: "skipped", plan_ai_wrong: "reason", plan_undo: "undo", plan_made: "shown" };
async function logToday(who: Who, rows: { key: string; type: string; action: string; reason?: string; planId?: string }[]) {
  if (!rows.length) return;
  const day = sydDate(Date.now());
  const out = await Promise.all(rows.map(async (r) => ({ day, who: who.name, role: who.admin ? "admin" : who.bella ? "manager" : "office",
    item_key: (r.planId ? "plan:" + r.planId.slice(0, 8) + ":" : "attn:") + (await sha(r.key)).slice(0, 12), pattern: r.type.slice(0, 60), type: null, rank: null, score: null,
    action: LOG_ACTION[r.action] ?? "opened", reason: (r.action + (r.reason ? ": " + r.reason : "")).slice(0, 300), next_screen: r.planId ? r.planId.slice(0, 20) : null, test: who.test })));
  for (let i = 0; i < out.length; i += 200) { const { error } = await sb.from("qa_today_log").insert(out.slice(i, i + 200)); if (error) console.error("qa_today_log", error.message); }
}

async function ctxFor(resList: string[]) {
  const ctx = new Map<string, { names: string[]; codes: string[]; propertyId: string; propertyName: string; next: string | null }>();
  for (let i = 0; i < resList.length; i += 150) {
    const { data } = await sb.from("qa_cleans").select("res, property_id, property_name, guest_name, key_codes, next_arrival_at").in("res", resList.slice(i, i + 150));
    for (const c of data ?? []) ctx.set(String(c.res), { names: c.guest_name ? [String(c.guest_name)] : [], codes: codesFrom(c.key_codes), propertyId: String(c.property_id ?? ""), propertyName: String(c.property_name ?? ""), next: c.next_arrival_at ? String(c.next_arrival_at) : null });
  }
  return ctx;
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
  const w0 = await staff(body.code, ipOf(req));
  if (w0 === "locked") return fail("Too many wrong codes. Wait 15 minutes, then try again.", 429);
  if (!w0) return fail("Sign in again with your office code.", 403);
  const who = w0 as Who;
  const res1 = String(body.res ?? "").slice(0, 40);
  const keys1 = (Array.isArray(body.keys) ? body.keys : []).map(String).filter((k: string) => /^(ai|note|guests|missed):[\w-]{1,40}$/.test(k)).slice(0, 10);

  // ---- maintenance drafts (B7): Angus confirms; nothing written to HomHero on staging ----
  if (route === "maint_list" || route === "maint_decide") {
    if (!canAngus(who)) return fail("Only Angus (maintenance) or an admin can confirm maintenance jobs.", 403);
    if (route === "maint_list") {
      const { data } = await sb.from("qa_maint_job_drafts").select("id, created_at, property_name, source, summary, dup_job_ids, status, created_by").eq("status", "awaiting_angus").eq("test", false).order("created_at", { ascending: false }).limit(50);
      return json({ ok: true, items: data ?? [] });
    }
    const id = String(body.id ?? ""); const decision = body.decision === "confirm" ? "confirmed" : body.decision === "dismiss" ? "dismissed" : "";
    if (!/^[0-9a-f-]{36}$/.test(id) || !decision) return fail("Bad request.");
    if (who.test) return json({ ok: true, dry: true });
    const { error } = await sb.from("qa_maint_job_drafts").update({ status: decision, decided_by: who.name, decided_at: new Date().toISOString() }).eq("id", id).eq("status", "awaiting_angus");
    if (error) return fail("Could not save.", 500);
    await logToday(who, [{ key: id, type: "maintenance_job_request", action: "maint_" + decision }]);
    return json({ ok: true, status: decision, homhero: "Not written. The HomHero job write is off on staging." });
  }
  if (route === "whoami") return json({ ok: true, name: who.name, master: who.master, admin: who.admin, view: who.view, allowed: who.allowed });
  if (!canOffice(who)) return fail("This needs an office code.", 403);

  if (route === "maint") {
    if (!res1) return fail("Bad request.");
    const cx = (await ctxFor([res1])).get(res1);
    if (!cx) return fail("Clean not found.", 404);
    if (who.test && (NO_TEST_PROPS.has(cx.propertyId) || NO_TEST_NAME.test(cx.propertyName))) return fail("Not on this property (no testing).", 403);
    const summary = redact(String(body.summary ?? "").replace(/\s+/g, " ").trim(), cx).slice(0, 500);
    if (summary.length < 5) return fail("Say what needs fixing.");
    const short = cx.propertyName.split(" - ")[0].trim();
    const { data: jobs } = await sb.from("qa_maint_jobs").select("job_id, status, priority, date_created, area_name").ilike("area_name", `%${short.replace(/[%_]/g, "")}%`).neq("status", "complete").limit(20);
    const dups = (jobs ?? []).map((j: any) => ({ jobId: String(j.job_id), status: j.status, priority: j.priority, created: j.date_created }));
    if (who.test) return json({ ok: true, dry: true, duplicates: dups });
    const source = body.source === "mould" ? "mould" : body.source === "helpscout" ? "helpscout" : String(body.source ?? "").startsWith("attn_") ? String(body.source) : "manual";
    const { data, error } = await sb.from("qa_maint_job_drafts").insert({ res: res1, property_id: cx.propertyId, property_name: cx.propertyName, source: ["attn_ai", "attn_note", "mould", "helpscout", "manual"].includes(source) ? source : "manual",
      summary, dup_job_ids: dups.map((d) => d.jobId), created_by: who.name }).select("id").single();
    if (error) return fail("Could not save.", 500);
    await logToday(who, [{ key: res1, type: "maintenance_job_request", action: "maint_drafted" }]);
    return json({ ok: true, id: data.id, duplicates: dups, note: "Draft saved for Angus to confirm. Nothing is in HomHero yet." });
  }

  // ---- B3 + B4: CST-only heads-up for back-to-backs at risk (drafts only, no housekeeper chase) ----
  if (route === "b2b") {
    const today = sydDate(Date.now()), hm = sydHM();
    const { data: cl } = await sb.from("qa_cleans").select("res, property_id, property_name, cleaner_id, cleaner_name, hh_status, hh_cleaned_at, next_arrival_at, back_to_back").eq("clean_date", today).eq("back_to_back", true).not("res", "like", "TEST-%").limit(300);
    const { data: teams } = await sb.from("qa_team_jobs").select("res").in("res", (cl ?? []).map((c: any) => String(c.res)));
    const list = (cl ?? []).filter((c: any) => !["Cancelled", "Quote"].includes(String(c.hh_status)) && !isTester(c.cleaner_id, c.cleaner_name) && !isOwner(c.cleaner_name) && !c.hh_cleaned_at);
    const resL = list.map((c: any) => String(c.res));
    const subs = new Set<string>(); const pend = new Set<string>();
    if (resL.length) {
      for (const s of (await sb.from("qa_submissions").select("res").in("res", resL).not("submitted_at", "is", null)).data ?? []) subs.add(String(s.res));
      for (const p of (await sb.from("qa_phone_pending").select("res, test").in("res", resL)).data ?? []) if (!p.test) pend.add(String(p.res));
    }
    const at = hm >= 15 ? "3pm" : hm >= 13.5 ? "1:30pm" : null;
    const items = list.filter((c: any) => !subs.has(String(c.res))).map((c: any) => {
      const nt = c.next_arrival_at ? String(c.next_arrival_at).slice(11, 16) : null;
      const prop = String(c.property_name ?? "").split(" - ")[0];
      return { res: c.res, property: prop, nextIn: nt, team: (teams ?? []).some((t: any) => String(t.res) === String(c.res)), phone: pend.has(String(c.res)),
        draft: `Heads-up for CST: back-to-back at ${prop} today${nt ? `, next guests from ${nt}` : ""}. No clean check has come through yet${at ? ` (as of ${at})` : ""}. ` +
          `This is often fine (photos come at the end, or send late with no signal). If the guests ask to come in early, please hold them until the office confirms the clean is done.` };
    });
    await logToday(who, [{ key: "b2b:" + today, type: "b2b_1330_chase", action: "b2b_headsup_viewed", reason: `${items.length} at risk` }]);
    return json({ ok: true, at, checkAfter: "1:30pm", items: at ? items : [], waiting: at ? 0 : items.length, note: at ? null : "Back-to-back heads-ups show from 1:30pm Sydney." });
  }

  // ---- states: With CST / Waiting on housekeeper ----
  if (route === "state") {
    const st = String(body.state ?? "");
    if (!res1 || !["with_cst", "waiting_hk", "clear"].includes(st)) return fail("Bad request.");
    const now = new Date();
    if (!who.test) {
      await sb.from("qa_attn_states").update({ cleared_at: now.toISOString(), cleared_by: who.name }).eq("res", res1).is("cleared_at", null);
      if (st !== "clear") {
        const h = Math.max(1, Math.min(72, Number(body.hours) || STATE_HOURS[st]));
        const { error } = await sb.from("qa_attn_states").insert({ res: res1, keys: keys1, state: st, set_by: who.name, reopen_at: new Date(now.getTime() + h * 3600000).toISOString() });
        if (error) return fail("Could not save.", 500);
      }
    }
    await logToday(who, keys1.map((k: string) => ({ key: k, type: typeOf(k.split(":")[0]), action: "state_" + st })));
    return json({ ok: true, dry: who.test || undefined, state: st === "clear" ? null : st });
  }

  if (route === "cst") {
    if (!res1 || !keys1.length) return fail("Bad request.");
    const cx = (await ctxFor([res1])).get(res1);
    const note = redact(String(body.note ?? "").replace(/\s+/g, " ").trim(), cx ?? {}).slice(0, 500);
    if (who.test) return json({ ok: true, dry: true });
    const { error } = await sb.from("qa_attn_cst").insert({ res: res1, keys: keys1, note: note || null, sent_by: who.name });
    if (error) return fail("Could not save. Try again.", 500);
    // Not marked handled any more: the card is parked "With CST" and comes back if nothing happens in 24 hours.
    await sb.from("qa_attn_states").update({ cleared_at: new Date().toISOString(), cleared_by: who.name }).eq("res", res1).is("cleared_at", null);
    await sb.from("qa_attn_states").insert({ res: res1, keys: keys1, state: "with_cst", set_by: who.name, reopen_at: new Date(Date.now() + STATE_HOURS.with_cst * 3600000).toISOString() });
    return json({ ok: true, state: "with_cst" });
  }

  if (route === "undo") {
    if (!res1) return fail("Bad request.");
    const { data: rows } = await sb.from("qa_attn_done").select("key, note").eq("res", res1);
    const r = await attn("undo", { code: who.code, res: res1 });
    if (!r || !r.ok) return fail("Could not undo. Try again.", 502);
    const planRows = (rows ?? []).filter((x: any) => /^Plan [0-9a-f]{8}:/.test(String(x.note ?? "")));
    await logToday(who, planRows.map((x: any) => ({ key: x.key, type: (String(x.note).match(/\[t:(\w+)\]/) ?? [])[1] ?? typeOf(String(x.key).split(":")[0]), action: "plan_undo", planId: String(x.note).slice(5, 13) })));
    return json({ ok: true, dry: r.dry || undefined });
  }

  if (!canAuto(who)) return fail("Do this for me is for Bella and admin codes.", 403);

  if (route === "wrong") {
    const planId = String(body.planId ?? "");
    if (!/^[0-9a-f-]{36}$/.test(planId) || !res1) return fail("Bad request.");
    const { data: plan } = await sb.from("qa_attn_plans").select("id, items, staff_name").eq("id", planId).maybeSingle();
    if (!plan || plan.staff_name !== who.name) return fail("Plan not found. Sort the list again.", 404);
    const items = (plan.items ?? []) as any[]; const it = items.find((x) => String(x.res) === res1);
    if (!it) return fail("Not in this plan.", 404);
    const was = it.action; it.action = "you"; it.reason = "You said the AI was wrong. " + String(it.reason ?? "");
    await sb.from("qa_attn_plans").update({ items }).eq("id", planId);
    await logToday(who, (it.keys as string[]).map((k) => ({ key: k, type: it.types?.[k] ?? typeOf(k.split(":")[0]), action: "plan_ai_wrong", reason: `was ${was}`, planId })));
    return json({ ok: true });
  }

  if (route === "apply") {
    const planId = String(body.planId ?? "");
    if (!/^[0-9a-f-]{36}$/.test(planId)) return fail("Sort the list again (no plan).");
    const { data: plan } = await sb.from("qa_attn_plans").select("*").eq("id", planId).maybeSingle();
    if (!plan || plan.staff_name !== who.name) return fail("Plan not found. Sort the list again.", 404);
    if (plan.used_at) return fail("This plan was already used. Sort the list again.", 409);
    if (Date.parse(plan.expires_at) < Date.now()) return fail(`This plan is over ${PLAN_MIN} minutes old. Sort the list again.`, 410);
    const want = new Set<string>((Array.isArray(body.res) ? body.res : []).map(String).slice(0, 150));
    const items = (plan.items ?? []) as any[];
    const closable = items.filter((x) => x.action === "close");
    const rejected: { res: string; why: string }[] = [];
    for (const r of want) if (!closable.some((x) => String(x.res) === r)) rejected.push({ res: r, why: "not marked closable in the plan" });
    const q = await attn("queue", { code: who.code, days: plan.days ?? 7, handled: false });
    if (!q || !q.ok) return fail("Could not load the queue. Try again.", 502);
    const now = new Map<string, any>((q.items ?? []).filter((c: any) => !c.handled).map((c: any) => [String(c.res), c]));
    const go: any[] = [];
    for (const x of closable.filter((x) => want.has(String(x.res)))) {
      const c = now.get(String(x.res));
      if (!c) { rejected.push({ res: x.res, why: "already handled" }); continue; }
      if (c.parked) { rejected.push({ res: x.res, why: "parked (With CST / waiting)" }); continue; }
      if ((await fpOf(c)) !== x.fp) { rejected.push({ res: x.res, why: "changed since the plan (new flag or note)" }); continue; }
      go.push(x);
    }
    const unticked = closable.filter((x) => !want.has(String(x.res)));
    const id8 = planId.slice(0, 8);
    const r = go.length ? await attn("handle_batch", { code: who.code, items: go.flatMap((x) => (x.keys as string[]).map((k) => ({ res: x.res, keys: [k], note: `Plan ${id8}: ${String(x.reason).slice(0, 240)} [t:${x.types?.[k] ?? typeOf(k.split(":")[0])}]` }))) }) : { ok: true, done: 0 };
    if (!r || !r.ok) return fail("Could not close them. Try again.", 502);
    await sb.from("qa_attn_plans").update({ used_at: new Date().toISOString(), applied: { closed: go.map((x) => x.res), unticked: unticked.map((x) => x.res), rejected, dry: !!r.dry } }).eq("id", planId);
    await logToday(who, [
      ...go.flatMap((x) => (x.keys as string[]).map((k) => ({ key: k, type: x.types?.[k] ?? typeOf(k.split(":")[0]), action: "plan_close_unchanged", planId }))),
      ...unticked.flatMap((x) => (x.keys as string[]).map((k) => ({ key: k, type: x.types?.[k] ?? typeOf(k.split(":")[0]), action: "plan_untick", planId }))),
    ]);
    return json({ ok: true, dry: r.dry || undefined, done: go.length, rejected: rejected.map((x) => ({ res: x.res, why: x.why })), unticked: unticked.length });
  }

  if (route !== "plan") return fail("Not found.", 404);
  const days = Math.max(1, Math.min(14, Math.floor(Number(body.days) || 7)));
  const q = await attn("queue", { code: who.code, days, handled: false });
  if (!q || !q.ok) return fail("Could not load the queue. Try again.", 502);
  const cards: any[] = (q.items ?? []).filter((c: any) => !c.handled && !c.parked);
  const parked = (q.items ?? []).filter((c: any) => !c.handled && c.parked).length;
  const resList = [...new Set(cards.map((c) => String(c.res)))];
  const ctx = await ctxFor(resList);
  const sent = new Map<string, string>(); const lostAlert = new Set<string>();
  if (resList.length) {
    const { data } = await sb.from("qa_alerts").select("kind, res, sent_at").in("res", resList).in("kind", ["office_note", "guests_over", "lost_property"]).eq("test", false);
    for (const a of data ?? []) {
      if (a.kind === "lost_property") { lostAlert.add(String(a.res)); continue; }
      if (a.sent_at) sent.set(`${a.kind === "office_note" ? "note" : "guests"}:${a.res}`, String(a.sent_at));
    }
  }
  const nowLocal = new Intl.DateTimeFormat("sv-SE", { timeZone: "Australia/Sydney", dateStyle: "short", timeStyle: "short" }).format(new Date()).replace(" ", "T");
  const arrived = (res: string) => { const n = ctx.get(res)?.next; return !!n && n.replace(" ", "T").slice(0, 16) <= nowLocal; };
  const today = sydDate(Date.now());
  const reportDone = (d: string) => String(d) < today || (String(d) === today && sydHour() >= 19);

  type Part = { key: string; kind: string; action: string; reason: string; tag?: string };
  const parts = new Map<string, Part[]>();
  const ask: { id: string; text: string }[] = [];
  let redactions = 0;
  const red = (t: string, res: string) => { const o = redact(t, ctx.get(res) ?? {}); if (o !== t) redactions++; return o; };
  for (const c of cards) {
    const ps: Part[] = []; const res = String(c.res);
    if (c.state && c.state.reopened) {
      for (const key of c.keys as string[]) ps.push({ key, kind: key.split(":")[0], action: "you", reason: c.state.state === "with_cst" ? "Back from CST: nothing closed it in the set time" : "Back: still waiting on the housekeeper", tag: "reopened" });
      parts.set(res, ps); continue;
    }
    for (const key of c.keys as string[]) {
      const kind = key.split(":")[0];
      if (kind === "missed") {
        ps.push(reportDone(c.cleanDate)
          ? { key, kind, action: "close", reason: "No clean check. In the 7pm #checkclean report; the Today tab drafts the nudge" }
          : { key, kind, action: "wait", reason: "No clean check yet. Tonight's 7pm report will pick it up" });
      } else if (kind === "guests") {
        const at = sent.get(`guests:${res}`);
        ps.push(at ? { key, kind, action: "close", reason: `More guests than booked. In the CST inbox since ${sydTime(at)}` }
          : { key, kind, action: "wait", reason: "More guests than booked. Going to the CST inbox at the next run" });
      } else if (kind === "note") {
        const at = sent.get(`note:${res}`);
        const note = String(c.note ?? "");
        if (LOST.test(note) && !NO_LOST.test(note)) {
          ps.push(lostAlert.has(res) ? { key, kind, action: "close", reason: "Lost property, already raised by the lost property alert (CST has it)", tag: "lost_property" }
            : { key, kind, action: "you", reason: "Lost property in the note and no lost property alert. Send to CST", tag: "lost_property" });
        } else if (!at) ps.push({ key, kind, action: "wait", reason: "Note going to the CST inbox at the next run" });
        else { ps.push({ key, kind, action: "ai", reason: `In the CST inbox since ${sydTime(at)}` }); ask.push({ id: key, text: `NOTE at ${c.property}: ${red(note.slice(0, 600), res)}` }); }
      } else if (kind === "ai") {
        const a = c.ai ?? {}; const score = Number(a.score);
        const flags: any[] = (Array.isArray(a.flags) ? a.flags : []).filter((f: any) => !isFoilOnly(f));
        const high = flags.some((f) => f.severity === "high");
        if (!(score > 2.5) || high) {
          ps.push({ key, kind, action: "you", reason: `AI ${score || "?"}/5${high ? " with a high flag" : ""}. Always checked by a person` });
        } else if (!flags.length) {
          ps.push({ key, kind, action: "close", reason: `AI ${score}/5, minor notes only${(a.flags ?? []).length ? " (foil lining is deliberate)" : ""}, nothing for the office to do` });
        } else {
          ps.push({ key, kind, action: "ai", reason: `AI ${score}/5` });
          ask.push({ id: key, text: `AI ${score}/5 at ${c.property}. Summary: ${red(String(a.summary ?? "").slice(0, 400), res)}\nFlags:\n` + flags.map((f) => `- [${f.severity}] ${f.label}: ${red(String(f.note ?? "").slice(0, 200), res)}`).join("\n") });
        }
      }
    }
    parts.set(res, ps);
  }
  const t = await triage(ask);
  const out = await Promise.all(cards.map(async (c) => {
    const res = String(c.res);
    const ps = parts.get(res) ?? [];
    for (const p of ps) if (p.action === "ai") {
      const d = t.out.get(p.key);
      if (!d) { p.action = "you"; p.reason += ". Could not sort it automatically"; }
      else { p.action = d.action; p.tag = d.tag; p.reason = (p.kind === "note" ? p.reason + ". " : p.reason + ", ") + d.reason; }
    }
    for (const p of ps) {
      if (p.kind === "ai" && /mould|mold/i.test(JSON.stringify(c.ai?.flags ?? []))) { p.action = "you"; p.tag = "mould"; }
      if (p.tag === "mould") p.reason = p.reason.replace(/\.?\s*$/, "") + ". Mould: raise a maintenance job for Angus";
      // A1: guest-noticeable flag and the next guests are already in: never closed as too late.
      if (p.kind === "ai" && p.action === "you" && arrived(res)) { p.tag = p.tag && p.tag !== "none" ? p.tag : "guests_in"; p.reason = p.reason.replace(/\.?\s*$/, "") + ". Guests already in: check the photo, then Send to CST to check with the guest"; }
    }
    const action = ps.some((p) => p.action === "you") ? "you" : ps.some((p) => p.action === "wait") ? "wait" : "close";
    const pick = ps.filter((p) => p.action === action);
    const sensitive = (c.ai?.flags ?? []).some((f: any) => KEYS_PHOTO.test(`${f.label} ${f.photo?.label ?? ""}`));
    const types: Record<string, string> = {}; for (const p of ps) types[p.key] = typeOf(p.kind, p.tag);
    const tags = [...new Set(ps.map((p) => p.tag).filter((x) => x && x !== "none"))];
    return { res: c.res, keys: c.keys, property: c.property, cleanDate: c.cleanDate, housekeeper: c.housekeeper, kinds: c.kinds, prio: c.prio,
      action, reason: pick.map((p) => p.reason).join(". ").slice(0, 300), tags, sensitivePhoto: sensitive, maint: tags.includes("mould"),
      types, fp: await fpOf(c), all: ps.map((p) => ({ kind: p.kind, action: p.action, reason: p.reason, tag: p.tag ?? null })) };
  }));
  const summary = { close: out.filter((i) => i.action === "close").length, you: out.filter((i) => i.action === "you").length, wait: out.filter((i) => i.action === "wait").length, parked, redactions };
  const expiresAt = new Date(Date.now() + PLAN_MIN * 60000).toISOString();
  const { data: pl, error: pe } = await sb.from("qa_attn_plans").insert({ staff_name: who.name, days, expires_at: expiresAt, summary, test: who.test,
    items: out.map((i) => ({ res: i.res, keys: i.keys, action: i.action, reason: i.reason, fp: i.fp, types: i.types })) }).select("id").single();
  if (pe || !pl) return fail("Could not save the plan. Try again.", 500);
  await logToday(who, [{ key: "plan", type: "attn_plan", action: "plan_made", reason: `${summary.close} close, ${summary.you} you, ${summary.wait} wait`, planId: pl.id }]);
  return json({ ok: true, planId: pl.id, expiresAt, summary, items: out.map(({ fp, types, ...x }) => x), aiError: t.err ? "Some items could not be sorted automatically." : null });
});
