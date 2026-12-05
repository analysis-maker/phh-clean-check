    if(it.handled){
      var d = el("div", "aq-done", "Handled by " + it.handled.by + ", " + when(it.handled.at) + (it.handled.note ? ": " + it.handled.note : ""));
      if(can("undo")){ var u = el("button", "btn ghost small", "Undo"); u.type = "button"; u.style.marginLeft = "8px";
        u.addEventListener("click", function(){ u.disabled = true; callAuto("undo", { res: it.res }).then(function(){ it.handled = null; render(); }).catch(function(e){ u.disabled = false; alertMsg(e.message); }); });
        d.appendChild(u); }
      c.appendChild(d); return c;
    }
