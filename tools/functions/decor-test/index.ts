// PHH Clean Check - decor-test (11 Dec 2026, Ian: "do it"; Tori: can the AI notice decor missing or broken?).
// TEST ONLY. Nothing here is shown to housekeepers, the office view or HomHero. Results go to qa_decor_test for Ian to review.
// For each clean check, pairs the decor photos (living, dining, kitchen benches, patio, bedrooms) with the same slot from the
// previous clean check at the same property, with signed photo links, for the n8n "Decor Check TEST" workflow to compare.
//   POST /pairs {days?=7, limit?=20} (rpc qa_decor_pairs, skips cleans already compared)  (header x-sync-key)  -> {pairs:[{sub, prev, property, ..., slots:[{slot,label,before,now}]}]}
//   POST /flagged {code: admin office code} -> flagged slots with BEFORE/NOW links (7 days), for reviewing the test
//   POST /save  {sub, prev, property, res, result?, error?, usage?, model?} (header x-sync-key) -> {ok}
import { createClient } from "jsr:@supabase/supabase-js@2";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const KEY_HASH = "a2579f8029fdd60249a3354216c54ad6d0659a57dc33222d9090227437b4428f";
const DECOR = /^ph_(living|dining|benches|patio|bedroom_\d+)$/;
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "content-type": "application/json" } });
async function sha(s: string) { const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)); return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join(""); }

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "Use POST." }, 405);
  const route = new URL(req.url).pathname.split("/").pop() ?? "";
  let body: any = {}; try { body = await req.json(); } catch { /* empty */ }
  // /flagged: admin office code (for reviewing the test), everything else: sync key.
  if (route === "flagged") {
    const { data: st } = await sb.from("qa_staff_codes").select("admin, active").eq("code", String(body.code ?? "")).maybeSingle();
    if (!st || !st.active || !st.admin) return json({ error: "Forbidden." }, 403);
  } else if (await sha(req.headers.get("x-sync-key") ?? "") !== KEY_HASH) return json({ error: "Forbidden." }, 403);
  try {
    if (route === "flagged") {
      const { data: rows } = await sb.from("qa_decor_test").select("sub_id, prev_sub_id, property, result").not("result", "is", null);
      const want: any[] = [];
      for (const r of rows ?? []) for (const sl of (r.result?.slots ?? [])) {
        const items = [...(sl.missing ?? []).map((x: any) => ({ ...x, kind: "missing" })), ...(sl.damaged ?? []).map((x: any) => ({ ...x, kind: "damaged" }))];
        if (items.length) want.push({ sub: r.sub_id, prev: r.prev_sub_id, property: r.property, slot: sl.slot, items });
      }
      const ids = [...new Set(want.flatMap((w) => [w.sub, w.prev]))];
      const { data: subs } = await sb.from("qa_submissions").select("id, res, cleaner_name, photos").in("id", ids.length ? ids : ["00000000-0000-0000-0000-000000000000"]);
      const sOf = new Map((subs ?? []).map((x: any) => [String(x.id), x]));
      const { data: cl } = await sb.from("qa_cleans").select("res, clean_date").in("res", (subs ?? []).map((x: any) => x.res));
      const dOf = new Map((cl ?? []).map((c: any) => [String(c.res), c.clean_date]));
      const pathOf = (id: string, slot: string) => ((sOf.get(id)?.photos ?? []) as any[]).find((x: any) => x?.id === slot)?.path ?? null;
      const out = [];
      for (const w of want) {
        const a = pathOf(w.prev, w.slot), b = pathOf(w.sub, w.slot); if (!a || !b) continue;
        const { data: su } = await sb.storage.from("clean-photos").createSignedUrls([a, b], 7 * 86400);
        const s: any = sOf.get(w.sub), p: any = sOf.get(w.prev);
        out.push({ ...w, cleaner: s?.cleaner_name, date: dOf.get(String(s?.res)), prevDate: dOf.get(String(p?.res)), before: su?.[0]?.signedUrl, now: su?.[1]?.signedUrl });
      }
      return json({ flagged: out });
    }
    if (route === "pairs") {
      const days = Math.min(30, Math.max(1, Number(body.days) || 7)), limit = Math.min(60, Math.max(1, Number(body.limit) || 20));
      const { data: pairs, error } = await sb.rpc("qa_decor_pairs", { p_days: days, p_limit: limit });
      if (error) return json({ error: error.message }, 500);
      const list = (Array.isArray(pairs) ? pairs : []).filter((p: any) => Array.isArray(p.slots) && p.slots.length);
      const paths = [...new Set(list.flatMap((p: any) => p.slots.flatMap((x: any) => [x.before, x.now])))];
      const signed = new Map<string, string>();
      for (let i = 0; i < paths.length; i += 200) {
        const { data: su } = await sb.storage.from("clean-photos").createSignedUrls(paths.slice(i, i + 200), 7200);
        for (const x of su ?? []) if (x.path && x.signedUrl) signed.set(x.path, x.signedUrl);
      }
      const out = list.map((p: any) => ({ ...p, slots: p.slots.filter((x: any) => signed.has(x.before) && signed.has(x.now))
        .map((x: any) => ({ slot: x.slot, label: x.label, before: signed.get(x.before), now: signed.get(x.now) })) })).filter((p: any) => p.slots.length);
      return json({ pairs: out });
    }
    if (route === "save") {
      if (!body.sub) return json({ error: "Bad request." }, 400);
      const row = { sub_id: body.sub, prev_sub_id: body.prev ?? null, res: body.res ?? null, property: body.property ?? null,
        result: body.result ?? null, error: body.error ? String(body.error).slice(0, 500) : null, usage: body.usage ?? null, model: body.model ?? null };
      const { error } = await sb.from("qa_decor_test").upsert(row, { onConflict: "sub_id" });
      return error ? json({ error: error.message }, 500) : json({ ok: true });
    }
    return json({ error: "Not found." }, 404);
  } catch (e) { console.error(e); return json({ error: String(e).slice(0, 200) }, 500); }
});
