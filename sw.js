const CACHE_NAME = 'seeflow-offline-v1';
const CORE_ASSETS = [
  './',
  './index.html',
  './corpus.json'
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return Promise.allSettled(
        CORE_ASSETS.map((url) =>
          fetch(new Request(url, { cache: 'reload' }))
            .then((res) => (res.ok ? cache.put(url, res) : null))
            .catch(() => null)
        )
      );
    })
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => k !== CACHE_NAME)
          .map((k) => caches.delete(k))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // 所有后端接口（登录、云同步、翻译、Club）永远直连网络，绝不缓存
  if (url.pathname.startsWith('/api/')) return;

  // 1. 主页面（HTML）：本地缓存秒开 + 后台静默拉取新版
  const isNav = req.mode === 'navigate' || url.pathname === '/' || url.pathname === '/index.html';
  if (isNav) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = (await cache.match('./index.html')) || (await cache.match('./'));

        const bgUpdate = fetch(new Request('./index.html', { cache: 'no-cache' }))
          .then((res) => {
            if (res && res.ok) {
              cache.put('./index.html', res.clone());
              cache.put('./', res.clone());
            }
            return res;
          })
          .catch(() => null);

        if (cached) {
          event.waitUntil(bgUpdate);
          return cached;
        }

        const fresh = await bgUpdate;
        return fresh || new Response('Offline', { status: 503 });
      })
    );
    return;
  }

  // 2. 静态资源（corpus.json、dict.json 等）：缓存优先，未命中再联网并写入缓存
  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      const cached = await cache.match(req, { ignoreSearch: false });
      if (cached) return cached;
      try {
        const res = await fetch(req);
        if (res && res.ok) {
          cache.put(req, res.clone());
        }
        return res;
      } catch (e) {
        return new Response('', { status: 504 });
      }
    })
  );
});