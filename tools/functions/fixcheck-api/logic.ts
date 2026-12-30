// FixCheck pure logic: opt-out routing, trade guess, tradie match, due windows (Australia/Sydney),
// broadcast copy (no access codes), and first-to-accept claims. No network, no sends.

export const TZ = "Australia/Sydney";
export const TRADES = [
  "plumbing", "electrical", "handyman", "pool/spa", "pest", "gas", "roofing",
  "carpentry/building", "appliances", "locksmith", "glazing", "other",
] as const;
export type Trade = typeof TRADES[number];
export type DueMode = "urgent" | "occupied" | "vacant";
export type OptOutKind = "yes" | "no" | "conditional" | "unknown";
export type OptOutState = "opted_out" | "review" | "clear";

export type TradeException = {
  trade: Trade | "all";
  named?: string | null;
  ownerDoes?: boolean;
  note: string;
};

export type OptOutInput = {
  maint_opt_out?: boolean | null;
  maint_opt_out_raw?: string | null;
  maint_opt_out_note?: string | null;
  maint_opt_out_alt?: string | null;
  email?: string | null;
  tab_a?: string | null; // Property Database, column AA. Source of truth.
  tab_b?: string | null; // Property Database (Hub STAGING). Secondary.
  main_tab?: string | null;
  hub_tab?: string | null;
};

export type StayRow = {
  property_id?: string | null;
  arrival_at?: string | null;
  departure_date?: string | null;
  kind?: string | null;
};

export type CleanRow = {
  property_id?: string | null;
  property_name?: string | null;
  departure_date?: string | null;
  clean_date?: string | null;
  back_to_back?: boolean | null;
  next_arrival_at?: string | null;
  address?: string | null;
};

export type Contractor = {
  id: string;
  name: string;
  email?: string | null;
  trades: string[];
  areas: string[];
  exclude_areas: string[];
  active?: boolean;
  strike_count?: number;
};

export type DueWindow = {
  mode: DueMode;
  start: string;
  end: string;
  label: string;
  occupied: boolean;
  checkoutDate: string | null;
};

const TRADE_WORDS: Record<Trade, string[]> = {
  plumbing: ["plumb", "leak", "tap", "toilet", "drain", "hot water", "pipe", "shower", "cistern", "blocked"],
  electrical: ["electric", "power", "light", "globe", "switch", "powerpoint", "rcd", "smoke alarm", "fuse"],
  handyman: ["handyman", "door handle", "curtain", "shelf", "picture", "hook", "loose"],
  "pool/spa": ["pool", "spa", "chlorin", "filter pump"],
  pest: ["pest", "mice", "mouse", "rat", "cockroach", "ant", "spider", "termite", "wasp"],
  gas: ["gas", "bottle", "bbq gas", "pilot"],
  roofing: ["roof", "gutter", "skylight", "flashing"],
  "carpentry/building": ["carpent", "deck", "fence", "stair", "door frame", "window frame", "timber"],
  appliances: ["oven", "dishwasher", "washing machine", "dryer", "fridge", "microwave", "appliance", "air con", "aircon", "split system"],
  locksmith: ["lock", "key", "deadlock", "locksmith"],
  glazing: ["glass", "glaz", "window pane", "shower screen"],
  other: [],
};

export function sydYmd(ms: number): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date(ms));
}

export function sydHm(ms: number): { h: number; m: number } {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(ms)).split(":");
  return { h: Number(p[0]), m: Number(p[1]) };
}

export function addDaysYmd(ymd: string, n: number): string {
  const x = new Date(ymd + "T12:00:00Z");
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
}

// Convert a Sydney wall time to UTC ISO. Works across AEDT/AEST.
export function sydneyWallToIso(ymd: string, hour: number, minute: number): string {
  const want = `${ymd}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00`;
  let utc = Date.parse(want + "Z");
  for (let i = 0; i < 4; i++) {
    const gotYmd = sydYmd(utc);
    const hm = sydHm(utc);
    const got = `${gotYmd}T${String(hm.h).padStart(2, "0")}:${String(hm.m).padStart(2, "0")}:00`;
    const delta = Date.parse(want + "Z") - Date.parse(got + "Z");
    if (delta === 0) break;
    utc += delta;
  }
  return new Date(utc).toISOString();
}

export function parseOptOut(raw: unknown): { bool: boolean | null; raw: string | null; note: string | null } {
  const c = classifyOptOut(raw);
  return { bool: c.kind === "yes" || (c.kind === "conditional" && c.bool === true) ? true : c.kind === "no" ? false : c.bool, raw: c.raw, note: c.note };
}

function tradeFromText(text: string): Trade | null {
  const t = text.toLowerCase();
  for (const trade of TRADES) {
    if (trade === "other") continue;
    if (TRADE_WORDS[trade].some((w) => t.includes(w)) || t.includes(trade)) return trade;
  }
  if (/\belectric/i.test(text)) return "electrical";
  return null;
}

export function tradeExceptions(note: string | null | undefined): TradeException[] {
  const text = String(note ?? "").replace(/\s+/g, " ").trim();
  if (!text) return [];
  const trade = tradeFromText(text) ?? "all";
  const named = /(?:call|use|ask)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)+?)(?=\s+for\b|\s+about\b|[.,]|$)/.exec(text)?.[1]
    ?? /(?:call|use|ask)\s+([A-Za-z]+(?:\s+[A-Za-z]+)?)(?=\s+for\b|\s+about\b|[.,]|$)/i.exec(text)?.[1]
    ?? null;
  const ownerDoes = /\b(owner|he|she|they)\b.{0,40}\b(will do|does|is an? (electrician|plumber|tradie))/i.test(text)
    || /\bowner is an?\b/i.test(text);
  return [{ trade, named: named ? named.trim() : null, ownerDoes, note: text.slice(0, 500) }];
}

export function classifyOptOut(raw: unknown): {
  kind: OptOutKind;
  bool: boolean | null;
  raw: string | null;
  note: string | null;
  exceptions: TradeException[];
} {
  const text = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (!text) return { kind: "unknown", bool: null, raw: null, note: null, exceptions: [] };
  const lower = text.toLowerCase();
  const stored = text.slice(0, 500);
  if (["yes", "y", "true", "opted out", "opt out"].includes(lower)) {
    return { kind: "yes", bool: true, raw: stored, note: null, exceptions: [] };
  }
  if (["no", "n", "false"].includes(lower)) {
    return { kind: "no", bool: false, raw: stored, note: null, exceptions: [] };
  }
  if (/^yes\b/i.test(text)) {
    const note = text.replace(/^yes\b[\s:\-–—,.;]*/i, "").trim() || null;
    return { kind: note ? "conditional" : "yes", bool: true, raw: stored, note, exceptions: tradeExceptions(note) };
  }
  if (/^no\b/i.test(text)) {
    const note = text.replace(/^no\b[\s:\-–—,.;]*/i, "").trim() || null;
    return { kind: note ? "conditional" : "no", bool: false, raw: stored, note, exceptions: tradeExceptions(note) };
  }
  return { kind: "conditional", bool: null, raw: stored, note: stored, exceptions: tradeExceptions(stored) };
}

function sameOptOutCell(a: unknown, b: unknown): boolean {
  return String(a ?? "").replace(/\s+/g, " ").trim().toLowerCase() === String(b ?? "").replace(/\s+/g, " ").trim().toLowerCase();
}

// FIRST check on every new job. Conditional and unknown go to Needs review.
// Clear Yes is opted out, but the owner email is not queued until staff confirm it.
export function routeOptOut(input: OptOutInput | null | undefined, jobTrade?: string | null): {
  kind: OptOutKind;
  state: OptOutState;
  reason: string | null;
  raw: string | null;
  note: string | null;
  exceptions: TradeException[];
  email: string | null;
  emailNeedsConfirm: boolean;
  conflict: boolean;
  mainValue: string | null;
  hubValue: string | null;
} {
  if (!input) {
    return { kind: "unknown", state: "review", reason: "No owner opt-out record for this property.", raw: null, note: null, exceptions: [], email: null, emailNeedsConfirm: false, conflict: false, mainValue: null, hubValue: null };
  }
  const mainTab = input.main_tab ?? input.tab_a ?? input.maint_opt_out_raw ?? null;
  const hubTab = input.hub_tab ?? input.tab_b ?? input.maint_opt_out_alt ?? null;
  const conflict = !!(mainTab && hubTab && !sameOptOutCell(mainTab, hubTab));
  const conflictNote = conflict
    ? " Tabs disagree. Property Database: \"" + String(mainTab).slice(0, 80) + "\". Hub STAGING: \"" + String(hubTab).slice(0, 80) + "\". Routing uses Property Database."
    : "";
  const tabA = mainTab;
  const raw = tabA ?? (input.maint_opt_out === true ? "Yes" : input.maint_opt_out === false ? "No" : null);
  const classified = classifyOptOut(raw ?? input.maint_opt_out_note ?? "");
  if (!raw && (input.maint_opt_out === null || input.maint_opt_out === undefined) && !input.maint_opt_out_note) {
    return { kind: "unknown", state: "review", reason: "Owner Maintenance Opt Out is blank." + conflictNote, raw: null, note: hubTab, exceptions: [], email: input.email ?? null, emailNeedsConfirm: false, conflict, mainValue: mainTab, hubValue: hubTab };
  }
  if (input.maint_opt_out_note && classified.kind === "yes") {
    classified.kind = "conditional";
    classified.note = String(input.maint_opt_out_note);
    classified.exceptions = tradeExceptions(classified.note);
  }
  const email = input.email ?? null;
  if (classified.kind === "yes") {
    return { kind: "yes", state: "opted_out", reason: "Owner opted out of PHH maintenance. Confirm the owner email before anything is queued." + conflictNote, raw: classified.raw, note: hubTab, exceptions: [], email, emailNeedsConfirm: true, conflict, mainValue: classified.raw, hubValue: hubTab };
  }
  if (classified.kind === "no") {
    return { kind: "no", state: "clear", reason: conflict ? conflictNote.trim() : null, raw: classified.raw, note: hubTab, exceptions: [], email, emailNeedsConfirm: false, conflict, mainValue: classified.raw, hubValue: hubTab };
  }
  if (classified.kind === "conditional") {
    const hit = classified.exceptions.find((e) => e.trade === "all" || e.trade === jobTrade);
    const extra = hit ? (hit.ownerDoes ? " Owner may do this trade." : "") + (hit.named ? " Named tradie: " + hit.named + "." : "") : "";
    return { kind: "conditional", state: "review", reason: "Owner opt-out is conditional: " + (classified.note || classified.raw) + extra + conflictNote, raw: classified.raw, note: classified.note, exceptions: classified.exceptions, email, emailNeedsConfirm: false, conflict, mainValue: classified.raw, hubValue: hubTab };
  }
  return { kind: "unknown", state: "review", reason: "Owner Maintenance Opt Out is unknown" + (classified.raw ? ": " + classified.raw : ".") + conflictNote, raw: classified.raw, note: classified.note, exceptions: classified.exceptions, email, emailNeedsConfirm: false, conflict, mainValue: classified.raw, hubValue: hubTab };
}

export function ownerEmailForQueue(opts: { confirmed?: boolean; email?: string | null }): { ok: boolean; error?: string } {
  if (!opts.confirmed) return { ok: false, error: "Confirm the owner email before anything is queued." };
  const email = String(opts.email ?? "").trim();
  if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(email)) return { ok: false, error: "Add a valid owner email before queueing." };
  return { ok: true };
}

const TRADE_ALIASES: Record<string, Trade> = {
  plumb: "plumbing", plumber: "plumbing", plumbing: "plumbing", plumming: "plumbing",
  elec: "electrical", electical: "electrical", electrical: "electrical", electrician: "electrical", electrican: "electrical",
  handy: "handyman", handyman: "handyman", "handy man": "handyman", maintenance: "handyman",
  pool: "pool/spa", spa: "pool/spa", "pool spa": "pool/spa", "pool/spa": "pool/spa",
  pest: "pest", "pest control": "pest",
  gas: "gas", gasfitter: "gas", "gas fitter": "gas",
  roof: "roofing", roofing: "roofing", roofer: "roofing",
  carpent: "carpentry/building", carpenter: "carpentry/building", carpentry: "carpentry/building", builder: "carpentry/building", building: "carpentry/building", "carpentry/building": "carpentry/building",
  appliance: "appliances", appliances: "appliances",
  lock: "locksmith", locksmith: "locksmith", lockie: "locksmith",
  glaz: "glazing", glazing: "glazing", glass: "glazing", glazier: "glazing",
};

export function normaliseTrade(raw: unknown): Trade {
  const t = String(raw ?? "").toLowerCase().replace(/[^a-z/ ]+/g, " ").replace(/\s+/g, " ").trim();
  if (!t) return "other";
  if ((TRADES as readonly string[]).includes(t)) return t as Trade;
  if (TRADE_ALIASES[t]) return TRADE_ALIASES[t];
  for (const [alias, trade] of Object.entries(TRADE_ALIASES)) {
    if (t.includes(alias)) return trade;
  }
  return "other";
}

export function normaliseTrades(list: unknown): Trade[] {
  const raw = Array.isArray(list) ? list : String(list ?? "").split(/[,;/|]+/);
  const out: Trade[] = [];
  for (const item of raw) {
    const t = normaliseTrade(item);
    if (t !== "other" && !out.includes(t)) out.push(t);
  }
  return out;
}

export function categoriseTrade(text: string): { trade: Trade; confidence: number } {
  const t = String(text ?? "").toLowerCase();
  let best: Trade = "other";
  let hits = 0;
  for (const trade of TRADES) {
    if (trade === "other") continue;
    const n = TRADE_WORDS[trade].filter((w) => t.includes(w)).length;
    if (n > hits) { hits = n; best = trade; }
  }
  if (!hits) return { trade: "other", confidence: 0.2 };
  const confidence = hits >= 2 ? 0.9 : 0.7;
  return { trade: best, confidence };
}

export function suburbOf(address: unknown): string {
  const p = String(address ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (p.length < 2) return "";
  return p[p.length - 1].replace(/\s+(NSW|ACT|VIC|QLD)\b.*$/i, "").replace(/\s+\d{4}$/, "").trim();
}

export function locationConfidence(suburb: string, propertyName: string): number {
  if (suburb && propertyName) return 0.9;
  if (suburb || propertyName) return 0.55;
  return 0.2;
}

function areaKey(s: string): string {
  return String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function contractorTrades(c: Contractor): Trade[] {
  return normaliseTrades(c.trades);
}

function areaHit(wantArea: string, areas: string[]): boolean {
  return areas.some((a) => {
    const k = areaKey(a);
    return k && (k === wantArea || wantArea.includes(k) || k.includes(wantArea));
  });
}

export function matchContractors(trade: string, suburb: string, contractors: Contractor[]): Contractor[] {
  return matchPlan(trade, suburb, contractors).matches;
}

// Auto-match needs a normalised trade AND a listed service area.
// Most contractors have no areas today, so staff pick manually when matches is empty.
export function matchPlan(trade: string, suburb: string, contractors: Contractor[]): {
  matches: Contractor[];
  tradeMatches: Contractor[];
  needsManualPick: boolean;
} {
  const wantTrade = normaliseTrade(trade);
  const wantArea = areaKey(suburb);
  const tradeMatches = contractors.filter((c) => {
    if (c.active === false) return false;
    if (wantTrade === "other") return true;
    return contractorTrades(c).includes(wantTrade);
  });
  const matches = tradeMatches.filter((c) => {
    const excluded = (c.exclude_areas ?? []).some((a) => areaKey(a) && wantArea && (areaKey(a) === wantArea || wantArea.includes(areaKey(a)) || areaKey(a).includes(wantArea)));
    if (excluded) return false;
    if (!wantArea) return false;
    if (!(c.areas ?? []).length) return false;
    return areaHit(wantArea, c.areas ?? []);
  });
  return { matches, tradeMatches, needsManualPick: matches.length === 0 };
}

function parseStayMs(arrival: string | null | undefined): number | null {
  if (!arrival) return null;
  const s = String(arrival).trim();
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(s) && !/[zZ]|[+-]\d{2}:?\d{2}$/.test(s)) {
    const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2})/.exec(s)!;
    return Date.parse(sydneyWallToIso(m[1], Number(m[2]), Number(m[3])));
  }
  const n = Date.parse(s);
  return isNaN(n) ? null : n;
}

export function occupancyAt(nowMs: number, propertyId: string, stays: StayRow[], cleans: CleanRow[]): {
  occupied: boolean;
  checkoutDate: string | null;
  changeover: boolean;
} {
  const today = sydYmd(nowMs);
  const pid = String(propertyId ?? "");
  const stay = stays.find((s) => {
    if (pid && String(s.property_id ?? "") !== pid) return false;
    const arr = parseStayMs(s.arrival_at ?? null);
    const dep = String(s.departure_date ?? "");
    if (!arr || !/^\d{4}-\d{2}-\d{2}$/.test(dep)) return false;
    const depEnd = Date.parse(sydneyWallToIso(dep, 10, 0));
    return arr <= nowMs && nowMs < depEnd;
  });
  const clean = cleans.find((c) => {
    if (pid && String(c.property_id ?? "") !== pid) return false;
    return String(c.departure_date ?? c.clean_date ?? "") === today || String(c.clean_date ?? "") === today;
  });
  if (stay) {
    return { occupied: true, checkoutDate: String(stay.departure_date), changeover: !!(clean && clean.back_to_back) };
  }
  if (clean && (clean.back_to_back || clean.next_arrival_at)) {
    return { occupied: false, checkoutDate: String(clean.departure_date ?? clean.clean_date ?? today), changeover: true };
  }
  return { occupied: false, checkoutDate: null, changeover: false };
}

export function dueWindow(opts: {
  mode: DueMode;
  nowMs: number;
  propertyId: string;
  stays: StayRow[];
  cleans: CleanRow[];
}): DueWindow {
  const { mode, nowMs, propertyId, stays, cleans } = opts;
  if (mode === "urgent") {
    const iso = new Date(nowMs).toISOString();
    return { mode, start: iso, end: iso, label: "Urgent: attend now, guest approval required", occupied: occupancyAt(nowMs, propertyId, stays, cleans).occupied, checkoutDate: null };
  }
  if (mode === "vacant") {
    const end = new Date(nowMs + 48 * 3600000).toISOString();
    return { mode, start: new Date(nowMs).toISOString(), end, label: "Vacant: within 48 hours", occupied: false, checkoutDate: null };
  }
  const occ = occupancyAt(nowMs, propertyId, stays, cleans);
  let day = occ.checkoutDate;
  if (!day) {
    const upcoming = stays
      .filter((s) => String(s.property_id ?? "") === String(propertyId) && String(s.departure_date ?? "") >= sydYmd(nowMs))
      .sort((a, b) => String(a.departure_date).localeCompare(String(b.departure_date)))[0];
    day = upcoming?.departure_date ?? addDaysYmd(sydYmd(nowMs), 1);
  }
  const start = sydneyWallToIso(day, 10, 0);
  const end = sydneyWallToIso(day, 15, 0);
  const kind = occ.changeover ? "changeover" : "checkout";
  return {
    mode: "occupied",
    start,
    end,
    label: `Occupied: next ${kind} ${day}, 10:00-15:00 Sydney`,
    occupied: occ.occupied,
    checkoutDate: day,
  };
}

export function inferDueMode(urgent: boolean, occupied: boolean): DueMode {
  if (urgent) return "urgent";
  if (occupied) return "occupied";
  return "vacant";
}

export function needsReview(opts: { tradeConfidence: number; locationConfidence: number; optOut: OptOutState; optOutKind?: OptOutKind }): string | null {
  if (opts.optOutKind === "conditional" || opts.optOutKind === "unknown" || opts.optOut === "review") return "opt-out";
  if (opts.tradeConfidence < 0.65) return "trade";
  if (opts.locationConfidence < 0.65) return "location";
  return null;
}

const CODEISH = /\b(lockbox|lock box|key safe|access code|door code|alarm code|wifi|wi-fi)\b[:\s-]*[A-Z0-9#*]{3,}/gi;

export function stripAccess(text: string): string {
  return String(text ?? "").replace(CODEISH, "[access details after accept]").replace(/\b\d{4,8}#?\b/g, (m, offset, src) => {
    const around = src.slice(Math.max(0, offset - 18), offset + m.length + 8).toLowerCase();
    return /lock|code|alarm|gate|door/.test(around) ? "[code]" : m;
  });
}

export function broadcastCopy(job: {
  trade?: string | null;
  issue_text: string;
  property_name: string;
  suburb?: string | null;
  due_label?: string | null;
  photos?: unknown[];
}): { subject: string; body: string } {
  const trade = job.trade || "trade";
  const suburb = job.suburb || "suburb TBC";
  const photos = Array.isArray(job.photos) ? job.photos.length : 0;
  const body = [
    `FixCheck job for ${job.property_name} (${suburb}).`,
    `Trade: ${trade}.`,
    `Due: ${job.due_label || "see portal"}.`,
    "",
    stripAccess(job.issue_text),
    photos ? `\nPhotos: ${photos} attached in the tradie portal.` : "",
    "",
    "First to accept in the FixCheck portal gets the job. Access details are sent only after you accept.",
  ].join("\n");
  return { subject: `FixCheck ${trade}: ${job.property_name}, ${suburb}`, body };
}

export type ClaimJob = { id: string; status: string; claimed_by: string | null };

export function tryClaim(job: ClaimJob, contractorId: string): { ok: true; job: ClaimJob } | { ok: false; error: string } {
  if (job.status !== "broadcast" || job.claimed_by) return { ok: false, error: "already_claimed" };
  return { ok: true, job: { ...job, status: "assigned", claimed_by: contractorId } };
}

export function firstClaimWins(job: ClaimJob, contractorIds: string[]): { winner: string | null; losers: string[] } {
  let current = { ...job };
  let winner: string | null = null;
  const losers: string[] = [];
  for (const id of contractorIds) {
    const r = tryClaim(current, id);
    if (r.ok) { current = r.job; winner = id; }
    else losers.push(id);
  }
  return { winner, losers };
}

export function isOverdue(nowMs: number, dueEnd: string | null | undefined, status: string): boolean {
  if (!dueEnd) return false;
  if (!["broadcast", "assigned", "awaiting_parts", "reopened"].includes(status)) return false;
  return Date.parse(dueEnd) < nowMs;
}

export function missKey(job: { due_end?: string | null; claimed_by?: string | null; claimed_at?: string | null }): string {
  return `${job.due_end || ""}|${job.claimed_by || ""}|${job.claimed_at || ""}`;
}

// Reopened jobs that nobody has claimed again must not be reopened or struck a second time.
export function shouldReopen(job: { status: string; claimed_by?: string | null; due_end?: string | null }, nowMs: number): boolean {
  if (job.status === "awaiting_parts") return false;
  if (job.status === "reopened" && !job.claimed_by) return false;
  if (!["broadcast", "assigned", "reopened"].includes(job.status)) return false;
  return isOverdue(nowMs, job.due_end, job.status === "reopened" ? "assigned" : job.status);
}

export function shouldStrike(job: { claimed_by?: string | null; miss_key?: string | null; due_end?: string | null; claimed_at?: string | null }): boolean {
  if (!job.claimed_by) return false;
  return job.miss_key !== missKey(job);
}

export function hhJobId(map: unknown, slot: number): number | null {
  if (!map || typeof map !== "object") return null;
  const rec = map as Record<string, unknown>;
  const v = rec[String(slot)] ?? rec[slot as unknown as string];
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function outboxDeliverable(row: { status?: string; test?: boolean; channel?: string }, opts: { deliveryEnabled: boolean; slackChannel: unknown }): boolean {
  if (!opts.deliveryEnabled) return false;
  if (row.test) return false;
  if (row.status !== "queued") return false;
  if (row.channel === "slack" && !String(opts.slackChannel ?? "").trim()) return false;
  return true;
}

export function pendingOutboxRows<T extends { status?: string; test?: boolean; channel?: string }>(
  rows: T[],
  opts: { slackChannel: unknown; limit?: number; offset?: number },
): T[] {
  const filtered = rows.filter((r) => {
    if (r.status && r.status !== "queued") return false;
    if (r.test) return false;
    if (r.channel === "slack" && !String(opts.slackChannel ?? "").trim()) return false;
    return true;
  });
  const offset = Math.max(0, Number(opts.offset) || 0);
  const limit = Math.min(100, Math.max(1, Number(opts.limit) || 100));
  return filtered.slice(offset, offset + limit);
}

export type OutboxClaimRow = { id: string; status: string; test?: boolean; channel?: string };

export function claimOutboxRows(rows: OutboxClaimRow[], opts: { deliveryEnabled: boolean; slackChannel: unknown; limit?: number }): { claimed: OutboxClaimRow[]; skipped: string[] } {
  const claimed: OutboxClaimRow[] = [];
  const skipped: string[] = [];
  const limit = Math.min(100, Math.max(1, Number(opts.limit) || 20));
  for (const row of rows) {
    if (claimed.length >= limit) break;
    if (!outboxDeliverable(row, opts)) { skipped.push(row.id); continue; }
    claimed.push({ ...row, status: "claimed" });
    row.status = "claimed";
  }
  return { claimed, skipped };
}

export function nextStrike(current: number): { strikes: number; warn: boolean } {
  const strikes = Math.max(0, Number(current) || 0) + 1;
  return { strikes, warn: strikes >= 3 };
}

export function reminderDue(acceptedAt: string, nowMs: number): boolean {
  return nowMs - Date.parse(acceptedAt) >= 24 * 3600000;
}

export function isTestName(s: unknown): boolean {
  return /^TEST-/i.test(String(s ?? "")) || /\bTEST\b/.test(String(s ?? ""));
}

export const OPEN_JOB_STATUSES = [
  "needs_review", "broadcast_pending", "broadcast", "assigned", "awaiting_parts", "overdue", "reopened",
] as const;

export function normaliseApprovers(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : [];
  const out: string[] = [];
  for (const item of list) {
    const name = String(item ?? "").trim().toLowerCase();
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}

export function isApprover(staffName: unknown, approvers: unknown): boolean {
  const name = String(staffName ?? "").trim().toLowerCase();
  if (!name) return false;
  return normaliseApprovers(approvers).includes(name);
}

// Real jobs fail closed when no approver is configured. TEST jobs stay exercisable by any staff code.
export function approvalGate(opts: {
  test?: boolean;
  staffName: string;
  approvers: unknown;
  action: "approve" | "manage" | "settings";
}): { ok: true } | { ok: false; error: string } {
  const approvers = normaliseApprovers(opts.approvers);
  if (opts.action === "settings") {
    if (!approvers.length) return { ok: false, error: "No broadcast approver is configured. Real-job approval stays on." };
    if (!isApprover(opts.staffName, approvers)) return { ok: false, error: "Only a configured broadcast approver can change this setting." };
    return { ok: true };
  }
  if (opts.test) return { ok: true };
  if (!approvers.length) return { ok: false, error: "No broadcast approver is configured. Real jobs stay held." };
  if (!isApprover(opts.staffName, approvers)) return { ok: false, error: "Only a configured broadcast approver can do this on a real job." };
  return { ok: true };
}

export function guestNoteOk(note: unknown): { ok: true; note: string } | { ok: false; error: string } {
  const text = String(note ?? "").replace(/[\u0000-\u001f]+/g, " ").trim();
  if (text.length < 8) return { ok: false, error: "Record who gave guest permission and how." };
  if (text.length > 300) return { ok: false, error: "Guest permission note is too long." };
  return { ok: true, note: text };
}

export function parseDeadline(raw: unknown): string | null {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  const wall = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2})/.exec(s);
  if (wall && !/[zZ]|[+-]\d{2}:?\d{2}$/.test(s)) return sydneyWallToIso(wall[1], Number(wall[2]), Number(wall[3]));
  const n = Date.parse(s);
  return isNaN(n) ? null : new Date(n).toISOString();
}

function issueTokens(text: string): string[] {
  return String(text ?? "").toLowerCase().replace(/[^a-z0-9\s]+/g, " ").split(/\s+/).filter((w) => w.length >= 4);
}

export function similarOpenJobs<T extends {
  id?: string;
  property_key?: string | null;
  property_name?: string | null;
  trade?: string | null;
  issue_text?: string | null;
  status?: string | null;
}>(job: {
  id?: string;
  property_key?: string | null;
  property_name?: string | null;
  trade?: string | null;
  issue_text?: string | null;
  status?: string | null;
}, others: T[]): T[] {
  const key = String(job.property_key ?? "").trim();
  const name = String(job.property_name ?? "").trim().toLowerCase();
  const tokens = new Set(issueTokens(String(job.issue_text ?? "")));
  return others.filter((other) => {
    if (job.id && other.id === job.id) return false;
    if (!OPEN_JOB_STATUSES.includes(String(other.status ?? "") as typeof OPEN_JOB_STATUSES[number])) return false;
    const sameProperty = (key && String(other.property_key ?? "") === key)
      || (!!name && String(other.property_name ?? "").trim().toLowerCase() === name);
    if (!sameProperty) return false;
    if (job.trade && other.trade && job.trade === other.trade) return true;
    const otherTokens = issueTokens(String(other.issue_text ?? ""));
    if (!tokens.size || !otherTokens.length) return false;
    const hit = otherTokens.filter((t) => tokens.has(t)).length;
    return hit >= 2 || hit / Math.max(tokens.size, otherTokens.length) >= 0.4;
  });
}

export function nextCheckinMs(nowMs: number, propertyId: string, stays: StayRow[], cleans: CleanRow[]): number | null {
  const pid = String(propertyId ?? "");
  let best: number | null = null;
  const consider = (ms: number | null) => {
    if (ms == null || ms <= nowMs) return;
    if (best == null || ms < best) best = ms;
  };
  for (const s of stays) {
    if (pid && String(s.property_id ?? "") !== pid) continue;
    consider(parseStayMs(s.arrival_at ?? null));
  }
  for (const c of cleans) {
    if (pid && String(c.property_id ?? "") !== pid) continue;
    consider(parseStayMs(c.next_arrival_at ?? null));
  }
  return best;
}

export function capAttendanceWindow(opts: {
  start: string;
  end: string;
  mode: DueMode;
  guestApproval: boolean;
  nextCheckinMs: number | null;
  nowMs: number;
  shortMinutes?: number;
}): { start: string; end: string; capped: boolean; windowShort: boolean; nextCheckinAt: string | null; labelSuffix: string } {
  const shortMs = Math.max(15, Number(opts.shortMinutes) || 60) * 60000;
  const nextIso = opts.nextCheckinMs != null ? new Date(opts.nextCheckinMs).toISOString() : null;
  let startMs = Date.parse(opts.start);
  let endMs = Date.parse(opts.end);
  let capped = false;
  const urgentException = opts.mode === "urgent" && opts.guestApproval;
  if (!urgentException && opts.nextCheckinMs != null && endMs > opts.nextCheckinMs) {
    endMs = opts.nextCheckinMs;
    capped = true;
    if (startMs >= endMs) startMs = Math.min(startMs, opts.nowMs);
  }
  const span = endMs - Math.max(opts.nowMs, startMs);
  const windowShort = opts.mode !== "urgent" && (endMs <= opts.nowMs || span < shortMs);
  return {
    start: new Date(startMs).toISOString(),
    end: new Date(endMs).toISOString(),
    capped,
    windowShort,
    nextCheckinAt: nextIso,
    labelSuffix: capped ? " Window ends before the next guest check-in." : (windowShort ? " Window is unworkably short." : ""),
  };
}

export function unclaimedWaitMinutes(dueMode: string | null | undefined, urgentMinutes: unknown, otherMinutes: unknown): number {
  const urgent = Math.max(1, Number(urgentMinutes) || 30);
  const other = Math.max(1, Number(otherMinutes) || 240);
  return dueMode === "urgent" ? urgent : other;
}

export function unclaimedPeriodKey(jobId: string, broadcastAt: string | null | undefined): string {
  return `unclaimed:${jobId}:${broadcastAt || "none"}`;
}

export function unclaimedAlertDue(job: {
  status?: string | null;
  claimed_by?: string | null;
  broadcast_at?: string | null;
  due_mode?: string | null;
}, nowMs: number, urgentMinutes: unknown, otherMinutes: unknown): boolean {
  if (job.status !== "broadcast" || job.claimed_by) return false;
  if (!job.broadcast_at) return false;
  const started = Date.parse(job.broadcast_at);
  if (isNaN(started)) return false;
  return nowMs - started >= unclaimedWaitMinutes(job.due_mode, urgentMinutes, otherMinutes) * 60000;
}

export function reopenOfferIds(matchIds: string[], missedBy: string | null | undefined): string[] {
  const skip = String(missedBy ?? "");
  return [...new Set(matchIds.filter((id) => id && id !== skip))];
}

export function reopenNextStatus(requiresApproval: boolean): "broadcast_pending" | "broadcast" {
  return requiresApproval ? "broadcast_pending" : "broadcast";
}

export function offerRoundKey(jobId: string, contractorId: string, reopenCount: number): string {
  return reopenCount > 0 ? `broadcast:${jobId}:${contractorId}:r${reopenCount}` : `broadcast:${jobId}:${contractorId}`;
}

export function buildKpis(jobs: Array<{
  status?: string | null;
  created_at?: string | null;
  completed_at?: string | null;
  due_end?: string | null;
  claimed_by?: string | null;
  test?: boolean;
}>, nowMs: number): {
  outstanding: number;
  outstandingAgeHours: { median: number | null; oldest: number | null };
  completed: number;
  completionHoursAvg: number | null;
  overdue: number;
  contractors: Array<{ id: string; open: number; completed: number; overdue: number }>;
} {
  const open = jobs.filter((j) => OPEN_JOB_STATUSES.includes(String(j.status ?? "") as typeof OPEN_JOB_STATUSES[number]));
  const ages = open.map((j) => (nowMs - Date.parse(String(j.created_at ?? ""))) / 3600000).filter((n) => Number.isFinite(n) && n >= 0).sort((a, b) => a - b);
  const done = jobs.filter((j) => j.status === "completed" && j.created_at && j.completed_at);
  const completion = done.map((j) => (Date.parse(String(j.completed_at)) - Date.parse(String(j.created_at))) / 3600000).filter((n) => Number.isFinite(n) && n >= 0);
  const overdue = jobs.filter((j) => isOverdue(nowMs, j.due_end, String(j.status ?? ""))).length;
  const by = new Map<string, { id: string; open: number; completed: number; overdue: number }>();
  for (const j of jobs) {
    const id = String(j.claimed_by ?? "");
    if (!id) continue;
    const row = by.get(id) ?? { id, open: 0, completed: 0, overdue: 0 };
    if (j.status === "completed") row.completed++;
    else if (OPEN_JOB_STATUSES.includes(String(j.status ?? "") as typeof OPEN_JOB_STATUSES[number])) row.open++;
    if (isOverdue(nowMs, j.due_end, String(j.status ?? ""))) row.overdue++;
    by.set(id, row);
  }
  const mid = ages.length ? ages[Math.floor((ages.length - 1) / 2)] : null;
  return {
    outstanding: open.length,
    outstandingAgeHours: { median: mid == null ? null : Math.round(mid * 10) / 10, oldest: ages.length ? Math.round(ages[ages.length - 1] * 10) / 10 : null },
    completed: done.length,
    completionHoursAvg: completion.length ? Math.round((completion.reduce((a, b) => a + b, 0) / completion.length) * 10) / 10 : null,
    overdue,
    contractors: [...by.values()],
  };
}
