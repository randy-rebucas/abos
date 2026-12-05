/*
 * ABOS service worker (ADR-023): lets the POS sell page open without a connection.
 *   - navigations to /pos/sell: network first, falling back to the last copy of the page
 *   - /_next/static/*: cache first (file names change with every build)
 * API responses are never cached here: the offline pack lives in IndexedDB.
 * The sell page also sends the URLs of the scripts and styles it loaded, so they are cached even
 * when they were fetched before this worker took control.
 */
const VERSION = 'abos-pos-v1';
const PAGES = `${VERSION}-pages`;
const STATIC = `${VERSION}-static`;
const SELL = '/pos/sell';

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k)));
      await self.clients.claim();
    })(),
  );
});

function isSellPage(url) {
  return url.origin === self.location.origin && (url.pathname === SELL || url.pathname === `${SELL}/`);
}

function isStatic(url) {
  return url.origin === self.location.origin && url.pathname.startsWith('/_next/static/');
}

async function sellPage(request) {
  const cache = await caches.open(PAGES);
  try {
    const res = await fetch(request);
    if (res.ok && res.type === 'basic') await cache.put(SELL, res.clone());
    return res;
  } catch (e) {
    const cached = await cache.match(SELL);
    if (cached) return cached;
    throw e;
  }
}

async function staticAsset(request) {
  const cache = await caches.open(STATIC);
  const cached = await cache.match(request);
  if (cached) return cached;
  const res = await fetch(request);
  if (res.ok && res.type === 'basic') await cache.put(request, res.clone());
  return res;
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.pathname.startsWith('/api/')) return;
  if (request.mode === 'navigate' && isSellPage(url)) {
    event.respondWith(sellPage(request));
  } else if (isStatic(url)) {
    event.respondWith(staticAsset(request));
  }
});

self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || data.type !== 'cache-sell-page' || !Array.isArray(data.assets)) return;
  event.waitUntil(
    (async () => {
      const statics = await caches.open(STATIC);
      for (const href of data.assets) {
        if (typeof href !== 'string') continue;
        const url = new URL(href, self.location.origin);
        if (!isStatic(url) || (await statics.match(url.href))) continue;
        try {
          const res = await fetch(url.href);
          if (res.ok) await statics.put(url.href, res);
        } catch {
          // Offline right now; the next visit tries again.
        }
      }
      const pages = await caches.open(PAGES);
      if (!(await pages.match(SELL))) {
        try {
          const res = await fetch(SELL, { credentials: 'same-origin' });
          if (res.ok) await pages.put(SELL, res);
        } catch {
          // As above.
        }
      }
    })(),
  );
});
