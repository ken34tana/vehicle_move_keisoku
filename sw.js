// Service Worker：オフラインでも起動できるように、アプリのファイル一式を端末にしまっておく。
// 版を上げる（VERSION を変える）と、この sw.js の中身が変わるので iPhone が新しい版に気づき、
//   1) 新しい版のファイルを HTTP キャッシュを使わずに取り込む（古いファイルが混ざらない）
//   2) すぐに新しい版へ切り替え（skipWaiting）、古い版のしまい場所を消す
//   3) 画面側が切り替わりを検知して読み込み直す（js/app.js）
const VERSION = '0.2.0';
const CACHE = 'vmk-' + VERSION;
const FILES = [
  './',
  './index.html',
  './css/app.css',
  './js/version.js',
  './js/calc.js',
  './js/csv.js',
  './js/launch.js',
  './js/track.js',
  './js/map.js',
  './js/waves.js',
  './js/history.js',
  './js/db.js',
  './js/sensors.js',
  './js/recorder.js',
  './js/app.js',
  './manifest.webmanifest',
  './icons/icon-180.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      await Promise.all(
        FILES.map(async (f) => {
          const res = await fetch(f, { cache: 'reload' });
          if (!res.ok) throw new Error('取り込み失敗: ' + f);
          await cache.put(f, res);
        }),
      );
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    (async () => {
      for (const k of await caches.keys()) {
        if (k.startsWith('vmk-') && k !== CACHE) await caches.delete(k);
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      if (req.mode === 'navigate') {
        const hit = await cache.match('./index.html');
        if (hit) return hit;
      }
      const hit = await cache.match(req, { ignoreSearch: true });
      if (hit) return hit;
      return fetch(req);
    })(),
  );
});

self.addEventListener('message', (e) => {
  if (e.data === 'version' && e.source) e.source.postMessage({ type: 'version', version: VERSION });
});
