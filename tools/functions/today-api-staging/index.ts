// PHH Clean Check - today-api-staging (2 Dec 2026, Ian: "build it"). STAGING ONLY.
// Backs the "Today" tab (staging/today.js in office.html and manager.html): the daily tasks for the housekeeping manager and office.
// Who: codes in qa_app_config.manager_codes, admin office codes, and office codes listed in qa_app_config.today_staff.
// NOTHING here sends a message, closes a Needs attention card, changes HomHero or acts on its own.
// /act opened/reason -> qa_today_log. /act approve/edit/suggest -> qa_today_decisions.
// v11 (4 Dec, Ian "2: yes"): done/skip/snooze/undo -> BOTH qa_today_decisions (so the Hub HKM AI learns) and qa_today_log (hide state).
// (so the Hub housekeeping manager AI can learn). No login codes stored. No guest names, codes or addresses returned.
//   POST /list {code}  -> {ok, name, role, today, yesterday, now, toThreePm, freshness, summary, tasks, items, decisions, lookFirst, also, stuck}
//   POST /act  {code, key, pattern, type, rank, score, action, reason?, note?, next?} -> {ok, action}
// v2 (2 Dec, Ian): five daily tasks (one per kind of work, similar items grouped), shown as the first tab in the office.
// v5 (2 Dec, Bella weekly catch-up): sixth task "Guest risks this week" (low reviews, busy multi-room properties, consumables waiting).
// v6 (2 Dec, Ian): server-side Approve/Edit/Suggest/Undo; screen-photo task; consumables for Bella only (own task);
//   HomHero-only holdouts stay in the housekeepers task, with a pointer to the Needs attention bulk clear (no send from here).
// v7 (2 Dec, Ian WR-17 / WR-18): summary counts for a copyable daily update (nothing sent), and lookFirst
//   (ranked problem / low-review properties; names only, no guest names, codes or addresses). Not deployed until Ian says so.
// v8 (2 Dec, Bella: "a draft message to send to housekeepers who miss their clean check and upload in HomHero ... send straight
//   from app to slack"): a housekeeper in task 5 with cleans ticked in HomHero and no clean check (last 7 days, not messaged yet)
//   gets a ready draft (item.msg). The office edits it, copies it and opens the housekeeper in Slack (qa_cleaner_codes.slack_id)
//   to send it herself, so replies come to her. Still sends nothing: /nudge only logs (qa_hk_nudges) so those cleans drop off.
//   POST /nudge {code, cleanerId, res[], action: copied|slack, text} -> {ok}
// v12 (5 Dec, Clean Check "do it for me" A4 merged with B1): the task-5 HomHero-only nudge drafts now skip team jobs, known
//   app-bug misses (Needs attention closed with a bug / sync / offline note) and cleans ticked under 6 hours ago (the offline
//   outbox may still send). Already skipped: owner cleans, testers, TEST- bookings, no-signal phone checks (qa_phone_pending),
//   housekeepers before their checks_from date. Still drafts only: the office copies it and sends from her own Slack.
import { createClient } from "jsr:@supabase/supabase-js@2";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const ORIGINS = ["https://analysis-maker.github.io", "https://professionalholidayhomes.com.au", "https://www.professionalholidayhomes.com.au"];
const corsFor = (req: Request) => { const o = req.headers.get("origin") ?? ""; return { "access-control-allow-origin": ORIGINS.includes(o) ? o : ORIGINS[0], "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "content-type", "vary": "origin" }; };
const TZ = "Australia/Sydney";
const sydDate = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date(ms));
const sydHM = (ms: number) => { const p = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(ms)).split(":"); return Number(p[0]) * 60 + Number(p[1]); };
const addDays = (s: string, n: number) => { const x = new Date(s + "T12:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const DEAD = new Set(["Cancelled", "Quote"]);
const isOwner = (n: unknown) => /\(owners?\)|\bowners?\b/i.test(String(n ?? ""));
const isTestName = (n: unknown) => /\btest\b/i.test(String(n ?? ""));
const hkName = (n: unknown) => String(n ?? "").replace(/^Buzy Bee Cleaning - /i, "").trim();
const chunk = <T,>(a: T[], n: number) => { const o: T[][] = []; for (let i = 0; i < a.length; i += n) o.push(a.slice(i, i + n)); return o; };
async function inList(table: string, cols: string, col: string, vals: string[], extra?: (q: any) => any) {
  const out: any[] = [];
  for (const part of chunk([...new Set(vals)], 150)) { if (!part.length) continue; let q = sb.from(table).select(cols).in(col, part); if (extra) q = extra(q); const { data } = await q; out.push(...(data ?? [])); }
  return out;
}

async function who(code: unknown): Promise<{ name: string; role: "manager" | "office" } | null> {
  const c = String(code ?? "").replace(/\s+/g, "");
  if (!/^\d{4,10}$/.test(c)) return null;
  const { data: cfg } = await sb.from("qa_app_config").select("key, value").in("key", ["manager_codes", "today_staff"]);
  const mgr = (cfg ?? []).find((r: any) => r.key === "manager_codes")?.value;
  const hit = Array.isArray(mgr) ? (mgr as any[]).find((m) => String(m.code) === c) : null;
  if (hit) return { name: String(hit.name || "Housekeeping Manager"), role: "manager" };
  const extra = (cfg ?? []).find((r: any) => r.key === "today_staff")?.value;
  const allowed = new Set(Array.isArray(extra) ? (extra as any[]).map(String) : []);
  const { data: st } = await sb.from("qa_staff_codes").select("staff_name, active, view, admin").eq("code", c).maybeSingle();
  if (st && st.active && String(st.view ?? "office") !== "maintenance" && (st.admin || allowed.has(c))) return { name: String(st.staff_name), role: "office" };
  return null;
}

// Guest-facing words in a housekeeper note (damage, smell, pests, safety).
const NOTE_RISK = /\b(damage|damaged|broken|smell|smelly|odou?r|pest|cockroach|roach|rat|mice|mouse|ant|ants|mould|mold|leak|leaking|unsafe|safety|hazard|flood|blocked)\b/i;
const SCREEN_RE = /screen|printed photo|photo of a photo|photo of the (phone|screen)|picture of a (phone|screen|photo)|photograph of a photo|screenshot/i;
const flagText = (f: any) => `${f?.note ?? ""} ${f?.label ?? ""} ${f?.text ?? ""}`;
const hasScreenFlag = (flags: any) => (Array.isArray(flags) ? flags : []).some((f) => SCREEN_RE.test(flagText(f)));
// type 1..8 base so screen photos (7) can outrank a generic low score (3), consumables (8) sit with other office chores.
const TYPE_BASE = [0, 5000, 4000, 3000, 2000, 1000, 500, 3500, 900];

async function build(me: { name: string; role: string }) {
  const now = Date.now(), T = sydDate(now), Y = addDays(T, -1), TM = addDays(T, 1), hm = sydHM(now);
  const toThree = Math.max(0, 15 * 60 - hm);

  // Cleans yesterday, today, tomorrow.
  const cleans: any[] = [];
  for (let i = 0; i < 10; i++) {
    const { data } = await sb.from("qa_cleans").select("res, property_id, property_name, clean_date, cleaner_id, cleaner_name, hh_status, hh_cleaned_at, next_arrival_at, back_to_back, synced_at")
      .gte("clean_date", Y).lte("clean_date", TM).order("clean_date").order("res").range(i * 1000, i * 1000 + 999);
    cleans.push(...(data ?? [])); if (!data || data.length < 1000) break;
  }
  const liveC = cleans.filter((c) => !DEAD.has(c.hh_status) && !/not\s*required/i.test(c.hh_status || "") && !String(c.res || "").startsWith("TEST-") && !isTestName(c.property_name));
  const yC = liveC.filter((c) => c.clean_date === Y && !isOwner(c.cleaner_name) && !isTestName(c.cleaner_name));
  const tC = liveC.filter((c) => c.clean_date === T);
  const mC = liveC.filter((c) => c.clean_date === TM);
  const unassigned = (c: any) => !c.cleaner_id || !String(c.cleaner_name || "").trim();
  const arrivalToday = (c: any) => !!c.next_arrival_at && String(c.next_arrival_at).slice(0, 10) === T;

  // Freshness: last HomHero sync of the clean list.
  const lastSync = cleans.filter((c) => c.clean_date >= T).reduce((m: number, c: any) => Math.max(m, Date.parse(c.synced_at || "") || 0), 0);
  const stale = hm >= 6 * 60 && hm <= 19 * 60 && lastSync > 0 && now - lastSync > 140 * 60000;

  const yRes = yC.map((c) => String(c.res));
  const subs = await inList("qa_submissions", "id, res, cleaner_name, submitted_at, extra, absent, photos_due", "res", yRes, (q) => q.not("submitted_at", "is", null));
  const subOf = new Map<string, any>(); for (const s of subs) { const o = subOf.get(String(s.res)); if (!o || s.submitted_at > o.submitted_at) subOf.set(String(s.res), s); }
  const ai = await inList("qa_ai_reviews", "submission_id, score, verdict, flags, checked_at", "submission_id", [...subOf.values()].map((s: any) => String(s.id)), (q) => q.eq("status", "done"));
  const aiOf = new Map(ai.map((a: any) => [String(a.submission_id), a]));
  const arr = await inList("qa_arrivals", "res, arrived_at, test", "res", yRes, (q) => q.eq("test", false));
  const arrived = new Set(arr.map((a: any) => String(a.res)));
  const pend = await inList("qa_phone_pending", "res, completed_at, test", "res", yRes, (q) => q.not("completed_at", "is", null));
  const onPhone = new Set(pend.filter((p: any) => !p.test && !subOf.has(String(p.res))).map((p: any) => String(p.res)));
  const { data: liveCodes } = await sb.from("qa_cleaner_codes").select("cleaner_id, cleaner_name, checks_from, first_seen_at, slack_id").eq("active", true).is("team_of", null).not("checks_from", "is", null);
  const pilotFrom = new Map((liveCodes ?? []).filter((k: any) => !/^TEST/i.test(String(k.cleaner_id))).map((k: any) => [String(k.cleaner_id), String(k.checks_from)]));
  const inPilot = (c: any) => c.cleaner_id && pilotFrom.has(String(c.cleaner_id)) && String(pilotFrom.get(String(c.cleaner_id))) <= String(c.clean_date);
  const propIds = [...new Set(yC.map((c) => String(c.property_id)).filter(Boolean))];
  const decided = new Set((await inList("qa_property_absent", "property_id, slot", "property_id", propIds)).map((r: any) => r.property_id + "|" + r.slot));

  // Needs attention cards on yesterday's cleans (same rules as attn-api).
  type Btn = { label: string; href: string; screen: string };
  type Cand = { key: string; res?: string; pattern: string; type: number; pts: number; property: string; why: string; chips: string[]; arrival: boolean; since: number; buttons: { label: string; href: string; screen: string }[]; noSkip?: boolean; resList?: string[]; msg?: Msg };
  type Msg = { cleanerId: string; res: string[]; text: string; slack: string | null; first: string };
  const attn = new Map<string, { keys: string[]; kinds: string[]; c: any; s: any; a: any; note?: string; at: number }>();
  const addCard = (c: any, s: any, key: string, kind: string, at: number) => { const r = String(c.res); const x = attn.get(r) ?? { keys: [], kinds: [], c, s, a: null, at }; x.keys.push(key); x.kinds.push(kind); attn.set(r, x); return x; };
  for (const c of yC) {
    const s = subOf.get(String(c.res));
    if (s) {
      const a: any = aiOf.get(String(s.id)), ex: any = s.extra ?? {}, at = Date.parse(s.submitted_at);
      if (a && String(a.verdict ?? "") !== "to_standard") addCard(c, s, "ai:" + s.id, "ai", at).a = a;
      const note = String(ex.note ?? "").trim(); if (note) addCard(c, s, "note:" + c.res, "note", at).note = note;
      if (ex.guestsOver) addCard(c, s, "guests:" + c.res, "guests", at);
    } else if (c.hh_cleaned_at && inPilot(c) && !onPhone.has(String(c.res))) addCard(c, null, "missed:" + c.res, "missed", Date.parse(String(c.hh_cleaned_at).replace(" ", "T") + "+11:00"));
  }
  const allKeys = [...attn.values()].flatMap((x) => x.keys);
  const handled = new Set<string>([...(await inList("qa_attn_done", "key", "key", allKeys)).map((r: any) => r.key),
    ...(await inList("qa_attention_posts", "key, handled_at", "key", allKeys, (q) => q.eq("test", false).not("handled_at", "is", null))).map((r: any) => r.key)]);

  const Yd = Y, base = "office.html";
  const openClean = (res: string): { label: string; href: string; screen: string } => ({ label: "Open clean", href: `${base}?date=${Yd}&open=${encodeURIComponent(res)}&tab=cleans`, screen: "clean" });
  const cands: Cand[] = [];
  const typed = new Map<string, number>(); // res -> type already given (dedupe)
  const arrChip = (a: boolean, c: any) => a ? "Arrival today" : c.next_arrival_at && String(c.next_arrival_at).slice(0, 10) === TM ? "Next arrival tomorrow" : "";
  const timePts = Math.min(200, Math.max(0, Math.floor((hm - 600) / 2)));

  // Type 1a: yesterday's departure, still not done (no clean check, not ticked in HomHero, not finished on a phone).
  for (const c of yC) {
    const r = String(c.res);
    if (subOf.has(r) || c.hh_cleaned_at || onPhone.has(r)) continue;
    const a = arrivalToday(c), un = unassigned(c);
    cands.push({ key: "t1:" + r, res: r, pattern: "t1.yesterday_open", type: 1, pts: 300 + (a ? 400 : 0) + timePts + (un ? 100 : 0), property: c.property_name,
      why: (un ? "Yesterday's departure had no housekeeper and" : arrived.has(r) ? "Yesterday's departure was started but" : "Yesterday's departure") + " is still not done (no clean check, not ticked in HomHero)." + (a ? " Guests arrive today." : ""),
      chips: ["From yesterday", arrChip(a, c), a ? hrs(toThree) + " to 3pm" : ""].filter(Boolean), arrival: a, since: Date.parse(Y + "T00:00:00+11:00"),
      buttons: [openClean(r), ...(un ? [{ label: "Open Cover", href: base + "?tab=cover", screen: "cover" }] : [])], noSkip: a });
    typed.set(r, 1);
  }
  // Type 1b: today's clean with no housekeeper and guests arriving today.
  for (const c of tC) {
    const r = String(c.res);
    if (!unassigned(c) || !arrivalToday(c)) continue;
    cands.push({ key: "t1:" + r, res: r, pattern: "t1.today_unassigned_arrival", type: 1, pts: 600 + timePts, property: c.property_name,
      why: "Today's clean has no housekeeper. Guests arrive today." + (stale ? " Check in HomHero." : ""),
      chips: ["Today", "Arrival today", hrs(toThree) + " to 3pm"], arrival: true, since: now,
      buttons: [{ label: "Open clean", href: `${base}?date=${T}&open=${encodeURIComponent(r)}&tab=cleans`, screen: "clean" }, { label: "Open Cover", href: base + "?tab=cover", screen: "cover" }], noSkip: true });
    typed.set(r, 1);
  }
  // Type 7 (2 Dec, Ian after weekly review): yesterday's clean check with a photo that looks like a screen or a printed photo,
  // and not yet marked AI right / wrong. Own task so it can show in the Top 5. Generic wording only.
  for (const c of yC) {
    const r = String(c.res); if (typed.has(r)) continue;
    const s = subOf.get(r); if (!s) continue;
    const a: any = aiOf.get(String(s.id)); if (!a || a.checked_at || !hasScreenFlag(a.flags)) continue;
    const k = attn.get(r); if (k && k.keys.every((x) => handled.has(x))) continue;
    const ar = arrivalToday(c);
    cands.push({ key: "t7:" + r, res: r, pattern: "t7.screen_photo", type: 7, pts: 200 + (ar ? 300 : 0), property: c.property_name,
      why: "A photo on yesterday's clean check looks like a photo of a screen or a print, so that room cannot be verified." + (ar ? " Guests arrive today." : ""),
      chips: ["From yesterday", "Screen or print", arrChip(ar, c)].filter(Boolean), arrival: ar, since: Date.parse(s.submitted_at),
      buttons: [{ label: "Open photos", href: `${base}?date=${Yd}&open=${encodeURIComponent(r)}&tab=cleans`, screen: "ai" }] });
    typed.set(r, 7);
  }
  // Type 3 (before type 2, Ian 2 Dec): yesterday's AI score 2.5 or lower not actioned yet (not marked AI right / wrong,
  // card not handled) is its own task, even when it also has a Needs attention card.
  for (const c of yC) {
    const r = String(c.res); if (typed.has(r)) continue;
    const s = subOf.get(r); if (!s) continue;
    const a: any = aiOf.get(String(s.id)); if (!a || a.score === null || Number(a.score) > 2.5 || a.checked_at) continue;
    const k = attn.get(r); if (k && k.keys.every((x) => handled.has(x))) continue;
    const ar = arrivalToday(c), next1 = !!c.next_arrival_at && String(c.next_arrival_at).slice(0, 10) === TM;
    cands.push({ key: "t3:" + r, res: r, pattern: "t3.ai_under3", type: 3, pts: Math.round((3 - Number(a.score)) * 200) + (ar ? 300 : next1 ? 100 : 0) + 50, property: c.property_name,
      why: `Yesterday's clean scored ${Number(a.score)} on the AI photo review and has not been actioned yet.` + (ar ? " Guests arrive today." : ""),
      chips: ["From yesterday", arrChip(ar, c)].filter(Boolean), arrival: ar, since: Date.parse(s.submitted_at),
      buttons: [{ label: "Open photos and score", href: `${base}?date=${Yd}&open=${encodeURIComponent(r)}&tab=cleans`, screen: "ai" }] });
    typed.set(r, 3);
  }
  // Type 2: open Needs attention cards on yesterday's cleans.
  for (const [r, x] of attn) {
    if (typed.has(r)) continue;
    if (x.keys.every((k) => handled.has(k))) continue;
    const c = x.c, a = arrivalToday(c), ageH = Math.max(0, (now - x.at) / 3600000);
    const flags: any[] = Array.isArray(x.a?.flags) ? x.a.flags : [];
    const keysFlag = flags.some((f) => /keys/.test(String(f.slot ?? "")) && f.severity !== "minor");
    const highFlag = flags.some((f) => f.severity === "high");
    const noteRisk = !!x.note && NOTE_RISK.test(x.note);
    const sc = x.a && x.a.score !== null ? Number(x.a.score) : null;
    const guestFacing = keysFlag || highFlag || noteRisk || (sc !== null && sc <= 2.5);
    const parts: string[] = [];
    if (keysFlag) parts.push("Keys photo flagged on yesterday's clean.");
    else if (x.a) parts.push(`AI photo review flagged yesterday's clean${sc !== null ? " (score " + sc + ")" : ""}.`);
    if (x.kinds.includes("missed")) parts.push("Ticked in HomHero, no clean check.");
    if (x.note) parts.push(noteRisk ? "Housekeeper note about damage, smell, pests or safety." : "Housekeeper left a note for the office.");
    if (x.kinds.includes("guests")) parts.push("More guests than booked.");
    const pattern = keysFlag ? "t2.keys_photo" : x.a ? "t2.ai_flag" : x.kinds.includes("missed") ? "t2.missed_check" : x.note ? "t2.hk_note" : "t2.more_guests";
    cands.push({ key: "t2:" + r, res: r, pattern, type: 2, pts: (a ? 400 : 0) + (guestFacing ? 300 : 0) + Math.min(150, Math.floor(ageH * 10)), property: c.property_name,
      why: parts.slice(0, 2).join(" ") + (a ? " Guests arrive today." : ""), chips: ["Card open " + Math.max(1, Math.round(ageH)) + "h", arrChip(a, c)].filter(Boolean), arrival: a, since: x.at,
      buttons: [{ label: "Open card", href: base + "?tab=attention", screen: "attention" }], noSkip: a });
    typed.set(r, 2);
  }
  // Type 4: yesterday's clean check with photos that never arrived, or "not at this property" still waiting for an office decision.
  for (const c of yC) {
    const r = String(c.res); if (typed.has(r)) continue;
    const s = subOf.get(r); if (!s) continue;
    const due: string[] = Array.isArray(s.photos_due?.slots) ? s.photos_due.slots.map(String) : [];
    const late = due.length && now - Date.parse(s.submitted_at) > 30 * 60000 ? due : [];
    const abs: string[] = Array.isArray(s.absent) ? s.absent.map(String) : [];
    const open = abs.filter((slot) => !decided.has(String(c.property_id) + "|" + slot));
    if (!late.length && !open.length) continue;
    const a = arrivalToday(c), keys = late.some((x) => /keys/.test(x));
    const why = late.length ? `${late.length} photo${late.length === 1 ? "" : "s"} from yesterday's clean check never arrived${keys ? " (including the keys photo)" : ""}.` : `"Not at this property" waiting for an office decision (${open.length}).`;
    cands.push({ key: "t4:" + r, res: r, pattern: late.length ? "t4.missing_photo" : "t4.not_at_property", type: 4, pts: (a ? 400 : 0) + (keys ? 300 : 0) + Math.min(100, (late.length + open.length) * 20), property: c.property_name,
      why: why + (a ? " Guests arrive today." : ""), chips: ["From yesterday", arrChip(a, c)].filter(Boolean), arrival: a, since: Date.parse(s.submitted_at), buttons: [openClean(r)] });
    typed.set(r, 4);
  }
  // Type 5 (Ian 2 Dec): housekeepers who need a nudge, one line per person with every reason: should have started (start
  // date today or earlier, never signed in), new and struggling (started in the last 14 days, under 70% of cleans checked),
  // mixing HomHero and Clean Check (last 7 days), or yesterday's cleans with no clean check. Listed even when those cleans
  // are also Needs attention cards. Only housekeepers in the rollout (they have a start date); the paused rest are not.
  const codeRows = (liveCodes ?? []).filter((k: any) => !/^TEST/i.test(String(k.cleaner_id)) && !isTestName(k.cleaner_name) && !isOwner(k.cleaner_name) && String(k.checks_from) <= T);
  const wk0 = addDays(T, -7), d14 = addDays(T, -14);
  const wkC = (await inList("qa_cleans", "res, cleaner_id, clean_date, hh_status, hh_cleaned_at, property_name, cleaner_name", "cleaner_id", codeRows.map((k: any) => String(k.cleaner_id)), (q) => q.gte("clean_date", wk0).lte("clean_date", Y)))
    .filter((c: any) => !DEAD.has(c.hh_status) && !/not\s*required/i.test(c.hh_status || "") && !String(c.res || "").startsWith("TEST-") && !isTestName(c.property_name) && inPilot(c));
  const wkSub = new Set((await inList("qa_submissions", "res", "res", wkC.map((c: any) => String(c.res)), (q) => q.not("submitted_at", "is", null))).map((x: any) => String(x.res)));
  const dshort = (d: string) => new Date(d + "T12:00:00Z").toLocaleDateString("en-AU", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
  // v8: cleans already covered by a draft the office copied or opened in Slack (never drafted twice).
  const nudged = new Set<string>(((await sb.from("qa_hk_nudges").select("res").gte("day", addDays(T, -14))).data ?? []).flatMap((n: any) => (n.res ?? []).map(String)));
  const firstOf = (n: string) => { const b = n.replace(/\s*\(.*\)\s*$/, "").trim(); const m = b.match(/^(\S+)\s*&\s*(\S+)/); return m ? m[1] + " & " + m[2] : b.split(/\s+/)[0] || "there"; };
  const propShort = (n: string) => String(n || "").split(" - ")[0].trim();
  const joinAnd = (a: string[]) => a.length <= 1 ? (a[0] ?? "") : a.slice(0, -1).join(", ") + " and " + a[a.length - 1];
  const dnc = (d: string) => dshort(d).replace(",", "");
  const draftFor = (first: string, list: any[], never: boolean) => {
    const many = list.length > 1;
    const byProp = new Map<string, string[]>(); for (const c of list) { const p = propShort(c.property_name); byProp.set(p, [...(byProp.get(p) ?? []), dnc(String(c.clean_date))]); }
    const what = list.length > 3 ? `your last ${list.length} cleans (since ${dnc(String(list[0].clean_date))})` : joinAnd([...byProp].map(([p, ds]) => `${p} (${joinAnd(ds)})`));
    return `Hi ${first}, thanks for getting ${what} done. It looks like ${many ? "they were" : "it was"} ticked off in HomHero, but the clean check${many ? "s" : ""} didn't come through in the Clean Check app. ` +
      `When you can, please do your clean checks in the app (checklist and photos), as that's where we get the photos from now. ` +
      (never ? `If you haven't been able to get into the app yet, your code is in the welcome email from Professional Holiday Homes, or just let me know and I'll send it again. ` : `If anything stopped it working, just let me know and we'll sort it out. `) + `Thanks so much!`;
  };
  const wkRes = wkC.map((c: any) => String(c.res));
  const teamRes = new Set<string>((await inList("qa_team_jobs", "res", "res", wkRes)).map((x: any) => String(x.res)));
  const bugRes = new Set<string>((await inList("qa_attn_done", "res, note", "res", wkRes)).filter((x: any) => /\b(bug|glitch|sync|synced|offline|app (issue|problem|fault))\b/i.test(String(x.note ?? ""))).map((x: any) => String(x.res)));
  const fresh6 = new Intl.DateTimeFormat("sv-SE", { timeZone: TZ, dateStyle: "short", timeStyle: "short" }).format(new Date(Date.now() - 6 * 3600000));
  const tooFresh = (c: any) => !!c.hh_cleaned_at && String(c.hh_cleaned_at).replace("T", " ").slice(0, 16) > fresh6;
  for (const k of codeRows) {
    const id = String(k.cleaner_id), name = hkName(k.cleaner_name), from = String(k.checks_from);
    const mine = wkC.filter((c: any) => String(c.cleaner_id) === id && String(c.clean_date) >= from);
    const checked = mine.filter((c: any) => wkSub.has(String(c.res))).length;
    const hhList = mine.filter((c: any) => !wkSub.has(String(c.res)) && c.hh_cleaned_at && !onPhone.has(String(c.res)) && !teamRes.has(String(c.res)) && !bugRes.has(String(c.res)) && !tooFresh(c)).sort((a: any, b: any) => String(a.clean_date).localeCompare(String(b.clean_date)));
    const hhOnly = hhList.length;
    const hhNew = hhList.filter((c: any) => !nudged.has(String(c.res)));
    const yMine = yC.filter((c: any) => String(c.cleaner_id) === id && inPilot(c));
    const yNo = yMine.filter((c: any) => !subOf.has(String(c.res)) && !onPhone.has(String(c.res)));
    const todayN = tC.filter((c: any) => String(c.cleaner_id) === id).length;
    const never = !k.first_seen_at, startsToday = from === T, isNew = from >= d14;
    const mixed = checked > 0 && hhOnly > 0;
    const struggling = isNew && !never && mine.length >= 2 && checked / mine.length < 0.7;
    const justStarted = from >= addDays(T, -3); // Ian 2 Dec: the newest batch is always listed so the first days get watched
    if (!never && !mixed && !struggling && !yNo.length && !justStarted && !hhNew.length) continue;
    const parts: string[] = [], chips: string[] = [];
    if (never && startsToday) { parts.push(`Starts on Clean Check today and hasn't signed in yet${todayN ? ` (${todayN} clean${todayN === 1 ? "" : "s"} today)` : ""}.`); chips.push("Starts today"); }
    else if (never) { parts.push(`Started ${dshort(from)} but has never signed in.`); chips.push("Never signed in"); }
    if (struggling) { parts.push(`New (started ${dshort(from)}): ${checked} of ${mine.length} cleans checked so far.`); chips.push("New"); }
    if (mixed) { parts.push(`Last 7 days: ${checked} clean check${checked === 1 ? "" : "s"}, ${hhOnly} ticked in HomHero only. The bulk clear on Needs attention can close the HomHero-only ones. Nothing is sent from Today.`); chips.push("HomHero only"); }
    if (hhOnly && !mixed) { parts.push(`Last 7 days: ${hhOnly} clean${hhOnly === 1 ? "" : "s"} ticked in HomHero with no clean check.`); chips.push("HomHero only"); }
    if (yNo.length && !never) parts.push(`${yNo.length} of ${yMine.length} cleans yesterday with no clean check.`);
    if (hhOnly && !hhNew.length) chips.push("Messaged");
    if (justStarted && !never && !struggling) { parts.push(startsToday ? `Starts on Clean Check today and has signed in${todayN ? ` (${todayN} clean${todayN === 1 ? "" : "s"} today)` : ""}.` : `New batch (started ${dshort(from)}): ${checked} of ${mine.length} cleans checked so far.`); chips.push("New batch"); }
    const arr = yNo.some((c: any) => arrivalToday(c));
    cands.push({ key: "t5:" + id, pattern: never ? (startsToday ? "t5.starts_today" : "t5.never_signed_in") : struggling ? "t5.new_struggling" : mixed ? "t5.mixed" : yNo.length ? "t5.no_check" : "t5.new_batch", type: 5,
      pts: (justStarted ? 50 : 0) + (never ? (startsToday && todayN ? 450 : 400) : 0) + (struggling ? 200 : 0) + (mixed ? 150 : 0) + (hhNew.length ? 120 : 0) + Math.min(300, yNo.length * 100) + (arr ? 300 : 0), property: name,
      why: parts.join(" ") + (arr ? " One has guests arriving today." : ""), chips, arrival: arr, since: Date.parse(from + "T00:00:00+11:00"),
      buttons: [{ label: "Open their cleans", href: `${base}?date=${yNo.length ? Yd : T}&tab=cleans&who=${encodeURIComponent(name)}`, screen: "cleans" }], resList: yNo.map((c: any) => String(c.res)),
      msg: hhNew.length ? { cleanerId: id, res: hhNew.map((c: any) => String(c.res)), text: draftFor(firstOf(name), hhNew, never), slack: k.slack_id ? String(k.slack_id) : null, first: firstOf(name) } : undefined });
  }

  // Type 6 (Ian, Bella weekly catch-up 2 Dec): guest-facing risks for the week ahead. Read only, buttons open existing tabs.
  //  a) listings with a low guest review in the last 7 days (overall under 80% or cleanliness 3 or less): next clean and who, and
  //     whether a Feedback draft is waiting; b) busy multi-room properties (8+ cleans in the next 7 days): keys photo every clean.
  // Consumables moved to type 8 (Bella only, 2 Dec, Ian).
  const W7 = addDays(T, 6);
  const { data: lowRv } = await sb.from("qa_reviews").select("id, listing_name, reservation_id, created_at, score_pct, clean_score")
    .gte("created_at", new Date(now - 7 * 86400000).toISOString()).or("score_pct.lt.80,clean_score.lte.3").order("created_at", { ascending: false });
  const rvRes = await inList("qa_cleans", "res, property_id, property_name", "res", (lowRv ?? []).map((r: any) => String(r.reservation_id)));
  const propOfRes = new Map(rvRes.map((c: any) => [String(c.res), c]));
  const rvProps = [...new Set(rvRes.map((c: any) => String(c.property_id)).filter(Boolean))];
  const ahead = (await inList("qa_cleans", "res, property_id, property_name, clean_date, cleaner_name, hh_status", "property_id", rvProps, (q) => q.gte("clean_date", T).lte("clean_date", W7).order("clean_date")))
    .filter((c: any) => !DEAD.has(c.hh_status) && !String(c.res || "").startsWith("TEST-"));
  const { data: fbDrafts } = await sb.from("qa_hk_feedback").select("property_name").eq("status", "draft").or("test.is.null,test.eq.false");
  const hasDraft = new Set((fbDrafts ?? []).map((f: any) => String(f.property_name)));
  const seenRv = new Set<string>();
  for (const r of lowRv ?? []) {
    const pc: any = propOfRes.get(String(r.reservation_id)); const pid = pc ? String(pc.property_id) : "";
    const pname = pc ? String(pc.property_name) : String(r.listing_name ?? "").split(" - ")[0];
    if (seenRv.has(pid || pname)) continue; seenRv.add(pid || pname);
    const nx: any = pid ? ahead.find((c: any) => String(c.property_id) === pid) : null;
    const ov = r.score_pct == null ? null : Number(r.score_pct), cl = r.clean_score == null ? null : Number(r.clean_score);
    const draft = hasDraft.has(pname);
    const sev = (ov !== null && ov <= 40) || (cl !== null && cl <= 2);
    cands.push({ key: "t6:rv:" + (pid || pname), pattern: "t6.low_review", type: 6, pts: 400 + (sev ? 300 : 0) + (nx ? (nx.clean_date === T ? 200 : nx.clean_date === TM ? 150 : 50) : 0), property: pname,
      why: `Low guest review on ${dshort(sydDate(Date.parse(r.created_at)))}${ov !== null ? " (" + ov + "%" + (cl !== null ? ", cleanliness " + cl + "/5" : "") + ")" : ""}.` +
        (nx ? ` Next clean ${nx.clean_date === T ? "today" : nx.clean_date === TM ? "tomorrow" : dshort(nx.clean_date)}${nx.cleaner_name ? " (" + hkName(nx.cleaner_name) + ")" : ""}.` : " No clean in the next 7 days.") +
        (draft ? " A feedback draft is waiting in Feedback." : ""),
      chips: [sev ? "At risk" : "Low review", nx && (nx.clean_date === T || nx.clean_date === TM) ? "Clean " + (nx.clean_date === T ? "today" : "tomorrow") : ""].filter(Boolean), arrival: false, since: Date.parse(r.created_at),
      buttons: [draft ? { label: "Open Feedback", href: base + "?tab=fb", screen: "fb" } : { label: "Open Reviews", href: base + "?tab=reviews", screen: "reviews" }] });
  }
  const wk: any[] = [];
  for (let i = 0; i < 5; i++) {
    const { data } = await sb.from("qa_cleans").select("res, property_id, property_name, clean_date, cleaner_name, hh_status").gte("clean_date", T).lte("clean_date", W7).order("res").range(i * 1000, i * 1000 + 999);
    wk.push(...(data ?? [])); if (!data || data.length < 1000) break;
  }
  const grpOf = (n: string) => String(n || "").replace(/\s*[-–]\s*.*$/, "").replace(/\s+(room|unit|apt|apartment|villa|cabin)?\s*#?\d+[A-Za-z]?$/i, "").trim();
  const groups = new Map<string, { n: number; props: Set<string>; hks: Set<string>; today: number }>();
  for (const c of wk) {
    if (DEAD.has(c.hh_status) || String(c.res || "").startsWith("TEST-") || isTestName(c.property_name)) continue;
    const g = grpOf(c.property_name); const x = groups.get(g) ?? { n: 0, props: new Set(), hks: new Set(), today: 0 };
    x.n++; x.props.add(String(c.property_id)); if (c.cleaner_name) x.hks.add(hkName(c.cleaner_name)); if (c.clean_date === T) x.today++; groups.set(g, x);
  }
  for (const [g, x] of groups) {
    if (x.props.size < 3 || x.n < 8) continue;
    cands.push({ key: "t6:busy:" + g, pattern: "t6.busy_property", type: 6, pts: 200 + Math.min(300, x.n * 5), property: g,
      why: `${x.n} cleans in the next 7 days across ${x.props.size} rooms${x.hks.size ? " (" + [...x.hks].slice(0, 3).join(", ") + ")" : ""}. Keys back in the lockbox and the keys photo on every clean.`,
      chips: [x.today ? x.today + " today" : "Next 7 days"], arrival: false, since: now, buttons: [{ label: "Open Schedule", href: base + "?tab=sched", screen: "sched" }] });
  }
  // Type 8 (2 Dec, Ian): consumables ready 3+ days and not collected. Bella only: a reminder for the office, never sent to a housekeeper.
  const { data: cons } = await sb.from("qa_consumables").select("run_id, property_name, hk_name, labelled_at").or("test.is.null,test.eq.false").is("picked_up_at", null).is("missing_at", null).not("labelled_at", "is", null)
    .lte("labelled_at", new Date(now - 3 * 86400000).toISOString()).order("labelled_at");
  for (const c of cons ?? []) {
    const days = Math.floor((now - Date.parse(c.labelled_at)) / 86400000);
    cands.push({ key: "t8:cons:" + String(c.run_id).slice(0, 40), pattern: "t8.consumables_waiting", type: 8, pts: Math.min(300, days * 40), property: String(c.property_name),
      why: `Consumables ready ${days} days and not collected. Reminder for Bella / the office only; nothing is sent to the housekeeper.`, chips: ["Waiting " + days + " days", "Bella only"], arrival: false, since: Date.parse(c.labelled_at),
      buttons: [{ label: "Open Consumables", href: base + "?tab=cons", screen: "cons" }] });
  }

  // v2 (2 Dec, Ian): five daily tasks, one per kind of work, similar items grouped into one task. Always all five,
  // ranked by their most urgent item; a task with nothing in it shows as clear at the bottom.
  const { data: log } = await sb.from("qa_today_log").select("item_key, action, at").eq("day", T).eq("who", me.name).order("at");
  const state = new Map<string, { action: string; at: number }>();
  for (const l of log ?? []) { if (l.action === "skipped" || l.action === "snoozed" || l.action === "done") state.set(l.item_key, { action: l.action, at: Date.parse(l.at) }); if (l.action === "undo") state.delete(l.item_key); }
  const { data: decRows } = await sb.from("qa_today_decisions").select("item_key, action, note, at").eq("day", T).eq("who", me.name).eq("test", false).order("at");
  const decLatest = new Map<string, { action: string; note: string | null; at: string }>();
  for (const d of decRows ?? []) {
    if (d.action === "undo") decLatest.delete(d.item_key);
    else if (["approve", "edit", "suggest"].includes(d.action)) decLatest.set(d.item_key, { action: d.action, note: d.note ?? null, at: d.at });
  }
  const decisions = [...decLatest.entries()].map(([item_key, v]) => ({ item_key, action: v.action, note: v.note, at: v.at }));
  const hiddenState = (k: string) => { const s = state.get(k); return !s ? null : s.action === "skipped" ? "skipped" : s.action === "done" ? "done" : now - s.at < 3600000 ? "snoozed" : null; };

  const scored = cands.map((c) => ({ ...c, score: TYPE_BASE[c.type] + Math.min(999, c.pts) }))
    .sort((a, b) => b.score - a.score || Number(b.arrival) - Number(a.arrival) || a.since - b.since || String(a.key).localeCompare(String(b.key)));
  const items = scored;
  const TASKS: Record<number, { title: string; todo: string; button: Btn }> = {
    1: { title: "Get unfinished cleans done", todo: "Yesterday's cleans with no clean check and no HomHero tick, and today's cleans with no housekeeper where guests arrive today. Find out what happened and get each one covered.", button: { label: "Open yesterday's cleans", href: `${base}?date=${Y}&tab=cleans`, screen: "cleans" } },
    2: { title: "Clear Needs attention", todo: "Open cards from yesterday's cleans. Work them in Needs attention (Do this for me can sort them first). Guests arriving today go first.", button: { label: "Open Needs attention", href: base + "?tab=attention", screen: "attention" } },
    3: { title: "Action low AI scores", todo: "Yesterday's clean checks the AI scored under 3 that nobody has actioned yet. Open the photos, mark AI was right or AI was wrong, and get anything real fixed today.", button: { label: "Open yesterday's cleans", href: `${base}?date=${Y}&tab=cleans`, screen: "cleans" } },
    4: { title: "Sort missing photos", todo: "Photos from yesterday's clean checks that never arrived, and \"not at this property\" items waiting for your decision.", button: { label: "Open yesterday's cleans", href: `${base}?date=${Y}&tab=cleans`, screen: "cleans" } },
    6: { title: "Guest risks this week", todo: "Listings with a low guest review in the last 7 days (who cleans next, any feedback draft waiting), and busy multi-room properties where the keys photo matters every clean.", button: { label: "Open Reviews", href: base + "?tab=reviews", screen: "reviews" } },
    5: { title: "Housekeepers who need a nudge", todo: "Housekeepers in the rollout who should have started but haven't signed in, the newest batch in their first days, new starters who look stuck, anyone still ticking cleans only in HomHero, and anyone with yesterday's cleans unchecked. HomHero-only items can be cleared in bulk on Needs attention. Nothing is sent from Today. Follow up through Housekeepers.", button: { label: "Open Housekeepers", href: base + "?tab=hk", screen: "hk" } },
    7: { title: "Photos of a screen or print", todo: "Yesterday's clean checks where a photo looks like a screen or a printed photo, so the room cannot be verified. Open the photos and, if the app is failing to upload, note that for a fix. Nobody is being blamed.", button: { label: "Open yesterday's cleans", href: `${base}?date=${Y}&tab=cleans`, screen: "cleans" } },
    8: { title: "Consumables waiting (Bella only)", todo: "Consumables labelled and waiting 3 or more days. This is a ping for Bella / the office only. Nothing is sent to a housekeeper from here.", button: { label: "Open Consumables", href: base + "?tab=cons", screen: "cons" } },
  };
  const LBL5 = ["", "NOT DONE", "NEEDS ATTENTION", "AI UNDER 3", "MISSING PHOTOS", "HOUSEKEEPERS", "GUEST RISKS", "SCREEN OR PRINT", "CONSUMABLES"];
  const tasks = [1, 2, 3, 4, 5, 6, 7, 8].map((t) => {
    const its = items.filter((c) => c.type === t);
    const key = "t" + t + ":all", hs = hiddenState(key), arrival = its.some((c) => c.arrival);
    return { key, type: t, label: LBL5[t], title: TASKS[t].title, todo: TASKS[t].todo, button: TASKS[t].button, pattern: "task" + t,
      count: its.length, arrival, score: its.length ? its[0].score : 0, hidden: hs, noSkip: arrival && hm >= 13 * 60,
      items: its.slice(0, 12).map((c) => ({ key: c.key, pattern: c.pattern, type: c.type, property: c.property, why: c.why, chips: c.chips, arrival: c.arrival, buttons: c.buttons, button: c.buttons[0], noSkip: !!c.noSkip, decision: decLatest.get(c.key) || null, msg: c.msg ?? null })),
      more: Math.max(0, its.length - 12) };
  }).sort((a, b) => Number(!!a.hidden) - Number(!!b.hidden) || Number(b.count > 0) - Number(a.count > 0) || b.score - a.score || a.type - b.type)
    .map((t, i) => ({ ...t, rank: i + 1 }));

  let also: { text: string; href: string } | null = null;
  { const n = mC.filter(unassigned).length; if (n) also = { text: `Tomorrow has ${n} clean${n === 1 ? "" : "s"} with no housekeeper.`, href: me.role === "manager" ? "manager.html#resourcing" : `${base}?date=${TM}&tab=cleans` }; }
  if (!also) { const { count } = await sb.from("qa_attn_done").select("key", { count: "exact", head: true }).like("note", "Auto:%").gte("handled_at", new Date(now - 86400000).toISOString()); if ((count ?? 0) >= 20) also = { text: `Do this for me closed ${count} cards yesterday. Quick look at Show handled?`, href: base + "?tab=attention" }; }

  const shownBefore = new Set((log ?? []).filter((l: any) => l.action === "shown").map((l: any) => l.item_key));
  const newShown = tasks.filter((t) => t.count && !t.hidden && !shownBefore.has(t.key));
  if (newShown.length) await sb.from("qa_today_log").insert(newShown.map((t) => ({ day: T, who: me.name, role: me.role, item_key: t.key, pattern: t.pattern, type: t.type, rank: t.rank, score: t.score, action: "shown" })));

  const yChecked = yC.filter((c) => subOf.has(String(c.res))).length;
  const flat = scored.filter((c) => !hiddenState(c.key)).slice(0, 5).map((c, i) => ({
    key: c.key, pattern: c.pattern, type: c.type, rank: i + 1, score: c.score, label: LBL5[c.type], property: c.property,
    why: c.why, chips: c.chips, arrival: c.arrival, buttons: c.buttons, noSkip: !!c.noSkip, decision: decLatest.get(c.key) || null,
  }));

  // WR-17 / WR-18 (2 Dec, Ian): counts for a copyable daily update, and a ranked "look here first" list.
  // Built from data already loaded above. Property names only. No guest names, codes or addresses.
  let yesterdayLowScores = 0, lowScoresAddressed = 0;
  for (const c of yC) {
    const sub = subOf.get(String(c.res)); if (!sub) continue;
    const a: any = aiOf.get(String(sub.id)); if (!a || a.score == null || Number(a.score) > 2.5) continue;
    yesterdayLowScores++;
    const k = attn.get(String(c.res));
    if (a.checked_at || (k && k.keys.every((x) => handled.has(x)))) lowScoresAddressed++;
  }
  const countOf = (t: number) => tasks.find((x) => x.type === t && !x.hidden)?.count ?? 0;
  const TYPE_REASON: Record<number, { label: string; pts: number }> = {
    1: { label: "Unfinished clean", pts: 40 },
    2: { label: "Needs attention yesterday", pts: 60 },
    3: { label: "Low clean score yesterday", pts: 80 },
    4: { label: "Missing photos yesterday", pts: 50 },
    7: { label: "Screen or print photo yesterday", pts: 70 },
  };
  const PAT_REASON: Record<string, { label: string; pts: number }> = {
    "t6.low_review": { label: "Low guest review (last 7 days)", pts: 100 },
  };
  type Look = { property: string; reasons: string[]; pts: number; href: string; arrival: boolean; kinds: Set<string> };
  const byProp = new Map<string, Look>();
  for (const c of cands) {
    const meta = PAT_REASON[c.pattern] || TYPE_REASON[c.type];
    if (!meta || !c.property) continue;
    const row = byProp.get(c.property) ?? { property: c.property, reasons: [], pts: 0, href: c.buttons[0]?.href || "", arrival: false, kinds: new Set() };
    if (!row.kinds.has(meta.label)) { row.kinds.add(meta.label); row.reasons.push(meta.label); row.pts += meta.pts; }
    if (c.arrival) row.arrival = true;
    if (!row.href && c.buttons[0]?.href) row.href = c.buttons[0].href;
    byProp.set(c.property, row);
  }
  for (const row of byProp.values()) {
    if (row.reasons.length >= 2) { row.reasons.push("Repeat issues"); row.pts += 40; }
    if (row.arrival) row.pts += 30;
  }
  const lookFirst = [...byProp.values()].sort((a, b) => b.pts - a.pts || a.property.localeCompare(b.property)).slice(0, 8)
    .map((r, i) => ({ rank: i + 1, property: r.property, reasons: r.reasons, arrival: r.arrival, href: r.href }));

  return { ok: true, name: me.name, role: me.role, today: T, yesterday: Y, now: new Date(now).toISOString(), toThreePm: toThree,
    freshness: { lastSync: lastSync ? new Date(lastSync).toISOString() : null, stale },
    summary: { yesterdayCleans: yC.length, yesterdayChecked: yChecked, yesterdayLowScores, lowScoresAddressed,
      attentionOpen: countOf(2), consumablesWaiting: countOf(8), unfinishedCleans: countOf(1), guestRisks: countOf(6) },
    stuck: yC.filter((c) => onPhone.has(String(c.res))).length,
    tasks, items: flat, decisions, lookFirst, also };
}
function hrs(min: number) { const h = Math.floor(min / 60), m = min % 60; return min <= 0 ? "Past" : h ? `${h}h ${m}m` : `${m}m`; }

Deno.serve(async (req) => {
  const cors = corsFor(req);
  const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "content-type": "application/json", "cache-control": "no-store" } });
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") return json({ error: "Use POST." }, 405);
  const route = new URL(req.url).pathname.split("/").pop() ?? "";
  let body: any; try { body = await req.json(); } catch { return json({ error: "Bad request." }, 400); }
  const me = await who(body.code);
  if (!me) { await sleep(600); return json({ error: "That code can't open Today." }, 403); }
  try {
    if (route === "login") return json({ ok: true, name: me.name, role: me.role });
    if (route === "list") return json(await build(me));
    if (route === "nudge") {
      const cleanerId = String(body.cleanerId ?? "").slice(0, 20), action = String(body.action ?? "");
      const res = (Array.isArray(body.res) ? body.res : []).map(String).filter((r: string) => /^[\w-]{1,20}$/.test(r) && !r.startsWith("TEST-")).slice(0, 20);
      if (!/^\w{1,20}$/.test(cleanerId) || !["copied", "slack"].includes(action) || !res.length) return json({ error: "Bad request." }, 400);
      const { data: k } = await sb.from("qa_cleaner_codes").select("cleaner_id").eq("cleaner_id", cleanerId).is("member_name", null).maybeSingle();
      if (!k) return json({ error: "Bad request." }, 400);
      const { error } = await sb.from("qa_hk_nudges").insert({ day: sydDate(Date.now()), cleaner_id: cleanerId, res, who: me.name, action, text: String(body.text ?? "").slice(0, 2000) || null });
      return error ? json({ error: "Could not save." }, 500) : json({ ok: true });
    }
    if (route === "act") {
      const logActs = ["opened", "reason"];
      const decActs = ["approve", "edit", "suggest"];
      const bothActs = ["done", "skipped", "snoozed", "undo"]; // saved for learning AND for the hide state
      let action = String(body.action ?? "");
      if (![...logActs, ...decActs, ...bothActs].includes(action)) return json({ error: "Bad request." }, 400);
      const key = String(body.key ?? "").slice(0, 100);
      if (!/^t[1-8](:[A-Za-z0-9._' #&+\/-]{1,60})+$/.test(key)) return json({ error: "Bad request." }, 400);
      // Safety floor: after 1pm an item with guests arriving today can be snoozed, not skipped.
      if (action === "skipped" && body.noSkip === true) action = "snoozed";
      const T = sydDate(Date.now());
      const note = ["approve", "edit", "suggest"].includes(action) ? String(body.note ?? body.reason ?? "").replace(/\s+/g, " ").trim().slice(0, 400) || null : null;
      const dec = { day: T, who: me.name, role: me.role, item_key: key, pattern: String(body.pattern ?? "").slice(0, 40) || null,
        type: Number(body.type) || null, rank: Number(body.rank) || null, action, note, test: false };
      if (decActs.includes(action)) {
        const { error } = await sb.from("qa_today_decisions").insert(dec);
        return error ? json({ error: "Could not save." }, 500) : json({ ok: true, action, stored: "server" });
      }
      if (bothActs.includes(action)) {
        const { error: e1 } = await sb.from("qa_today_decisions").insert(dec);
        const { error: e2 } = await sb.from("qa_today_log").insert({ day: T, who: me.name, role: me.role, item_key: key, pattern: dec.pattern,
          type: dec.type, rank: dec.rank, score: Number(body.score) || null, action, reason: null, next_screen: null });
        return e1 || e2 ? json({ error: "Could not save." }, 500) : json({ ok: true, action, stored: "server" });
      }
      const { error } = await sb.from("qa_today_log").insert({ day: T, who: me.name, role: me.role, item_key: key, pattern: String(body.pattern ?? "").slice(0, 40) || null,
        type: Number(body.type) || null, rank: Number(body.rank) || null, score: Number(body.score) || null, action,
        reason: action === "reason" ? String(body.reason ?? "").replace(/\s+/g, " ").trim().slice(0, 300) || null : null, next_screen: String(body.next ?? "").slice(0, 20) || null });
      return error ? json({ error: "Could not save." }, 500) : json({ ok: true, action });
    }
    return json({ error: "Not found." }, 404);
  } catch (e) { console.error(route, e); return json({ error: "Could not load. Try again in a minute." }, 500); }
});
