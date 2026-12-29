// Owner Maintenance Opt Out parsing for maint-extras-staging /owner-sync.
// Sheet values are often annotated, e.g. "Yes - Call Wayne Parrot for electrical issues."
// or "Yes - 06/10/2026". Anything starting with Yes is opted out. Blank stays null
// (FixCheck treats blank as Needs review). The raw cell and any leftover note are kept.

export type OptOutParse = {
  maint_opt_out: boolean | null;
  maint_opt_out_raw: string | null;
  maint_opt_out_note: string | null;
};

const YES_EXACT = new Set(["yes", "y", "true", "opted out", "opt out"]);
const NO_EXACT = new Set(["no", "n", "false"]);

function noteAfter(raw: string, prefix: RegExp): string | null {
  const rest = raw.replace(prefix, "").replace(/^[\s:\-–—,.;]+/, "").trim();
  return rest ? rest.slice(0, 500) : null;
}

export function parseOptOut(raw: unknown): OptOutParse {
  const text = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (!text) return { maint_opt_out: null, maint_opt_out_raw: null, maint_opt_out_note: null };

  const lower = text.toLowerCase();
  const stored = text.slice(0, 500);

  // Safe boolean: anything starting with Yes is opted out, including annotated cells.
  if (/^yes\b/i.test(text) || YES_EXACT.has(lower)) {
    return {
      maint_opt_out: true,
      maint_opt_out_raw: stored,
      maint_opt_out_note: YES_EXACT.has(lower) ? null : noteAfter(text, /^yes\b/i),
    };
  }

  if (/^no\b/i.test(text) || NO_EXACT.has(lower)) {
    return {
      maint_opt_out: false,
      maint_opt_out_raw: stored,
      maint_opt_out_note: NO_EXACT.has(lower) ? null : noteAfter(text, /^no\b/i),
    };
  }

  // Unknown / conditional wording with no Yes/No prefix: leave the boolean null
  // so the dashboard does not treat it as "not opted out", and keep the raw text.
  return { maint_opt_out: null, maint_opt_out_raw: stored, maint_opt_out_note: stored };
}

export function isConditionalOptOut(parsed: OptOutParse): boolean {
  if (!parsed.maint_opt_out_raw) return false;
  if (parsed.maint_opt_out === null) return true;
  return !!parsed.maint_opt_out_note;
}
