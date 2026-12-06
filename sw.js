/* Cache photos on the device: thumbs + full images are immutable (unique names), so cache-first. */
const IMG = 'img-v1', SHELL = 'shell-v14', MAX_IMGS = 700;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== IMG && k !== SHELL) await caches.delete(k);
  await self.clients.claim();
})()));

async function trim(cache) {
  const keys = await cache.keys();
  if (keys.length > MAX_IMGS) await Promise.all(keys.slice(0, keys.length - MAX_IMGS + 60).map(k => cache.delete(k)));
}

self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  const path = url.pathname;

  if (/\/(thumbs|photos)\/[^/]+\.(jpe?g|png|webp|gif)$/i.test(path)) {            // images: cache first
    e.respondWith((async () => {
      const cache = await caches.open(IMG);
      const hit = await cache.match(req.url);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) { cache.put(req.url, res.clone()); trim(cache); }
      return res;
    })());
  } else if (/\/photos\/photos\.json$/.test(path)) {                                 // manifest: network, fall back offline
    e.respondWith(fetch(req, {cache: 'no-cache'}).then(r => { if (r.ok) caches.open(SHELL).then(c => c.put(req.url, r.clone())); return r; })
      .catch(() => caches.match(req.url)));
  } else if (/\/(index\.html|style\.css|app\.js)?$/.test(path) && !/\/s\//.test(path)) {   // shell: network, fall back offline
    e.respondWith(fetch(req, {cache: 'no-cache'}).then(r => { if (r.ok) caches.open(SHELL).then(c => c.put(req, r.clone())); return r; })
      .catch(() => caches.match(req, {ignoreSearch: false}).then(m => m || caches.match(req, {ignoreSearch: true}))));
  }
});
