// Service worker: app offline beschikbaar maken + "cross-origin isolation" aanzetten.
// Dat laatste (COOP/COEP-headers) laat het rekenmodel meerdere processorkernen gebruiken,
// wat GitHub Pages zelf niet kan instellen.
const CACHE = 'gespreksopname-v4';
const SHELL = ['./', 'index.html', 'styles.css', 'manifest.webmanifest', 'icons/icon.svg',
  'js/app.js', 'js/store.js', 'js/recorder.js', 'js/export.js', 'js/transcriber.js', 'js/transcribe-worker.js',
  'js/review.js', 'js/trim.js', 'js/diarize.js', 'js/testbench.js'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('gespreksopname-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

function isolate(res) {
  if (!res || res.status === 0 || res.type === 'opaque') return res;
  const h = new Headers(res.headers);
  h.set('Cross-Origin-Opener-Policy', 'same-origin');
  h.set('Cross-Origin-Embedder-Policy', 'require-corp');
  h.set('Cross-Origin-Resource-Policy', 'same-origin');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return; // modeldownloads gaan rechtstreeks
  const isVendor = url.pathname.includes('/vendor/');
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    if (isVendor) { // grote, onveranderlijke bestanden: eerst uit cache
      const hit = await cache.match(req);
      if (hit) return isolate(hit);
    }
    try {
      const res = await fetch(req);
      if (res.ok) cache.put(req, res.clone());
      return isolate(res);
    } catch (err) {
      const hit = await cache.match(req, { ignoreSearch: true });
      if (hit) return isolate(hit);
      throw err;
    }
  })());
});
