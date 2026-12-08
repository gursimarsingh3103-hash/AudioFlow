// Makes AudioFlow work offline: keeps a copy of the app on the phone.
// The app opens from that copy (fast, works without internet). When a new version is published,
// the phone downloads it in the background and the app shows "Update available, Reload".
//
// BUILD changes automatically whenever an app file changes: run `cd phone && npm run stamp`
// after editing docs/app (the tests remind you if you forget).
const VERSION = '0.2.0';
const BUILD = 'fd216def21';
const SHELL = `audioflow-shell-${VERSION}-${BUILD}`;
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
  'docx.js',
  'summarizer.js',
  'audio-utils.js',
  'encoder-worker.js',
  'recorder-worklet.js',
  'transcribe-worker.js',
  'captions-worker.js',
  'summarize-worker.js',
  'manifest.webmanifest',
  'icon-192.png',
  'icon-512.png',
  'apple-touch-icon.png',
  'vendor/lamejs.js',
];
// Speech and summary engine from jsDelivr (fixed versions, so a saved copy never goes out of date).
const CDN = 'https://cdn.jsdelivr.net/npm/';

self.addEventListener('install', (e) => {
  // The very first install takes over at once; later versions wait until the person taps "Reload".
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))));
  if (!self.registration.active) self.skipWaiting();
});

self.addEventListener('message', (e) => {
  if (e.data === 'skip-waiting') self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('audioflow-') && k !== SHELL && k !== LIBS).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

async function fromShell(req) {
  const cache = await caches.open(SHELL);
  const hit = await cache.match(req, { ignoreSearch: true });
  if (hit) return hit;
  if (req.mode === 'navigate') {
    const index = await cache.match('index.html');
    if (index) return index;
  }
  return fetch(req);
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
  else e.respondWith(fromShell(req));
});
