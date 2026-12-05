// A6 redaction for attn-auto-staging (5 Dec 2026). Removes entry/lockbox/wifi codes, phone numbers, emails and guest names
// from housekeeper notes and AI flag text before the triage AI sees them. Keeps the words around them so the AI can still read the note.
// ---------- A6: redaction ----------
const CODE_WORDS = /(code|lock\s?box|key\s?safe|keysafe|key\s?box|pin|door|gate|combo|combination|alarm|padlock|access|wi-?fi|password|pw)/i;
export function redact(text: string, ctx: { names?: string[]; codes?: string[] } = {}) {
  let t = String(text ?? "");
  if (!t) return t;
  for (const c of (ctx.codes ?? []).filter((x) => x && x.length >= 3).sort((a, b) => b.length - a.length)) t = t.split(c).join("[code]");
  t = t.replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "[email]");
  t = t.replace(/(?:\+?61[\s-]?|\b0)[2-478](?:[\s-]?\d){8}\b/g, "[phone]");
  t = t.replace(/\b04\d{2}[\s-]?\d{3}[\s-]?\d{3}\b/g, "[phone]");
  // wifi / password value: the next token after the word
  t = t.replace(/\b(wi-?fi\s*(?:password|pw|pass)?|password|passcode|pw)\b(\s*(?:is|:|=|-)?\s*)(\S{3,})/gi, (_m, a, b) => a + b + "[code]");
  // digits (3-8) near a code word, either side, e.g. "lockbox 4821", "code is 12#34", "4821 on the gate"
  t = t.replace(new RegExp(CODE_WORDS.source + "([^.\\n]{0,24}?)(#?\\b[0-9][0-9#*\\s-]{1,10}[0-9#*]\\b#?)", "gi"), (_m, w, mid) => w + mid + "[code]");
  t = t.replace(new RegExp("(\\b[0-9][0-9#*-]{2,9}\\b)(\\s{0,3}(?:is|for|on|at|=)?\\s{0,3}(?:the\\s)?)" + CODE_WORDS.source, "gi"), (_m, _n, mid, w) => "[code]" + mid + w);
  // any other long digit run (5+) that is not a year, a date or money
  t = t.replace(/(?<![$\d.,/:])\b(?!(?:19|20)\d{2}\b)\d{5,}\b(?![.,/:]\d)/g, "[number]");
  for (const n of (ctx.names ?? [])) {
    for (const part of String(n).split(/[\s,&]+/).filter((p) => p.length >= 3 && !/^(the|and|mr|mrs|ms|dr|guest|family)$/i.test(p))) {
      t = t.replace(new RegExp("\\b" + part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\b", "gi"), "[guest]");
    }
  }
  return t;
}
export const KEYS_PHOTO = /\b(key|keys|lock\s?box|key\s?safe|keysafe|key\s?box|padlock)\b/i;
export function codesFrom(v: unknown): string[] {
  if (v === null || v === undefined) return [];
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return [...new Set((s.match(/[A-Za-z0-9#*]{3,12}/g) ?? []).filter((x) => /\d/.test(x)))];
}
