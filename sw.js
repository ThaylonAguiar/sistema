/* Service worker do sistema: sempre busca a versão nova; usa o cache só sem internet.
   Também faz com que o service worker do catálogo (na raiz do site) não controle esta pasta. */
const V = "sistema-v45";
// guarda o necessário para abrir sem internet já na instalação
self.addEventListener("install", e => { self.skipWaiting(); e.waitUntil(caches.open(V).then(c => c.addAll(["./", "./index.html", "./lib/supabase.js?v=2.121.0", "./manifest.webmanifest"]))); });
// apaga só os caches antigos DESTE sistema (o catálogo usa o mesmo endereço)
self.addEventListener("activate", e => e.waitUntil(caches.keys().then(L => Promise.all(L.filter(k => k.startsWith("sistema-v") && k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener("fetch", e => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin) return;
  e.respondWith((async () => {
    const c = await caches.open(V);
    try { const r = await fetch(e.request, { cache: "no-cache" }); if (r.ok) c.put(e.request, r.clone()); return r; }
    catch (err) { return (await c.match(e.request, { ignoreSearch: true })) || (e.request.mode === "navigate" && await c.match("./index.html")) || Response.error(); }
  })());
});
