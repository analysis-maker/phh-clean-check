/* FixCheck staging API base. Default slug is fixcheck-api-staging.
   ?api= may switch only between fixcheck-api-staging and fixcheck-api. */
(function(){
  var ALLOWED = { "fixcheck-api-staging": true, "fixcheck-api": true };
  var slug = "fixcheck-api-staging";
  try {
    var q = new URLSearchParams(location.search).get("api");
    if (q && ALLOWED[q]) slug = q;
  } catch (e) {}
  window.PHH_FIXCHECK_SLUG = slug;
  window.PHH_FIXCHECK_API = "https://rxhpnowszmetjxbwylil.supabase.co/functions/v1/" + slug;
})();
