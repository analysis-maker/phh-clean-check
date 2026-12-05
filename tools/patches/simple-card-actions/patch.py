import sys,re
import os; p=os.path.abspath(sys.argv[1]); os.chdir(os.path.dirname(os.path.abspath(__file__))); s=open(p).read(); d=open
def rep(old,new,cnt=1):
    global s
    assert s.count(old)==cnt, (old[:60], s.count(old)); s=s.replace(old,new)
# CSS
rep(".aq-done{font-size:13px;color:var(--ok-ink);margin-top:6px}\n", ".aq-done{font-size:13px;color:var(--ok-ink);margin-top:6px}\n"+d("css.txt").read())
# handled block
a=s.index("    if(it.handled){\n      var d = el(\"div\", \"aq-done\"")
b=s.index("d.appendChild(u); c.appendChild(d); return c;\n    }\n",a)+len("d.appendChild(u); c.appendChild(d); return c;\n    }\n")
s=s[:a]+d("handled.js").read()+s[b:]
# actions block
a=s.index('    var acts = el("div", "aq-acts");')
end='    c.appendChild(acts);\n    return c;\n  }\n'
b=s.index(end,a)+len(end)
s=s[:a]+d("newcard.js").read()+s[b:]
# perms + plan helpers, after callAuto definition
anchor='  function call(route, body){\n    body.code = CODE;\n    return fetch(API + "/" + route'
helpers='''  /* 5 Dec 2026: buttons follow the server's permission list for this code (attn-auto /whoami -> qa_attn_perms). */
  S.perms = null; S.plan = null;
  function can(a){ return !!(S.perms && S.perms.indexOf(a) >= 0); }
  var BASIC = ["send_to_cst", "with_cst", "waiting_hk", "back_to_list", "undo", "raise_maint", "b2b"];
  var permsP = (CODE ? callAuto("whoami", {}).then(function(j){ S.perms = j.allowed || []; }) : Promise.reject(new Error("no code")))
    .catch(function(){ S.perms = BASIC.slice(); })
    .then(function(){ var t = { aqAutoBtn: "do_this_for_me", aqB2bBtn: "b2b", aqMaintBtn: "maint_list" }; Object.keys(t).forEach(function(id){ var b = document.getElementById(id); if(b) b.hidden = !can(t[id]); }); });
  function setPlan(j){ S.plan = { planId: j.planId, at: Date.now() }; S.why = {}; (j.items || []).forEach(function(i){ S.why[i.res] = { action: i.action, reason: i.reason, tags: i.tags || [], sensitivePhoto: !!i.sensitivePhoto, maint: !!i.maint }; }); }
  function getPlan(){ if(S.plan && Date.now() - S.plan.at < 25 * 60000) return Promise.resolve(S.plan); return callAuto("plan", { days: +document.getElementById("aqDays").value }).then(function(j){ setPlan(j); return S.plan; }); }
'''
rep(anchor, helpers+anchor)
# autoPanel records the plan
rep('      S.why = {}; items.forEach(function(i){ S.why[i.res] = { action: i.action, reason: i.reason, tags: i.tags || [], sensitivePhoto: !!i.sensitivePhoto, maint: !!i.maint }; });',
    '      setPlan(j);')
# load waits for perms
rep('    call("queue", { days: +$("aqDays").value, handled: $("aqDone").checked })\n      .then(function(j){ S.items',
    '    permsP.then(function(){ return call("queue", { days: +$("aqDays").value, handled: $("aqDone").checked }); })\n      .then(function(j){ S.items')
# cancel clears plan
rep('no.addEventListener("click", function(){ box.hidden = true; S.why = {}; render(); });','no.addEventListener("click", function(){ box.hidden = true; S.why = {}; S.plan = null; render(); });')
open(p,"w").write(s); print("patched",p)
