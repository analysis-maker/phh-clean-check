/* PHH Clean Check - "Today" tab (2 Dec 2026, Ian). LIVE (Ian: "go live", 2 Dec). Shared by office.html (first tab, Bella and admin codes)
   and manager.html (first tab, manager code). Five daily tasks, one per kind of work, with similar items grouped
   into one task, ranked by their most urgent item. Data: today-api (live) / today-api-staging (staging copy).
   Nothing here sends a message, closes a card or changes HomHero: buttons open the existing screens, and
   Skip / Snooze / "Why not urgent?" are only logged.
   Use: PHHToday.load(containerElement, code) */
(function(){
  "use strict";
  var API = "https://rxhpnowszmetjxbwylil" + ".supabase.co/functions/v1/today-api";
  var TZ = "Australia/Sydney";
  var CSS = ".td-head{background:#fff;border:1px solid #e1e5e7;border-radius:6px;padding:14px 16px;margin-bottom:14px}" +
    ".td-head h2{font-size:18px;margin:0;display:flex;gap:10px;align-items:baseline;flex-wrap:wrap;text-transform:none;letter-spacing:0;color:#26323a}" +
    ".td-head h2 .t{font-size:13px;color:#5d6b73;font-weight:400;margin-left:auto}" +
    ".td-head p{margin:4px 0 0;color:#5d6b73;font-size:13px}" +
    ".td-stale{background:#fff4d6;color:#8a5a00;border-radius:6px;padding:8px 12px;margin-top:10px;font-size:13px;font-weight:500}" +
    ".td-bar{display:flex;align-items:center;gap:10px;margin:0 0 8px}.td-bar b{font-size:13px;text-transform:uppercase;letter-spacing:.06em;color:#5d6b73;font-weight:500}" +
    ".td-bar button{margin-left:auto}" +
    ".td-task{background:#fff;border:1px solid #e1e5e7;border-radius:6px;padding:14px 16px;margin-bottom:10px;display:flex;gap:12px}" +
    ".td-n{flex:none;width:28px;height:28px;border-radius:50%;background:#e6f5f3;color:#23807a;font-weight:700;display:flex;align-items:center;justify-content:center}" +
    ".td-task.arr .td-n{background:#fbeae7;color:#c2412f}" +
    ".td-b{flex:1;min-width:0}.td-top{display:flex;gap:8px;flex-wrap:wrap;align-items:baseline}" +
    ".td-lbl{font-size:11px;font-weight:700;letter-spacing:.05em;color:#23807a}.td-task.arr .td-lbl{color:#c2412f}" +
    ".td-title{font-weight:700;font-size:15px}.td-count{font-size:12px;border-radius:10px;padding:1px 8px;background:#eef1f2;color:#5d6b73}" +
    ".td-task.arr .td-count{background:#fbeae7;color:#c2412f;font-weight:500}" +
    ".td-todo{color:#5d6b73;font-size:13px;margin:3px 0 8px}" +
    ".td-items{list-style:none;margin:0 0 10px;padding:0;border-top:1px solid #eef1f2}" +
    ".td-items li{padding:7px 0;border-bottom:1px solid #eef1f2;display:flex;gap:10px;align-items:flex-start}" +
    ".td-items .p{font-weight:500}.td-items .w{color:#26323a;font-size:13px}.td-items .x{flex:1;min-width:0}" +
    ".td-chip{display:inline-block;background:#eef1f2;color:#5d6b73;border-radius:10px;padding:0 7px;font-size:11.5px;margin:3px 4px 0 0}.td-chip.a{background:#fbeae7;color:#c2412f;font-weight:500}" +
    ".td-items a{color:#23807a;font-weight:500;text-decoration:none;white-space:nowrap;font-size:13px}" +
    ".td-more{color:#8b979e;font-size:12px;margin:-4px 0 10px}" +
    ".td-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}" +
    ".td-btn{background:#23807a;color:#fff;border:0;border-radius:6px;padding:7px 12px;font:inherit;font-weight:500;cursor:pointer;text-decoration:none;display:inline-block}" +
    ".td-btn.ghost{background:#fff;color:#23807a;border:1px solid #23807a}" +
    ".td-quiet{margin-left:auto;display:flex;gap:4px;align-items:center;font-size:12px;color:#8b979e}" +
    ".td-quiet button{background:none;border:0;color:#5d6b73;font:inherit;cursor:pointer;padding:2px 4px;text-decoration:underline}" +
    ".td-reason{display:flex;gap:6px;margin-top:8px}.td-reason input{flex:1;font:inherit;padding:6px 8px;border:1px solid #e1e5e7;border-radius:5px}" +
    ".td-clear{background:#fff;border:1px solid #e1e5e7;border-radius:6px;padding:10px 16px;margin-bottom:8px;display:flex;gap:12px;align-items:center;color:#5d6b73;font-size:13px}" +
    ".td-clear .td-n{width:24px;height:24px;background:#e7f5ec;color:#2f7d4f;font-size:12px}.td-clear b{color:#26323a;font-weight:500}" +
    ".td-clear button{margin-left:auto;background:none;border:0;color:#23807a;font:inherit;cursor:pointer;text-decoration:underline}" +
    ".td-also{background:#e5f1f8;color:#174f6e;border-radius:6px;padding:9px 12px;font-size:13px;margin-top:6px}.td-also a{color:#174f6e;font-weight:500}" +
    ".td-grey{color:#8b979e;font-size:12px;margin-top:8px}.td-err{color:#c2412f}" +
    ".td-toast{background:#26323a;color:#fff;border-radius:6px;padding:8px 12px;font-size:13px;margin:0 0 10px;display:flex;gap:10px;align-items:center}" +
    ".td-toast button{background:none;border:1px solid rgba(255,255,255,.6);color:#fff;border-radius:4px;padding:2px 8px;font:inherit;cursor:pointer}" +
    "@media (max-width:560px){.td-quiet{margin-left:0;width:100%}.td-items li{flex-wrap:wrap}}";
  var styled = false, timer = null;
  function el(t, c, x){ var e = document.createElement(t); if(c) e.className = c; if(x !== undefined && x !== null) e.textContent = x; return e; }
  function hm(iso){ return new Date(iso).toLocaleTimeString("en-AU", { timeZone: TZ, hour:"numeric", minute:"2-digit" }); }
  function dlong(d){ return new Date(d + "T12:00:00Z").toLocaleDateString("en-AU", { timeZone:"UTC", weekday:"short", day:"numeric", month:"short" }); }
  function left(m){ var h = Math.floor(m / 60), mm = m % 60; return m <= 0 ? "past 3pm" : (h ? h + "h " + mm + "m" : mm + "m") + " left"; }

  function load(box, code){
    if(!styled){ var st = el("style"); st.textContent = CSS; document.head.appendChild(st); styled = true; }
    function post(route, body, keep){ body = body || {}; body.code = code;
      return fetch(API + "/" + route, { method:"POST", headers:{ "content-type":"application/json" }, body: JSON.stringify(body), keepalive: !!keep })
        .then(function(r){ return r.json().then(function(j){ if(!r.ok){ var e = new Error(j.error || ("Error " + r.status)); e.status = r.status; throw e; } return j; }); }); }
    function act(o, action, extra, keep){ var b = { key: o.key, pattern: o.pattern, type: o.type, rank: o.rank, score: o.score, action: action, noSkip: !!o.noSkip };
      for(var k in (extra || {})) b[k] = extra[k]; return post("act", b, keep); }
    function go(o, href, screen){ var done = false, nav = function(){ if(done) return; done = true; location.href = href; };
      act(o, "opened", { next: screen }, true).then(nav, nav); setTimeout(nav, 800); }
    var toastEl = null;
    function toast(text, undoTask){ if(!toastEl) return; toastEl.innerHTML = ""; toastEl.appendChild(el("span", "", text));
      if(undoTask){ var u = el("button", "", "Undo"); u.type = "button"; u.addEventListener("click", function(){ toastEl.hidden = true; act(undoTask, "undo").then(refresh); }); toastEl.appendChild(u); }
      toastEl.hidden = false; clearTimeout(toast._t); toast._t = setTimeout(function(){ if(toastEl) toastEl.hidden = true; }, 12000); }

    function taskCard(t){
      var c = el("div", "td-task" + (t.arrival ? " arr" : "")); c.appendChild(el("div", "td-n", String(t.rank)));
      var b = el("div", "td-b"), top = el("div", "td-top");
      top.appendChild(el("span", "td-lbl", t.label)); top.appendChild(el("span", "td-title", t.title));
      top.appendChild(el("span", "td-count", t.count + " to do" + (t.arrival ? ", guests arriving today" : ""))); b.appendChild(top);
      b.appendChild(el("div", "td-todo", t.todo));
      var ul = el("ul", "td-items");
      t.items.forEach(function(it){
        var li = el("li"), x = el("div", "x"); x.appendChild(el("div", "p", it.property)); x.appendChild(el("div", "w", it.why));
        (it.chips || []).forEach(function(ch){ x.appendChild(el("span", "td-chip" + (/Arrival today/.test(ch) ? " a" : ""), ch)); });
        li.appendChild(x);
        if(it.button){ var a = el("a", "", it.button.label); a.href = it.button.href;
          a.addEventListener("click", function(e){ e.preventDefault(); go({ key: it.key, pattern: it.pattern, type: t.type, rank: t.rank, score: t.score }, it.button.href, it.button.screen); }); li.appendChild(a); }
        ul.appendChild(li);
      });
      b.appendChild(ul);
      if(t.more) b.appendChild(el("div", "td-more", "+ " + t.more + " more on that screen"));
      var row = el("div", "td-row"), mb = el("a", "td-btn", t.button.label); mb.href = t.button.href;
      mb.addEventListener("click", function(e){ e.preventDefault(); go(t, t.button.href, t.button.screen); }); row.appendChild(mb);
      var q = el("div", "td-quiet");
      var dn = el("button", "", "Done"); dn.type = "button"; dn.title = "Mark this task done for today (saved so the Hub housekeeping AI can learn)"; dn.addEventListener("click", function(){ act(t, "done").then(function(){ toast("Done for today: " + t.title + ".", t); refresh(); }); }); q.appendChild(dn); q.appendChild(document.createTextNode("\u00b7"));
      if(!t.noSkip){ var sk = el("button", "", "Skip today"); sk.type = "button"; sk.addEventListener("click", function(){ act(t, "skipped").then(function(){ toast("Skipped for today: " + t.title + ".", t); refresh(); }); }); q.appendChild(sk); q.appendChild(document.createTextNode("·")); }
      var sn = el("button", "", "Snooze 1h"); sn.type = "button"; sn.addEventListener("click", function(){ act(t, "snoozed").then(function(){ toast("Snoozed for an hour: " + t.title + ".", t); refresh(); }); }); q.appendChild(sn);
      q.appendChild(document.createTextNode("·"));
      var wy = el("button", "", "Why not urgent?"); wy.type = "button"; q.appendChild(wy); row.appendChild(q); b.appendChild(row);
      var rs = el("div", "td-reason"); rs.hidden = true; var inp = el("input"); inp.maxLength = 300; inp.placeholder = "One line, e.g. already sorted by phone";
      var sv = el("button", "td-btn ghost", "Save"); sv.type = "button"; rs.appendChild(inp); rs.appendChild(sv); b.appendChild(rs);
      wy.addEventListener("click", function(){ rs.hidden = !rs.hidden; if(!rs.hidden) inp.focus(); });
      sv.addEventListener("click", function(){ if(!inp.value.trim()) return; sv.disabled = true; act(t, "reason", { reason: inp.value }).then(function(){ rs.hidden = true; inp.value = ""; sv.disabled = false; toast("Thanks, noted."); }).catch(function(e){ sv.disabled = false; toast(e.message); }); });
      c.appendChild(b); return c;
    }
    function clearRow(t){
      var r = el("div", "td-clear"); r.appendChild(el("div", "td-n", String(t.rank)));
      var s = el("span"); s.appendChild(el("b", "", t.title)); s.appendChild(document.createTextNode(t.hidden ? (t.hidden === "skipped" ? ": skipped for today (" + t.count + ")" : t.hidden === "done" ? ": done for today (" + t.count + ")" : ": snoozed (" + t.count + ")") : ": all clear"));
      r.appendChild(s);
      if(t.hidden){ var u = el("button", "", "Show again"); u.type = "button"; u.addEventListener("click", function(){ act(t, "undo").then(refresh); }); r.appendChild(u); }
      return r;
    }
    function render(d){
      box.innerHTML = "";
      var h = el("div", "td-head"), h2 = el("h2", "", "Today " + dlong(d.today)); h2.appendChild(el("span", "t", "Sydney " + hm(d.now))); h.appendChild(h2);
      h.appendChild(el("p", "", "3pm standard: " + left(d.toThreePm)));
      h.appendChild(el("p", "", "Yesterday's work: " + d.summary.yesterdayCleans + " cleans, " + d.summary.yesterdayChecked + " clean checks"));
      h.appendChild(el("p", "", "Clean check data: live  |  HomHero clean list: " + (d.freshness.lastSync ? "synced " + hm(d.freshness.lastSync) : "not synced yet")));
      if(d.freshness.stale) h.appendChild(el("div", "td-stale", "HomHero clean list last synced " + hm(d.freshness.lastSync) + ". Today's assignments may be out of date."));
      box.appendChild(h);
      var bar = el("div", "td-bar"); bar.appendChild(el("b", "", "Today's 5 tasks")); var rb = el("button", "td-btn ghost", "Refresh"); rb.type = "button"; rb.addEventListener("click", refresh); bar.appendChild(rb); box.appendChild(bar);
      toastEl = el("div", "td-toast"); toastEl.hidden = true; box.appendChild(toastEl);
      d.tasks.forEach(function(t){ box.appendChild(t.count && !t.hidden ? taskCard(t) : clearRow(t)); });
      if(d.also){ var al = el("div", "td-also"), a = el("a", "", d.also.text); a.href = d.also.href; al.appendChild(a); box.appendChild(al); }
      if(d.stuck) box.appendChild(el("p", "td-grey", d.stuck + " of yesterday's clean check" + (d.stuck === 1 ? " is" : "s are") + " finished on a phone, not sent yet (left off the list)."));
      box.appendChild(el("p", "td-grey", "Buttons open the existing screens. Nothing here sends a message, closes a card or changes HomHero."));
    }
    function refresh(){ return post("list").then(render).catch(function(e){ box.innerHTML = ""; box.appendChild(el("p", "td-err", e.status === 403 ? "This code can't open Today." : e.message)); }); }
    if(!box.firstChild) box.appendChild(el("p", "td-grey", "Loading..."));
    clearInterval(timer); timer = setInterval(function(){ if(document.visibilityState === "visible" && box.offsetParent !== null) refresh(); }, 300000);
    return refresh();
  }
  /* Does this code open Today? Resolves true or false. */
  function allowed(code){ if(!code) return Promise.resolve(false);
    return fetch(API + "/login", { method:"POST", headers:{ "content-type":"application/json" }, body: JSON.stringify({ code: code }) }).then(function(r){ return r.ok; }).catch(function(){ return false; }); }
  window.PHHToday = { load: load, allowed: allowed };
})();
