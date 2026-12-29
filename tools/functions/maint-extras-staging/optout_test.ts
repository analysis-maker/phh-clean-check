import { isConditionalOptOut, parseOptOut } from "./optout.ts";

function eq(a: unknown, b: unknown, msg: string) {
  const left = JSON.stringify(a), right = JSON.stringify(b);
  if (left !== right) throw new Error(`${msg}\n got: ${left}\nwant: ${right}`);
}

Deno.test("plain yes and no keep the old boolean mapping", () => {
  eq(parseOptOut("Yes").maint_opt_out, true, "Yes");
  eq(parseOptOut("YES").maint_opt_out, true, "YES");
  eq(parseOptOut("y").maint_opt_out, true, "y");
  eq(parseOptOut("opted out").maint_opt_out, true, "opted out");
  eq(parseOptOut("No").maint_opt_out, false, "No");
  eq(parseOptOut("n").maint_opt_out, false, "n");
  eq(parseOptOut("false").maint_opt_out, false, "false");
});

Deno.test("annotated Yes values are opted out and keep the note", () => {
  const a = parseOptOut("Yes - Call Wayne Parrot for electrical issues.");
  eq(a.maint_opt_out, true, "annotated Yes is opted out");
  eq(a.maint_opt_out_raw, "Yes - Call Wayne Parrot for electrical issues.", "raw kept");
  eq(a.maint_opt_out_note, "Call Wayne Parrot for electrical issues.", "condition note");
  eq(isConditionalOptOut(a), true, "annotated Yes is conditional");

  const b = parseOptOut("Yes - 06/10/2026");
  eq(b.maint_opt_out, true, "dated Yes is opted out");
  eq(b.maint_opt_out_note, "06/10/2026", "date note");
});

Deno.test("blank stays null and is not treated as opted in", () => {
  const a = parseOptOut("");
  eq(a.maint_opt_out, null, "blank boolean");
  eq(a.maint_opt_out_raw, null, "blank raw");
  const b = parseOptOut("   ");
  eq(b.maint_opt_out, null, "whitespace boolean");
});

Deno.test("annotated No keeps false and the leftover note", () => {
  const a = parseOptOut("No - except plumbing");
  eq(a.maint_opt_out, false, "annotated No stays not opted out");
  eq(a.maint_opt_out_note, "except plumbing", "No note");
  eq(isConditionalOptOut(a), true, "annotated No is conditional");
});

Deno.test("unknown wording stays null and keeps the raw text", () => {
  const a = parseOptOut("Call owner first");
  eq(a.maint_opt_out, null, "unknown boolean");
  eq(a.maint_opt_out_raw, "Call owner first", "unknown raw");
  eq(isConditionalOptOut(a), true, "unknown is review");
});

Deno.test("Yesterday is not treated as Yes", () => {
  eq(parseOptOut("Yesterday").maint_opt_out, null, "Yesterday is not Yes");
});
