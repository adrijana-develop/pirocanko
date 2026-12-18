// aplikacija (naši fajlovi): stale-while-revalidate, radi i offline.
// cene (data/): prvo mreža, a keš samo kad nema interneta, da ne vidiš jučerašnje cene.
const V = 'v3';
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const u = new URL(e.request.url), own = u.origin === location.origin && !u.pathname.includes('/data/');   // data/ = cene: prvo mreža
  e.respondWith(caches.open(V).then(async c => {
    const hit = await c.match(e.request);
    const net = fetch(e.request).then(r => { if (r.ok) c.put(e.request, r.clone()); return r; }).catch(() => hit);
    return own ? (hit || net) : net;
  }));
});
