// Makes AudioFlow work offline: keeps a copy of the app on the phone.
// App files: the newest version is fetched when there is internet, the saved copy is used when there isn't.
// Library files (vendor/ and the speech engine from jsDelivr): saved once and reused.
const SHELL = 'audioflow-shell-v1';
const LIBS = 'audioflow-libs-v1';
const FILES = [
  './',
  'index.html',
  'app.css',
  'app.js',
  'db.js',
  'drive.js',
  'config.js',
  'exporters.js',
  'audio-utils.js',
  'encoder-worker.js',
  'recorder-worklet.js',
  'transcribe-worker.js',
  'manifest.webmanifest',
  'icon-192.png',
  'icon-512.png',
  'apple-touch-icon.png',
  'vendor/lamejs.js',
];
// Speech-to-text engine from jsDelivr (fixed versions, so a saved copy never goes out of date).
const CDN = 'https://cdn.jsdelivr.net/npm/';

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('audioflow-') && k !== SHELL && k !== LIBS).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

function timeout(ms) {
  return new Promise((_, reject) => setTimeout(() => reject(new Error('slow')), ms));
}

async function networkFirst(req) {
  const cache = await caches.open(SHELL);
  try {
    const res = await Promise.race([fetch(req, { cache: 'no-cache' }), timeout(4000)]);
    if (res.ok) cache.put(req, res.clone());
    return res;
  } catch {
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) return hit;
    if (req.mode === 'navigate') return cache.match('index.html');
    throw new Error('offline');
  }
}

async function cacheFirst(req) {
  const cache = await caches.open(LIBS);
  const hit = (await cache.match(req)) || (await caches.match(req));
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) cache.put(req, res.clone());
  return res;
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET') return;
  if (req.url.startsWith(CDN)) return e.respondWith(cacheFirst(req));
  if (url.origin !== location.origin) return; // Google, model downloads: not touched here
  if (!url.pathname.startsWith(new URL('./', self.registration.scope).pathname)) return;
  if (url.pathname.includes('/vendor/')) e.respondWith(cacheFirst(req));
  else e.respondWith(networkFirst(req));
});
