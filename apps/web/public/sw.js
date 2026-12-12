// Service worker: lets the app itself open without a network (the DATA comes from IndexedDB).
// Network first, cache as a fallback, so nobody is ever stuck on an old version while online.
const CACHE = "relay-v1";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((n) => n !== CACHE).map((n) => caches.delete(n))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  // Never cache the API: it's private data, and IndexedDB already handles it properly.
  if (
    request.method !== "GET" ||
    url.origin !== location.origin ||
    /^\/(api|ws)\b/.test(url.pathname)
  ) {
    return;
  }
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          event.waitUntil(caches.open(CACHE).then((cache) => cache.put(request, copy)));
        }
        return response;
      })
      .catch(async () => (await caches.match(request)) ?? Response.error()),
  );
});
