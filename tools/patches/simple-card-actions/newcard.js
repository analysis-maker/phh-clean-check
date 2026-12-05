    /* 5 Dec 2026 (Ian: "way too many buttons"): simple actions. Do this for me (primary, if allowed), Done (picker + note),
       More (the rest). Buttons follow the server's permission list (attn-auto /whoami -> qa_attn_perms). Server actions unchanged. */
    var acts = el("div", "aq-acts2");
    var row1 = el("div", "aq-row1");
    var msg = el("span", "aq-sub aq-msg");
    var note = el("input"); note.placeholder = it.kinds.indexOf("missed") >= 0 ? "What was done (optional), e.g. chased by text" : "What was done (optional)"; note.setAttribute("aria-label", "What was done");
    function lock(on){ acts.querySelectorAll("button").forEach(function(b){ b.disabled = on; }); }
    function done(agree){
      lock(true); msg.textContent = "Saving...";
      var body = { res: it.res, keys: it.keys, note: note.value, submissionId: it.submissionId }; if(agree !== null) body.agree = agree;
      call("handle", body).then(function(j){ it.handled = { by: j.by, at: j.at, note: j.note }; render(); })
        .catch(function(e){ msg.textContent = e.message; lock(false); });
    }
    var vd = S.why[it.res];
    if(can("do_this_for_me")){
      var dm = el("button", "btn small aq-prim", vd && vd.action === "close" ? "Close it for me" : "Do this for me"); dm.type = "button";
      dm.title = "Reads this card (and the rest of the list) and closes it if nothing more is needed. Nothing changes until you approve.";
      dm.addEventListener("click", function(){
        if(vd && vd.action === "close" && S.plan){
          lock(true); msg.textContent = "Closing...";
          callAuto("apply", { planId: S.plan.planId, res: [it.res] }).then(function(r){ msg.textContent = r.dry ? "Test code: nothing closed." : ""; if(r.dry){ lock(false); return; } load(true); })
            .catch(function(e){ msg.textContent = e.message; lock(false); });
          return;
        }
        lock(true); msg.textContent = "Reading the list, about 20 to 40 seconds...";
        getPlan().then(function(){ render(); }).catch(function(e){ msg.textContent = e.message; lock(false); });
      });
      row1.appendChild(dm);
    }
    var dn = el("button", "btn small" + (can("do_this_for_me") ? " ghost" : ""), "Done \u25BE"); dn.type = "button"; dn.setAttribute("aria-expanded", "false");
    row1.appendChild(dn);
    var more = moreMenu();
    function addMore(label, title, fn){ var b = el("button", "aq-mi", label); b.type = "button"; if(title) b.title = title; b.addEventListener("click", function(){ more.det.open = false; fn(b); }); more.menu.appendChild(b); }
    function park(state){
      lock(true); msg.textContent = "Saving...";
      callAuto("state", { res: it.res, keys: it.keys, state: state }).then(function(j){
        if(j.dry){ msg.textContent = "Test code: nothing saved."; lock(false); return; }
        var t0 = Date.now(); if(state === "clear"){ it.parked = false; it.state = null; } else { it.parked = true; it.state = { state: state, by: "you", at: new Date(t0).toISOString(), reopenAt: new Date(t0 + (state === "with_cst" ? 24 : 4) * 3600000).toISOString(), reopened: false }; }
        render();
      }).catch(function(e){ msg.textContent = e.message; lock(false); });
    }
    if(can("send_to_cst")) addMore("Send to CST", "Hands this card to the customer service team (CST inbox). Comes back in 24 hours if nothing closes it. Add a note under Done first if it helps.", function(){
      lock(true); msg.textContent = "Sending...";
      callAuto("cst", { res: it.res, keys: it.keys, note: note.value }).then(function(j){ if(j.dry){ msg.textContent = "Test code: nothing sent."; lock(false); return; } var t0 = Date.now(); it.parked = true; it.state = { state: "with_cst", by: "you", at: new Date(t0).toISOString(), reopenAt: new Date(t0 + 24 * 3600000).toISOString(), reopened: false }; render(); })
        .catch(function(e){ msg.textContent = e.message; lock(false); });
    });
    if(it.parked){ if(can("back_to_list")) addMore("Back to the list", "", function(){ park("clear"); }); }
    else if(can("waiting_hk")) addMore("Waiting on housekeeper", "Parks the card for 4 hours. Nothing is sent to the housekeeper.", function(){ park("waiting_hk"); });
    if(can("raise_maint")) addMore("Raise maintenance job", "Drafts a job for Angus to confirm. Nothing goes into HomHero until Angus confirms.", function(b){
      var sm = window.prompt("What needs fixing? Angus confirms before anything goes into HomHero.", (vd && vd.maint) ? "Mould: " : "");
      if(!sm) return; msg.textContent = "Checking open jobs...";
      callAuto("maint", { res: it.res, summary: sm, source: (vd && vd.maint) ? "mould" : (it.ai ? "attn_ai" : "attn_note") }).then(function(j){
        var d = (j.duplicates || []).length;
        msg.textContent = (j.dry ? "Test code: nothing saved. " : "Draft saved for Angus. ") + (d ? d + " open job" + (d === 1 ? "" : "s") + " already at this property (" + j.duplicates.map(function(x){ return "#" + x.jobId + " " + x.status; }).join(", ") + "): Angus will check for a duplicate." : "No open job at this property.");
      }).catch(function(e){ msg.textContent = e.message; });
    });
    if(can("ai_wrong") && (it.ai || (vd && S.plan))) addMore("AI wrong", "The AI got this one wrong. Keeps it open (or marks it handled, on an AI flag) and tells the AI.", function(){
      if(vd && S.plan){ msg.textContent = "Saving..."; callAuto("wrong", { planId: S.plan.planId, res: it.res }).then(function(){ S.why[it.res] = { action: "you", reason: "You said the AI was wrong", tags: [] }; render(); }).catch(function(e){ msg.textContent = e.message; }); }
      else done(false);
    });
    if(can("close")) addMore("Close", "Closes this card now (marked handled).", function(){
      if(vd && vd.action === "close" && S.plan){ lock(true); msg.textContent = "Closing..."; callAuto("apply", { planId: S.plan.planId, res: [it.res] }).then(function(r){ if(r.dry){ msg.textContent = "Test code: nothing closed."; lock(false); return; } load(true); }).catch(function(e){ msg.textContent = e.message; lock(false); }); }
      else { if(!note.value) note.value = "Closed"; done(null); }
    });
    if(more.menu.children.length) row1.appendChild(more.det);
    var links = el("span", "aq-links");
    if(it.submissionId){ var ap = el("a", "", "All photos"); ap.href = "view.html?id=" + encodeURIComponent(it.submissionId) + "&from=office"; links.appendChild(ap); }
    var oc = el("a", "", "Open the clean"); oc.href = "?date=" + String(it.cleanDate || "").slice(0,10) + "&open=" + encodeURIComponent(it.res) + "&tab=cleans"; links.appendChild(oc);
    if(it.portalUrl){ var hh = el("a", "", "HomHero"); hh.href = it.portalUrl; hh.target = "_blank"; hh.rel = "noopener"; links.appendChild(hh); }
    row1.appendChild(links);
    acts.appendChild(row1);
    var pick = el("div", "aq-pick"); pick.hidden = true;
    pick.appendChild(note);
    var opts = el("div", "aq-opts");
    var first = it.ai ? "AI right, handled" : (it.kinds.indexOf("missed") >= 0 ? "Chased, handled" : "Handled");
    [[first, function(){ done(it.ai ? true : null); }],
     ["Supplies only", function(){ note.value = "Supplies only" + (note.value ? ": " + note.value : ""); done(null); }],
     ["Informational only", function(){ note.value = "Informational only" + (note.value ? ": " + note.value : ""); done(null); }]
    ].forEach(function(o, k){ var b = el("button", "btn small" + (k ? " ghost" : ""), o[0]); b.type = "button"; b.addEventListener("click", o[1]); opts.appendChild(b); });
    var cx = el("button", "aq-x", "Cancel"); cx.type = "button"; cx.addEventListener("click", function(){ pick.hidden = true; dn.setAttribute("aria-expanded", "false"); }); opts.appendChild(cx);
    pick.appendChild(opts);
    dn.addEventListener("click", function(){ pick.hidden = !pick.hidden; dn.setAttribute("aria-expanded", String(!pick.hidden)); if(!pick.hidden) note.focus(); });
    acts.appendChild(pick);
    if(it.slack) acts.appendChild(el("div", "aq-sub", "Also in #cleancheck-attention"));
    acts.appendChild(msg);
    c.appendChild(acts);
    return c;
  }
  function moreMenu(){ var det = el("details", "aq-more"); det.appendChild(el("summary", "btn ghost small", "More \u25BE")); var menu = el("div", "aq-menu"); det.appendChild(menu); return { det: det, menu: menu }; }
  document.addEventListener("click", function(e){ document.querySelectorAll("details.aq-more[open]").forEach(function(d){ if(!d.contains(e.target)) d.open = false; }); });
