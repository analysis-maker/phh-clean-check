// PHH Clean Check - maint-extras-staging (Supabase Edge Function, Deno).
// Source saved from the deployed maint-extras-staging (v2) on 29 Dec 2026.
// STAGING ONLY. Live maint-extras is not changed by this file.
//
// 29 Dec 2026 (Ian for Craig Reid / FixCheck): /owner-sync used to map only exact
// yes/no values. Annotated cells such as "Yes - Call Wayne Parrot for electrical issues."
// or "Yes - 06/10/2026" became NULL, and the dashboard treated NULL as not opted out.
// Anything starting with Yes is now opted out. The raw cell and any condition note
// are stored in maint_opt_out_raw and maint_opt_out_note (migration 20261229).
//
// Small add-on for the maintenance dashboard so the big functions don't need redeploying:
//   Owner emails (Angus: "automate the owner emails, 10 times faster"): a ready email to the owner, from Angus's own
//   Help Scout saved reply, filled in with the owner's first name, the property, the issue and the HomHero job number.
//   /owner-send sends it (Ian, 12 Nov: "writes as Angus from the maintenance helpdesk"): the n8n workflow "PHH Clean Check -
//   Owner Email Send (Maintenance)" creates a closed Help Scout conversation in the Maintenance mailbox
//   (maintenance@professionalholidayhomes.com.au) as Angus Hutchinson; Help Scout adds his signature. One email per tap.
//   House gas round every two weeks (Angus): when it was last done and when it is next due.
//   BBQ gas to Process Street (Angus): hand-off routes for the n8n workflow that starts the "Gas Bottle Order Form" run.
// Routes (POST JSON):
//   staff codes (qa_staff_codes, any view incl. maintenance), body {code, ...}:
//     /owner-props   -> {ok, props{key: {optOut, hasEmail}}}          no emails, for the "Opted out" chip
//     /owner-list    -> {ok, rows[{name, first, optOut, hasEmail}]}   every property in the PHH Property Database
//     /owner-send    -> {ok, id}                                      body: {to, subject, body, first?, property, key?, template}
//     /owner-draft   -> {ok, found, to, first, optOut, subject, body} body: {property, issue?, job?, template: optout|owner|blank}
//     /comm-log      -> {ok}                                          body: {key?, property, template, subject}  "Owner emailed" record
//     /comm-list     -> {ok, rows[]}                                  body: {days?}
//     /gas-round     -> {ok, intervalDays, lastDone, lastBy, note, nextDue, due}
//     /gas-round-done -> same as /gas-round                           body: {doneOn?, note?}
//   n8n (header x-sync-key):
//     /owner-sync    -> {ok, saved}   body: {rows:[{name, first, owner, email, optOut}]}  owner contacts from the Hub sheet (read only there)
//     /gas-due       -> {ok, due, text}  whether the house gas round is due today (for the reminder workflow)
//     /gas-ps-pending -> {ok, rows[]}  body: {days?}  BBQ gas ticked in Clean Check, not yet handed to Process Street
//     /gas-ps-done   -> {ok}          body: {id, run?, note}  saves the run id (or why it was skipped) on that clean check
// TEST- bookings are never handed to Process Street.
import { createClient } from "jsr:@supabase/supabase-js@2";
import { parseOptOut } from "./optout.ts";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const ORIGINS = ["https://analysis-maker.github.io", "https://professionalholidayhomes.com.au"];
const SYNC_KEY_SHA256 = "a2579f8029fdd60249a3354216c54ad6d0659a57dc33222d9090227437b4428f";
const SYNC_KEY = Deno.env.get("SYNC_KEY") ?? "phhsync_uoOSMZEs9XRkrmfZiSkAFGWvtxuP0Vfb";
const SEND_HOOK = "https://professionalholidayhomes.app.n8n.cloud/webhook/phhcc-owner-email";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sydDate = (offsetDays = 0) => new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney" }).format(new Date(Date.now() + offsetDays * 86400000));

async function syncKeyOk(v: string | null) {
  if (!v) return false;
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v));
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, "0")).join("") === SYNC_KEY_SHA256;
}
async function staff(code: unknown) {
  const c = String(code ?? "").replace(/\s+/g, "");
  if (!/^\d{4,10}$/.test(c)) { await sleep(500); return null; }
  const { data } = await sb.from("qa_staff_codes").select("staff_name, active, view").eq("code", c).maybeSingle();
  if (!data || !data.active) { await sleep(500); return null; }
  return { name: String(data.staff_name ?? ""), view: String(data.view ?? "office") };
}
// Same matching as the Owner Maintenance Done workflow: lower case, no "- PO", & = and, no leading "the", letters and digits only.
const norm = (s: unknown) => String(s ?? "").toLowerCase().replace(/\s+-\s+po$/i, "").replace(/@.*$/, "").replace(/&/g, "and").replace(/^the\s+/, "").replace(/[^a-z0-9]+/g, "");
async function ownerFor(property: string) {
  const k = norm(property);
  if (!k) return null;
  const { data } = await sb.from("qa_owner_contacts").select("*").eq("property_key", k).maybeSingle();
  if (data) return data;
  const { data: all } = await sb.from("qa_owner_contacts").select("*");
  return (all ?? []).find((o: any) => o.property_key.length >= 4 && (k.startsWith(o.property_key) || o.property_key.startsWith(k))) ?? null;
}

// Angus's Help Scout saved reply (Maintenance inbox, saved reply 3983438), word for word, with the blanks filled in.
const TEMPLATES: Record<string, { label: string; build: (v: { first: string; issue: string }) => string }> = {
  optout: {
    label: "Owner opted out of PHH maintenance",
    build: (v) => `Dear ${v.first},\n\nThe following maintenance has been reported for your property. We appreciate you rectifying the issues as soon as possible.\n\n"Maintenance - ${v.issue}"\n\nPlease note that as you have opted out of PHH maintenance we are unable to assist with rectification of the issues.\nA comprehensive list of tradespersons can be found on the PHH Owner Intranet at www.phhowner.com.au\n\nKind regards,`,
  },
  // Angus's second saved reply (maintenance outside what PHH looks after). Wording to be checked against his Help Scout copy.
  owner: {
    label: "Owner to arrange (outside PHH maintenance)",
    build: (v) => `Dear ${v.first},\n\nThe following maintenance has been reported for your property. It is outside what PHH maintenance looks after, so we are letting you know so you can arrange it.\n\n"Maintenance - ${v.issue}"\n\nA comprehensive list of tradespersons can be found on the PHH Owner Intranet at www.phhowner.com.au\n\nKind regards,`,
  },
  own: { label: "Write your own email", build: (v) => `Dear ${v.first},\n\n\n\nKind regards,` },
};

async function gasRound() {
  const { data } = await sb.from("qa_app_config").select("value").eq("key", "gas_round").maybeSingle();
  const v: any = data?.value ?? {};
  const interval = Math.min(60, Math.max(7, Number(v.intervalDays) || 14));
  const last = /^\d{4}-\d{2}-\d{2}$/.test(String(v.lastDone ?? "")) ? String(v.lastDone) : null;
  let nextDue: string | null = null;
  if (last) { const d = new Date(last + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + interval); nextDue = d.toISOString().slice(0, 10); }
  const today = sydDate(0);
  return { intervalDays: interval, lastDone: last, lastBy: v.lastBy ?? null, note: v.note ?? null, nextDue, due: !last || (nextDue !== null && nextDue <= today), today };
}

Deno.serve(async (req) => {
  const o = req.headers.get("origin") ?? "";
  const cors = { "access-control-allow-origin": ORIGINS.includes(o) ? o : ORIGINS[0], "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "content-type", "vary": "origin" };
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, "content-type": "application/json", "cache-control": "no-store" } });
  const fail = (m: string, status = 400) => json({ error: m }, status);
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") return fail("Use POST.", 405);
  const route = new URL(req.url).pathname.split("/").pop();
  let body: any = {};
  try { body = await req.json(); } catch { body = {}; }

  // ---------- n8n routes ----------
  if (route === "owner-sync" || route === "gas-due" || route === "gas-ps-pending" || route === "gas-ps-done") {
    if (!(await syncKeyOk(req.headers.get("x-sync-key")))) return fail("Forbidden.", 403);
    if (route === "owner-sync") {
      const okEmail = (e: string) => /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(e) && !/@professionalholidayhomes\.com\.au$/i.test(e);
      const rows = new Map<string, any>();
      for (const r of (Array.isArray(body.rows) ? body.rows : []).slice(0, 1000)) {
        const name = String(r?.name ?? "").trim(); const k = norm(name);
        if (!k || rows.has(k)) continue;
        const email = String(r?.email ?? "").trim();
        const parsed = parseOptOut(r?.optOut);
        rows.set(k, { property_key: k, property_name: name.slice(0, 200), owner_first: String(r?.first ?? "").trim().slice(0, 80) || null,
          owner_name: String(r?.owner ?? "").trim().slice(0, 200) || null, email: okEmail(email) ? email.slice(0, 200) : null,
          maint_opt_out: parsed.maint_opt_out, maint_opt_out_raw: parsed.maint_opt_out_raw, maint_opt_out_note: parsed.maint_opt_out_note,
          synced_at: new Date().toISOString() });
      }
      if (!rows.size) return fail("No rows.");
      const list = [...rows.values()];
      for (let i = 0; i < list.length; i += 200) {
        const chunk = list.slice(i, i + 200);
        let { error } = await sb.from("qa_owner_contacts").upsert(chunk, { onConflict: "property_key" });
        // Until the raw/note columns exist, still save the safer boolean so annotated Yes cells are not stored as NULL.
        if (error && /maint_opt_out_raw|maint_opt_out_note/i.test(error.message)) {
          const slim = chunk.map(({ maint_opt_out_raw: _r, maint_opt_out_note: _n, ...rest }) => rest);
          ({ error } = await sb.from("qa_owner_contacts").upsert(slim, { onConflict: "property_key" }));
        }
        if (error) return fail("Could not save: " + error.message, 500);
      }
      return json({ ok: true, saved: list.length, withEmail: list.filter((r) => r.email).length, optedOut: list.filter((r) => r.maint_opt_out).length });
    }
    if (route === "gas-due") {
      const g = await gasRound();
      return json({ ok: true, ...g, text: g.lastDone ? `House gas round is due (last done ${g.lastDone}, every ${g.intervalDays} days).` : "House gas round: no round recorded yet in Clean Check." });
    }
    if (route === "gas-ps-pending") {
      const days = Math.min(7, Math.max(1, Number(body.days) || 2));
      const { data, error } = await sb.from("qa_submissions").select("id, res, cleaner_name, submitted_at, extra, gas_done_at")
        .gte("submitted_at", new Date(Date.now() - days * 86400000).toISOString()).not("extra", "is", null).is("gas_ps_at", null)
        .not("res", "like", "TEST-%").order("submitted_at", { ascending: true }).limit(50);
      if (error) return fail("db", 500);
      const seen = new Set<string>();
      const list = (data ?? []).filter((r: any) => Array.isArray(r.extra?.gas) && r.extra.gas.includes("bbq"))
        .filter((r: any) => { const k = r.res + "|" + r.submitted_at; if (seen.has(k)) return false; seen.add(k); return true; });
      const resList = [...new Set(list.map((r: any) => String(r.res)))];
      const { data: cls } = resList.length ? await sb.from("qa_cleans").select("res, property_name, clean_date").in("res", resList) : { data: [] as any[] };
      const cl = new Map((cls ?? []).map((c: any) => [String(c.res), c]));
      return json({ ok: true, rows: list.map((r: any) => ({ id: r.id, res: String(r.res), property: cl.get(String(r.res))?.property_name ?? "", cleanDate: cl.get(String(r.res))?.clean_date ?? null,
        housekeeper: r.cleaner_name ?? "", at: r.submitted_at, alsoHouse: r.extra.gas.includes("house"), note: String(r.extra.note ?? "").slice(0, 300), doneAt: r.gas_done_at })) });
    }
    if (route === "gas-ps-done") {
      if (!/^[0-9a-f-]{36}$/i.test(String(body.id ?? ""))) return fail("id is required.");
      const { data: one } = await sb.from("qa_submissions").select("res, submitted_at").eq("id", body.id).maybeSingle();
      if (!one) return fail("Not found.", 404);
      const { error } = await sb.from("qa_submissions").update({ gas_ps_run: body.run ? String(body.run).slice(0, 60) : null, gas_ps_note: String(body.note ?? "").slice(0, 300) || null, gas_ps_at: new Date().toISOString() })
        .eq("res", one.res).eq("submitted_at", one.submitted_at);
      if (error) return fail("Could not save.", 500);
      return json({ ok: true });
    }
  }

  // ---------- staff routes ----------
  const who = await staff(body.code);
  if (!who) return fail("That code is not right.", 403);

  if (route === "owner-props") {
    const { data } = await sb.from("qa_owner_contacts").select("property_key, maint_opt_out, email");
    const props: Record<string, any> = {};
    for (const r of data ?? []) props[r.property_key] = { optOut: r.maint_opt_out === true, hasEmail: !!r.email };
    return json({ ok: true, props });
  }
  if (route === "owner-draft") {
    const property = String(body.property ?? "").trim().slice(0, 200);
    if (!property) return fail("Pick a property.");
    const t = TEMPLATES[String(body.template ?? "optout")] ? String(body.template ?? "optout") : (String(body.template) === "blank" ? "own" : "optout");
    const ow: any = await ownerFor(property);
    const first = String(ow?.owner_first ?? "").trim() || "Owner";
    const issue = String(body.issue ?? "").replace(/\s+/g, " ").trim().slice(0, 1000) || "...";
    const job = /^\d{1,9}$/.test(String(body.job ?? "")) ? String(body.job) : "";
    return json({ ok: true, found: !!ow, to: ow?.email ?? "", first, optOut: ow?.maint_opt_out === true, template: t, templates: Object.entries(TEMPLATES).map(([id, x]) => ({ id, label: x.label })),
      subject: t === "own" ? property : `${property} - Maintenance${job ? " #" + job : ""}`, body: TEMPLATES[t].build({ first, issue }) });
  }
  if (route === "owner-list") {
    const { data } = await sb.from("qa_owner_contacts").select("property_name, owner_first, maint_opt_out, email").order("property_name");
    return json({ ok: true, rows: (data ?? []).map((r: any) => ({ name: r.property_name, first: r.owner_first ?? "", optOut: r.maint_opt_out === true, hasEmail: !!r.email })) });
  }
  if (route === "owner-send") {
    const to = String(body.to ?? "").trim().toLowerCase();
    if (!/^[^\s@,;]+@[^\s@,;]+\.[a-z]{2,}$/.test(to)) return fail("Check the email address.");
    const subject = String(body.subject ?? "").trim().slice(0, 200), text = String(body.body ?? "").trim().slice(0, 20000);
    if (!subject) return fail("Add a subject."); if (text.length < 10) return fail("Write the email first.");
    let r: any = null;
    try {
      const res = await fetch(SEND_HOOK, { method: "POST", headers: { "content-type": "application/json", "x-sync-key": SYNC_KEY }, body: JSON.stringify({ to, subject, body: text, first: String(body.first ?? "") }) });
      r = await res.json().catch(() => null);
    } catch (_e) { r = null; }
    const ok = !!(r && r.ok);
    const key = body.key && /^[0-9a-f-]{36}:\d{1,2}$/.test(String(body.key)) ? String(body.key) : null;
    const masked = to.replace(/^(.)[^@]*(@.*)$/, "$1***$2");
    await sb.from("qa_maint_comm").insert({ issue_key: key, property_name: String(body.property ?? "").slice(0, 200), template: String(body.template ?? "").slice(0, 40), subject, by_name: who.name, sent: ok, hs_id: ok ? String(r.id ?? "") : null, to_masked: masked });
    if (!ok) return fail("The email did not go. Try again, or copy it into Help Scout." + (r && r.error ? " (" + String(r.error).slice(0, 120) + ")" : ""), 502);
    return json({ ok: true, id: r.id ?? null });
  }
  if (route === "comm-log") {
    const key = body.key && /^[0-9a-f-]{36}:\d{1,2}$/.test(String(body.key)) ? String(body.key) : null;
    const { error } = await sb.from("qa_maint_comm").insert({ issue_key: key, property_name: String(body.property ?? "").slice(0, 200), template: String(body.template ?? "").slice(0, 40), subject: String(body.subject ?? "").slice(0, 300), by_name: who.name, sent: false });
    if (error) return fail("Could not save.", 500);
    return json({ ok: true });
  }
  if (route === "comm-list") {
    const days = Math.min(180, Math.max(1, Number(body.days) || 60));
    const { data } = await sb.from("qa_maint_comm").select("issue_key, property_name, template, subject, by_name, at, sent, hs_id, to_masked").gte("at", new Date(Date.now() - days * 86400000).toISOString()).order("at", { ascending: false }).limit(500);
    return json({ ok: true, rows: data ?? [] });
  }
  if (route === "gas-round") return json({ ok: true, ...(await gasRound()) });
  if (route === "gas-round-done") {
    const doneOn = /^\d{4}-\d{2}-\d{2}$/.test(String(body.doneOn ?? "")) ? String(body.doneOn) : sydDate(0);
    if (doneOn > sydDate(0) || doneOn < sydDate(-30)) return fail("Pick a date in the last 30 days.");
    const cur = await gasRound();
    const value = { intervalDays: cur.intervalDays, lastDone: doneOn, lastBy: who.name, note: String(body.note ?? "").slice(0, 300) || null };
    const { error } = await sb.from("qa_app_config").upsert({ key: "gas_round", value, note: "House gas bottle round (Angus, every 14 days)", updated_by: who.name, updated_at: new Date().toISOString() }, { onConflict: "key" });
    if (error) return fail("Could not save.", 500);
    return json({ ok: true, ...(await gasRound()) });
  }
  return fail("Not found.", 404);
});
