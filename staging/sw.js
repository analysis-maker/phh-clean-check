/* PHH Clean Check service worker.
   Notifications: tapping one opens its page. iPhone Home Screen apps can ignore the address when they reopen, so the address
   is also left in a small cache ("pending-nav") and sent to any open window; the pages pick it up and go there.
   No signal (7 Dec 2026, Liz at Callala Sunrise): the housekeeper app page itself is kept on the phone. It always loads fresh
   when there is signal; with no signal (or after 8 seconds of weak signal) the copy on the phone opens instead, and the app's
   own saved list and clean details take it from there. Only the app's main page is kept, nothing else. */
var APP_CACHE = "phh-app-v1";
var WAIT_MS = 8000;
var wasUpdate = false;
function appKey(){ return self.registration.scope; }
function isAppPage(url){
  try{
    var u = new URL(url), sc = new URL(self.registration.scope);
    if(u.origin !== sc.origin) return false;
    return u.pathname === sc.pathname || u.pathname === sc.pathname + "index.html";
  }catch(x){ return false; }
}
function keep(res){
  if(!res || !res.ok || res.type === "opaqueredirect") return;
  var ct = res.headers.get("content-type") || "";
  if(ct.indexOf("text/html") < 0) return;
  return caches.open(APP_CACHE).then(function(c){ return c.put(appKey(), res); }).catch(function(){});
}
self.addEventListener("install", function(e){
  wasUpdate = !!self.registration.active;
  self.skipWaiting();
  /* Keep a first copy straight away. Never blocks or fails the install (no signal = try again on the next visit). */
  e.waitUntil(fetch(appKey(), { cache: "no-store", credentials: "same-origin" }).then(keep).catch(function(){}));
});
/* When a new version of this file takes over, reload every open Clean Check page so phones get the latest pages
   (an iPhone Home Screen app can otherwise keep an old page open for a long time). Checklist progress is saved on the phone.
   Not on a phone's very first install (nothing old to replace), so nobody's page jumps the first time. */
self.addEventListener("activate", function(e){
  e.waitUntil(caches.keys().then(function(ks){
    return Promise.all(ks.filter(function(k){ return k.indexOf("phh-app-") === 0 && k !== APP_CACHE; }).map(function(k){ return caches.delete(k); }));
  }).catch(function(){}).then(function(){ return self.clients.claim(); }).then(function(){
    if(!wasUpdate) return;
    return self.clients.matchAll({ type: "window" }).then(function(list){
      list.forEach(function(c){ try{ if("navigate" in c) c.navigate(c.url).catch(function(){}); }catch(x){} });
    });
  }));
});
/* The app page: fresh from the network, the phone's copy only when the network fails or is too slow. */
self.addEventListener("fetch", function(e){
  var r = e.request;
  if(r.method !== "GET" || r.mode !== "navigate" || !isAppPage(r.url)) return;
  e.respondWith(new Promise(function(resolve){
    var settled = false;
    function fromPhone(){
      return caches.open(APP_CACHE).then(function(c){ return c.match(appKey()); }).catch(function(){ return null; });
    }
    var net = fetch(r).then(function(res){
      if(res && res.ok){ var copy = res.clone(); keep(copy); }
      if(!settled){ settled = true; resolve(res); }
      return res;
    }).catch(function(err){
      if(settled) return;
      fromPhone().then(function(c){ if(settled) return; settled = true; resolve(c || Response.error()); });
    });
    setTimeout(function(){
      if(settled) return;
      fromPhone().then(function(c){ if(c && !settled){ settled = true; resolve(c); } });
    }, WAIT_MS);
    e.waitUntil(net.catch(function(){}));
  }));
});

self.addEventListener("push", function(e){
  var d = {};
  try{ d = e.data ? e.data.json() : {}; }catch(x){ d = { body: e.data ? e.data.text() : "" }; }
  var url = new URL(d.url || "./", self.registration.scope).href;
  e.waitUntil(self.registration.showNotification(d.title || "Professional Holiday Homes", {
    body: d.body || "",
    icon: "icon-192.png",
    badge: "icon-192.png",
    tag: d.tag || undefined,
    data: { url: url }
  }));
});

self.addEventListener("notificationclick", function(e){
  e.notification.close();
  var url = (e.notification.data && e.notification.data.url) || self.registration.scope;
  e.waitUntil(
    caches.open("phh-nav").then(function(c){ return c.put("pending-nav", new Response(JSON.stringify({ url: url, at: Date.now() }))); }).catch(function(){})
      .then(function(){ return self.clients.matchAll({ type: "window", includeUncontrolled: true }); })
      .then(function(list){
        for(var i = 0; i < list.length; i++){
          var c = list[i];
          if(c.url.indexOf(self.registration.scope) === 0){
            try{ c.postMessage({ phhNav: url }); }catch(x){}
            return c.focus().catch(function(){});
          }
        }
        return self.clients.openWindow(url);
      })
  );
});
