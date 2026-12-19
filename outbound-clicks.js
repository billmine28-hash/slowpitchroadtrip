/* Counts clicks on links that leave the site, as GoatCounter "events".
   Shows up in GoatCounter under Pages as  out/<site>  (filter: events).
   Records only the destination site and page path, never the visitor or the link's query string. */
(function () {
  function record(e) {
    var a = e.target && e.target.closest ? e.target.closest("a[href]") : null;
    if (!a) return;
    var url;
    try { url = new URL(a.href, location.href); } catch (err) { return; }
    if (url.protocol !== "http:" && url.protocol !== "https:") return;
    var host = url.hostname.replace(/^www\./, "");
    var here = location.hostname.replace(/^www\./, "");
    if (host === here || host === "slowpitchroadtrip.com" || host.endsWith(".slowpitchroadtrip.com")) return;
    if (!window.goatcounter || typeof window.goatcounter.count !== "function") return;
    window.goatcounter.count({
      path: "out/" + host,
      title: host + url.pathname,
      event: true
    });
  }
  document.addEventListener("click", record, true);
  document.addEventListener("auxclick", record, true);
})();
