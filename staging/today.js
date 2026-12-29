/* PHH Clean Check - "Today" tab (2 Dec 2026, Ian). STAGING. Shared by office.html (first tab, Bella and admin codes)
   and manager.html (first tab, manager code). Grouped daily tasks (five kinds plus "Guest risks this week",
   plus screen/print and consumables when the staging API returns them), ranked by their most urgent item.
   Data: today-api-staging. A copyable daily update (counts only, nothing sent) and a "Look here first"
   list of problem or low-review properties sit above the tasks. Nothing here sends a message, closes a
   card or changes HomHero: buttons open the existing screens. Skip / Snooze / "Why not urgent?" are
   logged so the list can learn. Approve / Edit / Suggest / Undo are saved on the staging server
   (qa_today_decisions) with a local fallback.
   Use: PHHToday.load(containerElement, code) */
(function(){
  "use strict";
  var API = "https://rxhpnowszmetjxbwylil" + ".supabase.co/functions/v1/today-api-staging";
  var TZ = "Australia/Sydney";
  /* 2 Dec (Bella): a housekeeper with cleans ticked in HomHero and no clean check gets a draft message. The office checks it,
     copies it and opens the housekeeper in Slack to send it herself (nothing is sent from here; the copy is logged). */
  var CSS = ".td-msgbtn{background:none;border:1px solid #23807a;color:#23807a;border-radius:5px;padding:3px 9px;font:inherit;font-size:12.5px;font-weight:500;cursor:pointer;margin-top:6px}" +
    ".td-msg{margin-top:8px;background:#f6f8f8;border:1px solid #e1e5e7;border-radius:6px;padding:10px}" +
    ".td-msg textarea{width:100%;box-sizing:border-box;min-height:110px;font:inherit;font-size:13px;padding:8px;border:1px solid #d5dbde;border-radius:5px;resize:vertical}" +
    ".td-msg .r{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:8px}.td-msg .n{font-size:12px;color:#5d6b73}.td-msg .ok{font-size:12.5px;color:#2f7d4f;font-weight:500}" +
    ".td-head{background:#fff;border:1px solid #e1e5e7;border-radius:6px;padding:14px 16px;margin-bottom:14px}" +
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
    ".td-drf{margin-top:8px;border-top:1px dashed #e1e5e7;padding-top:8px}.td-dt{font-size:12px;color:#5d6b73;margin:0 0 4px}.td-tx{background:#e6f5f3;border-radius:6px;padding:8px 10px;font-size:13px;white-space:pre-wrap}.td-drf textarea,.td-drf input{width:100%;box-sizing:border-box;font:inherit;border:1px solid #e1e5e7;border-radius:4px;padding:6px 8px;margin-top:6px}.td-dr{display:flex;gap:8px;flex-wrap:wrap;margin-top:8px;align-items:center}.td-st{font-size:12px;color:#23807a;font-weight:500}.td-copy,.td-look{background:#fff;border:1px solid #e1e5e7;border-radius:6px;padding:14px 16px;margin-bottom:14px}.td-copy .td-bar,.td-look .td-bar{margin:0 0 6px}.td-pre{margin:8px 0 0;padding:10px 12px;background:#f4f5f5;border-radius:6px;font:13px/1.45 ui-monospace,Menlo,Consolas,monospace;white-space:pre-wrap;color:#26323a}.td-look ol{list-style:none;margin:8px 0 0;padding:0}.td-look li{display:flex;gap:10px;align-items:flex-start;padding:8px 0;border-top:1px solid #eef1f2}.td-look li:first-child{border-top:0;padding-top:0}.td-look .td-why{color:#5d6b73;font-size:13px;margin:2px 0 0}.td-look a{color:#23807a;font-weight:500;text-decoration:none;white-space:nowrap;font-size:13px;margin-left:auto}.td-note{color:#5d6b73;font-size:12px;margin:0}@media (max-width:560px){.td-quiet{margin-left:0;width:100%}.td-items li{flex-wrap:wrap}}";
  var styled = false, timer = null;
  function el(t, c, x){ var e = document.createElement(t); if(c) e.className = c; if(x !== undefined && x !== null) e.textContent = x; return e; }
  function hm(iso){ return new Date(iso).toLocaleTimeString("en-AU", { timeZone: TZ, hour:"numeric", minute:"2-digit" }); }
  function dlong(d){ return new Date(d + "T12:00:00Z").toLocaleDateString("en-AU", { timeZone:"UTC", weekday:"short", day:"numeric", month:"short" }); }
  function left(m){ var h = Math.floor(m / 60), mm = m % 60; return m <= 0 ? "past 3pm" : (h ? h + "h " + mm + "m" : mm + "m") + " left"; }
  function taskCount(d, type){ var t = (d.tasks || []).find(function(x){ return x.type === type; }); return t && !t.hidden ? (t.count || 0) : 0; }
  function briefText(d){
    var s = d.summary || {}, lines = [];
    lines.push("Housekeeping daily update — " + dlong(d.today) + " (Sydney)");
    lines.push("");
    lines.push("Yesterday: " + (s.yesterdayCleans ?? 0) + " cleans, " + (s.yesterdayChecked ?? 0) + " clean checks.");
    if(s.yesterdayLowScores != null && s.lowScoresAddressed != null) lines.push("Low AI scores: " + s.lowScoresAddressed + " addressed, " + Math.max(0, s.yesterdayLowScores - s.lowScoresAddressed) + " still to action.");
    else lines.push("Low AI scores still to action: " + taskCount(d, 3) + ".");
    lines.push("Needs attention still open: " + (s.attentionOpen != null ? s.attentionOpen : taskCount(d, 2)) + ".");
    lines.push("Consumables waiting 3+ days: " + (s.consumablesWaiting != null ? s.consumablesWaiting : taskCount(d, 8)) + ".");
    lines.push("Unfinished cleans: " + (s.unfinishedCleans != null ? s.unfinishedCleans : taskCount(d, 1)) + ".");
    var gr = s.guestRisks != null ? s.guestRisks : taskCount(d, 6);
    if(gr) lines.push("Guest-risk items this week: " + gr + ".");
    lines.push("");
    lines.push("Counts only. Nothing was sent automatically.");
    return lines.join("\n");
  }
  function lookFirstFrom(d){
    if(d.lookFirst && d.lookFirst.length) return d.lookFirst;
    var W = { "t6.low_review": 100, 3: 80, 7: 70, 2: 60, 4: 50, 1: 40 };
    var R = { "t6.low_review": "Low guest review (last 7 days)", 3: "Low clean score yesterday", 7: "Screen or print photo yesterday", 2: "Needs attention yesterday", 4: "Missing photos yesterday", 1: "Unfinished clean" };
    var map = {};
    (d.tasks || []).forEach(function(t){
      (t.items || []).forEach(function(it){
        var kind = it.pattern === "t6.low_review" ? "t6.low_review" : (it.type || t.type);
        if(!R[kind] || !it.property) return;
        var row = map[it.property] || (map[it.property] = { property: it.property, reasons: [], pts: 0, href: (it.button && it.button.href) || (t.button && t.button.href) || "", arrival: false, kinds: {} });
        if(!row.kinds[kind]){ row.kinds[kind] = true; row.reasons.push(R[kind]); row.pts += (W[kind] || 0); }
        if(it.arrival) row.arrival = true;
      });
    });
    return Object.keys(map).map(function(k){ return map[k]; }).map(function(r){
      if(r.reasons.length >= 2){ r.reasons.push("Repeat issues"); r.pts += 40; }
      if(r.arrival) r.pts += 30;
      return r;
    }).sort(function(a, b){ return b.pts - a.pts || a.property.localeCompare(b.property); }).slice(0, 8).map(function(r, i){ r.rank = i + 1; return r; });
  }

  function load(box, code){
    if(!styled){ var st = el("style"); st.textContent = CSS; document.head.appendChild(st); styled = true; }
    function post(route, body, keep){ body = body || {}; body.code = code;
      return fetch(API + "/" + route, { method:"POST", headers:{ "content-type":"application/json" }, body: JSON.stringify(body), keepalive: !!keep })
        .then(function(r){ return r.json().then(function(j){ if(!r.ok){ var e = new Error(j.error || ("Error " + r.status)); e.status = r.status; throw e; } return j; }); }); }
    function act(o, action, extra, keep){ var b = { key: o.key, pattern: o.pattern, type: o.type, rank: o.rank, score: o.score, action: action, noSkip: !!o.noSkip };
      for(var k in (extra || {})) b[k] = extra[k]; return post("act", b, keep); }
    /* Approve / Edit / Suggest (2 Dec 2026, Ian). STAGING ONLY. Try the server first (qa_today_decisions via today-api-staging).
       If that fails, keep the decision on this device. Nothing is sent to a housekeeper, owner or HomHero. Consumables are for Bella only. */
    var PRESET = { low_score:"Thanks for yesterday's clean. One room's photos need another look. Could you check them and tell us if anything was missed?", screen_photo:"Quick check: one photo looked like a photo of a screen or a print. If the app had trouble uploading, tell us and we will fix it. No blame.", blurry:"Some photos were blurry. Could you retake them next time with the phone held steady?", missing_photos:"Some photos are missing from the clean check. Could you add them while you are on site next time?", unassigned:"A clean today has no housekeeper yet. Pick one, or ask for cover.", homhero_holdout:"Reminder: please finish your clean check in the Clean Check app when you can.", consumable:"Consumables top-up is due for this property. Reminder for the office to arrange.", platform_risk:"This listing is close to a platform warning. Please check the last clean and any open issues.", "t7.screen_photo":"A photo looks like a screen or a print. If the app had trouble uploading, tell the office and we will fix it. No blame.", "t8.consumables_waiting":"Consumables are waiting to be collected. Reminder for Bella / the office only.", "t5.mixed":"Still ticking some cleans only in HomHero. The bulk clear on Needs attention can close those. Nothing is sent from Today." };
    var DKEY = "phh-today-decisions", dayStr = "";
    function dstore(){ try{ return JSON.parse(localStorage.getItem(DKEY) || "{}"); }catch(e){ return {}; } }
    function dsave(o){ try{ localStorage.setItem(DKEY, JSON.stringify(o)); }catch(e){} }
    function dkey(it){ return (dayStr || "") + "|" + (it.key || it.property); }
    function drafts(it, b){
      var base = it.draft || PRESET[it.pattern] || PRESET[it.type] || "Please review this one and say if anything is blocking it.";
      var box = el("div", "td-drf"), k = dkey(it), loc = dstore()[k], cur = it.decision ? { kind: it.decision.action, text: it.decision.note } : loc;
      box.appendChild(el("p", "td-dt", (it.type === 8 || it.type === "consumable" || /consumable/.test(it.pattern || "")) ? "Suggested note (for Bella only; not sent to anyone)" : "Suggested note (not sent from this page)"));
      var tx = el("div", "td-tx", cur && cur.text ? cur.text : base); box.appendChild(tx);
      function labelOf(kind){ return ({ approve:"Approved", edit:"Edited and approved", suggest:"Change suggested" })[kind] + ". Nothing was sent."; }
      var st = el("span", "td-st", cur ? labelOf(cur.kind) : "");
      var row = el("div", "td-dr"), ap = el("button", "td-btn", "Approve"), ed = el("button", "td-btn ghost", "Edit"), su = el("button", "td-btn ghost", "Suggest"), undo = el("button", "td-btn ghost", "Undo");
      [ap, ed, su, undo].forEach(function(x){ x.type = "button"; }); undo.hidden = !cur;
      function rec(kind, text){
        function ok(where){ var o = dstore(); o[k] = { kind: kind, text: text, at: new Date().toISOString(), where: where }; dsave(o); tx.textContent = text; st.textContent = labelOf(kind) + (where === "local" ? " Saved on this device only (server unreachable)." : ""); undo.hidden = false; }
        act(it, kind, { note: text }).then(function(){ ok("server"); }).catch(function(){ ok("local"); });
      }
      var ta = el("textarea"); ta.rows = 3; ta.maxLength = 400; ta.hidden = true; ta.setAttribute("aria-label", "Edit the note");
      var si = el("input"); si.maxLength = 200; si.hidden = true; si.placeholder = "What should change? One line"; si.setAttribute("aria-label", "Suggestion");
      var go = el("button", "td-btn", "Save"); go.type = "button"; go.hidden = true; var mode = "";
      function closeEd(){ ta.hidden = si.hidden = go.hidden = true; }
      ap.addEventListener("click", function(){ rec("approve", tx.textContent); closeEd(); });
      ed.addEventListener("click", function(){ mode = "edit"; ta.value = tx.textContent; ta.hidden = false; si.hidden = true; go.hidden = false; ta.focus(); });
      su.addEventListener("click", function(){ mode = "suggest"; si.value = ""; si.hidden = false; ta.hidden = true; go.hidden = false; si.focus(); });
      go.addEventListener("click", function(){ if(mode === "edit" && ta.value.trim()) rec("edit", ta.value.trim()); else if(mode === "suggest" && si.value.trim()) rec("suggest", tx.textContent + "\n[Suggestion: " + si.value.trim() + "]"); else return; closeEd(); });
      undo.addEventListener("click", function(){
        function clear(){ var o = dstore(); delete o[k]; dsave(o); tx.textContent = base; st.textContent = ""; undo.hidden = true; }
        act(it, "undo").then(clear).catch(clear);
      });
      row.appendChild(ap); row.appendChild(ed); row.appendChild(su); row.appendChild(undo); row.appendChild(st);
      box.appendChild(row); box.appendChild(ta); box.appendChild(si); box.appendChild(go); b.appendChild(box);
    }
    function go(o, href, screen){ var done = false, nav = function(){ if(done) return; done = true; location.href = href; };
      act(o, "opened", { next: screen }, true).then(nav, nav); setTimeout(nav, 800); }
    var toastEl = null;
    function toast(text, undoTask){ if(!toastEl) return; toastEl.innerHTML = ""; toastEl.appendChild(el("span", "", text));
      if(undoTask){ var u = el("button", "", "Undo"); u.type = "button"; u.addEventListener("click", function(){ toastEl.hidden = true; act(undoTask, "undo").then(refresh); }); toastEl.appendChild(u); }
      toastEl.hidden = false; clearTimeout(toast._t); toast._t = setTimeout(function(){ if(toastEl) toastEl.hidden = true; }, 12000); }

    function copyText(text, ta){
      var ok0 = legacy();
      if(navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text).then(function(){ return true; }, function(){ return ok0; });
      return Promise.resolve(ok0);
      function legacy(){ try { ta.focus(); ta.select(); return document.execCommand("copy"); } catch(e){ return false; } }
    }
    function msgBox(m){
      var wrap = el("div"), b = el("button", "td-msgbtn", "Draft message to " + m.first); b.type = "button"; wrap.appendChild(b);
      var box = el("div", "td-msg"); box.hidden = true;
      var ta = el("textarea"); ta.value = m.text; ta.maxLength = 2000; box.appendChild(ta);
      var r = el("div", "r");
      var go1 = el("button", "td-btn", m.slack ? "Copy and open Slack" : "Copy message"); go1.type = "button"; r.appendChild(go1);
      var go2 = null; if(m.slack){ go2 = el("button", "td-btn ghost", "Copy only"); go2.type = "button"; r.appendChild(go2); }
      r.appendChild(el("span", "n", m.slack ? "Copies the message and opens a Slack message to them: paste (Cmd+V on a Mac) and send." : "Not on our Slack. Paste it into a text or email."));
      box.appendChild(r); wrap.appendChild(box);
      b.addEventListener("click", function(){ box.hidden = !box.hidden; if(!box.hidden) ta.focus(); });
      function done(openSlack){
        var text = ta.value.trim(); if(!text) return;
        /* 30 Dec (Bella, MacBook): copy before opening Slack (the new window takes focus and the copy failed), and open a direct message, not the profile. */
        var cp = copyText(text, ta);
        var win = openSlack ? window.open("https://profhh.slack.com/app_redirect?channel=" + encodeURIComponent(m.slack), "_blank") : null; if(win) try { win.opener = null; } catch(e){}
        cp.then(function(ok){
          post("nudge", { cleanerId: m.cleanerId, res: m.res, action: openSlack ? "slack" : "copied", text: text }).catch(function(){});
          r.innerHTML = ""; r.appendChild(el("span", "ok", (ok ? "Copied. " : "Select the text and copy it. ") + (openSlack ? (win ? "Paste it into their Slack message and send." : "Open Slack and paste it to " + m.first + ".") : "Paste it into a text or email to " + m.first + ".")));
          b.textContent = "Message drafted for " + m.first; b.disabled = true;
        });
      }
      go1.addEventListener("click", function(){ done(!!m.slack); });
      if(go2) go2.addEventListener("click", function(){ done(false); });
      return wrap;
    }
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
        if(it.msg) x.appendChild(msgBox(it.msg));
        li.appendChild(x);
        if(it.button){ var a = el("a", "", it.button.label); a.href = it.button.href;
          a.addEventListener("click", function(e){ e.preventDefault(); go({ key: it.key, pattern: it.pattern, type: it.type || t.type, rank: t.rank, score: t.score }, it.button.href, it.button.screen); }); li.appendChild(a); }
        drafts({ key: it.key, pattern: it.pattern, type: it.type || t.type, rank: t.rank, score: t.score, decision: it.decision, draft: it.draft, noSkip: it.noSkip, property: it.property }, x);
        ul.appendChild(li);
      });
      b.appendChild(ul);
      if(t.more) b.appendChild(el("div", "td-more", "+ " + t.more + " more on that screen"));
      var row = el("div", "td-row"), mb = el("a", "td-btn", t.button.label); mb.href = t.button.href;
      mb.addEventListener("click", function(e){ e.preventDefault(); go(t, t.button.href, t.button.screen); }); row.appendChild(mb);
      var q = el("div", "td-quiet");
      var dn = el("button", "", "Done"); dn.type = "button"; dn.title = "Mark this task done for today (saved so the app can learn)"; dn.addEventListener("click", function(){ act(t, "done").then(function(){ toast("Done for today: " + t.title + ".", t); refresh(); }); }); q.appendChild(dn); q.appendChild(document.createTextNode("\u00b7"));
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
      dayStr = d.today || "";
      box.innerHTML = "";
      var h = el("div", "td-head"), h2 = el("h2", "", "Today " + dlong(d.today)); h2.appendChild(el("span", "t", "Sydney " + hm(d.now))); h.appendChild(h2);
      h.appendChild(el("p", "", "3pm standard: " + left(d.toThreePm)));
      h.appendChild(el("p", "", "Yesterday's work: " + d.summary.yesterdayCleans + " cleans, " + d.summary.yesterdayChecked + " clean checks"));
      h.appendChild(el("p", "", "Clean check data: live  |  HomHero clean list: " + (d.freshness.lastSync ? "synced " + hm(d.freshness.lastSync) : "not synced yet")));
      if(d.freshness.stale) h.appendChild(el("div", "td-stale", "HomHero clean list last synced " + hm(d.freshness.lastSync) + ". Today's assignments may be out of date."));
      box.appendChild(h);

      var brief = briefText(d);
      var copy = el("div", "td-copy"), cbar = el("div", "td-bar"); cbar.appendChild(el("b", "", "Daily update for leadership"));
      var cb = el("button", "td-btn", "Copy"); cb.type = "button"; cbar.appendChild(cb); copy.appendChild(cbar);
      copy.appendChild(el("p", "td-note", "Counts only. Copy and paste if you want to share it. Nothing is sent from here."));
      var pre = el("pre", "td-pre", brief); copy.appendChild(pre);
      cb.addEventListener("click", function(){
        function ok(){ toast("Copied. Nothing was sent."); }
        function fail(){ toast("Select the text and copy it."); }
        if(navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(brief).then(ok, fail);
        else { try{ var r = document.createRange(); r.selectNodeContents(pre); var sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(r); document.execCommand("copy"); sel.removeAllRanges(); ok(); }catch(e){ fail(); } }
      });
      box.appendChild(copy);

      var look = lookFirstFrom(d), lookBox = el("div", "td-look"), lbar = el("div", "td-bar");
      lbar.appendChild(el("b", "", "Look here first")); lookBox.appendChild(lbar);
      lookBox.appendChild(el("p", "td-note", "Problem or low-review properties, ranked from staging data. Property names only — no guest names, codes or addresses."));
      if(!look.length) lookBox.appendChild(el("p", "td-grey", "No problem or low-review properties to highlight today."));
      else {
        var ol = el("ol");
        look.forEach(function(row){
          var li = el("li"); li.appendChild(el("div", "td-n", String(row.rank || "")));
          var x = el("div", "x"); x.appendChild(el("div", "p", row.property));
          x.appendChild(el("div", "td-why", (row.reasons || []).join(" · ") + (row.arrival ? " · Guests arriving today" : "")));
          li.appendChild(x);
          if(row.href){ var a = el("a", "", "Open"); a.href = row.href; li.appendChild(a); }
          ol.appendChild(li);
        });
        lookBox.appendChild(ol);
      }
      box.appendChild(lookBox);

      var bar = el("div", "td-bar"); bar.appendChild(el("b", "", "Today's tasks")); var rb = el("button", "td-btn ghost", "Refresh"); rb.type = "button"; rb.addEventListener("click", refresh); bar.appendChild(rb); box.appendChild(bar);
      toastEl = el("div", "td-toast"); toastEl.hidden = true; box.appendChild(toastEl);
      d.tasks.forEach(function(t){ box.appendChild(t.count && !t.hidden ? taskCard(t) : clearRow(t)); });
      if(d.also){ var al = el("div", "td-also"), a = el("a", "", d.also.text); a.href = d.also.href; al.appendChild(a); box.appendChild(al); }
      if(d.stuck) box.appendChild(el("p", "td-grey", d.stuck + " of yesterday's clean check" + (d.stuck === 1 ? " is" : "s are") + " finished on a phone, not sent yet (left off the list)."));
      box.appendChild(el("p", "td-grey", "Buttons open the existing screens. Approve / Edit / Suggest are saved on the staging server (or on this device if the server is unreachable). Skip and Why not urgent? are logged so the list can learn. Nothing here sends a message, closes a card or changes HomHero."));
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
