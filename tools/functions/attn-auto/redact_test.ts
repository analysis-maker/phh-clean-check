import { redact, codesFrom } from "./redact.ts";
const eq = (a: string, b: string) => { if (a !== b) throw new Error(`\n got: ${a}\nwant: ${b}`); };
const codes = codesFrom({ lockbox: "C4821", door: "7395#" });
Deno.test("key codes from the clean are removed", () => eq(redact("Left keys in box C4821, door 7395# worked", { codes }), "Left keys in box [code], door [code] worked"));
Deno.test("code near a word", () => eq(redact("lockbox code is 5512 and gate 9087"), "lockbox code is [code] and gate [code]"));
Deno.test("code before a word", () => eq(redact("used 2468 for the gate"), "used [code] for the gate"));
Deno.test("phones", () => eq(redact("call 0412 345 678 or +61 2 4441 1234"), "call [phone] or [phone]"));
Deno.test("email", () => eq(redact("guest emailed a.b@x.com"), "guest emailed [email]"));
Deno.test("wifi", () => eq(redact("wifi password: Beach2024!"), "wifi password: [code]"));
Deno.test("guest name", () => eq(redact("Sarah Smithers left a charger", { names: ["Sarah Smithers"] }), "[guest] [guest] left a charger"));
Deno.test("no over-redaction", () => {
  const n = "2 towels missing, bed 3 not made, oven had a dirty tray, 4 guests stayed, cleaned at 10:30, $45 of supplies, 2026 calendar";
  eq(redact(n), n);
});
Deno.test("long numbers", () => eq(redact("ref 4412987 on the bill"), "ref [number] on the bill"));
