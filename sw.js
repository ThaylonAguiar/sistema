/* Service worker do sistema: sempre busca a versão nova; usa o cache só sem internet.
   Também faz com que o service worker do catálogo (na raiz do site) não controle esta pasta. */
const V = "sistema-v14";
self.addEventListener("install", e => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", e => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin) return;
  e.respondWith((async () => {
    const c = await caches.open(V);
    try { const r = await fetch(e.request, { cache: "no-cache" }); if (r.ok) c.put(e.request, r.clone()); return r; }
    catch (err) { return (await c.match(e.request, { ignoreSearch: true })) || (await c.match("./index.html")) || Response.error(); }
  })());
});
