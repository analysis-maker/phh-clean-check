// Staging FixCheck pages must default to fixcheck-api-staging and ignore unknown ?api= values.
import { readFileSync } from "node:fs";
import vm from "node:vm";

const src = readFileSync(new URL("../staging/fixcheck-api.js", import.meta.url), "utf8");

function slugFor(search) {
  const window = {};
  const ctx = { window, location: { search }, URLSearchParams };
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  return window.PHH_FIXCHECK_SLUG;
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

assert(slugFor("") === "fixcheck-api-staging", "default slug");
assert(slugFor("?api=fixcheck-api") === "fixcheck-api", "live slug allowed");
assert(slugFor("?api=fixcheck-api-staging") === "fixcheck-api-staging", "staging slug allowed");
assert(slugFor("?api=maint-extras") === "fixcheck-api-staging", "unknown slug ignored");
assert(slugFor("?api=https://evil.example") === "fixcheck-api-staging", "url override ignored");

const staff = readFileSync(new URL("../staging/fixcheck.html", import.meta.url), "utf8");
const tradie = readFileSync(new URL("../staging/fixcheck-tradie.html", import.meta.url), "utf8");
assert(staff.includes('src="fixcheck-api.js"'), "staff page loads shared API helper");
assert(tradie.includes('src="fixcheck-api.js"'), "tradie page loads shared API helper");
assert(!staff.includes("/functions/v1/fixcheck-api\""), "staff page does not hardcode live slug");
assert(!tradie.includes("/functions/v1/fixcheck-api\""), "tradie page does not hardcode live slug");

console.log("fixcheck api slug tests passed");
