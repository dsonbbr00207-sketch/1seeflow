const CACHE_NAME = 'seeflow-offline-v2';
const CORE_ASSETS = [
  '/',
  '/corpus.json'
];

// 去除 Cloudflare Pages 重定向标记，避免浏览器报 "Response served by service worker has redirections"
async function toCleanResponse(res) {
  if (!res) return null;
  if (!res.redirected) return res;
  const buf = await res.clone().arrayBuffer();
  return new Response(buf, {
    status: res.status,
    statusText: res.statusText,
    headers: new Headers(res.headers)
  });
}

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return Promise.allSettled(
        CORE_ASSETS.map((url) =>
          fetch(new Request(url, { cache: 'reload' }))
            .then(async (res) => {
              if (!res || !res.ok) return null;
              const clean = await toCleanResponse(res);
              return clean ? cache.put(url, clean) : null;
            })
            .catch(() => null)
        )
      );
    })
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k !== CACHE_NAME)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // 所有后端接口（登录、云同步、翻译、Club）永远直连网络，绝不缓存
  if (url.pathname.startsWith('/api/')) return;

  // 1. 主页面（HTML）：统一走 '/'（避免 Cloudflare Pages 对 /index.html 返回 308 重定向）
  const isNav = req.mode === 'navigate' || url.pathname === '/' || url.pathname === '/index.html';
  if (isNav) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match('/');

        const bgUpdate = fetch(new Request('/', { cache: 'no-cache' }))
          .then(async (res) => {
            if (res && res.ok) {
              const clean = await toCleanResponse(res);
              if (clean) {
                await cache.put('/', clean.clone());
                return clean;
              }
            }
            return null;
          })
          .catch(() => null);

        if (cached && !cached.redirected) {
          event.waitUntil(bgUpdate);
          return cached;
        }

        const fresh = await bgUpdate;
        if (fresh) return fresh;
        if (cached) return (await toCleanResponse(cached)) || new Response('Offline', { status: 503 });
        return new Response('Offline', { status: 503 });
      })
    );
    return;
  }

  // 2. 静态资源（corpus.json、dict.json 等）：缓存优先，未命中再联网并写入缓存
  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      const cached = await cache.match(req, { ignoreSearch: false });
      if (cached && !cached.redirected) return cached;
      try {
        const res = await fetch(req);
        if (res && res.ok) {
          const clean = await toCleanResponse(res);
          if (clean) {
            await cache.put(req, clean.clone());
            return clean;
          }
        }
        return res;
      } catch (e) {
        return new Response('', { status: 504 });
      }
    })
  );
});