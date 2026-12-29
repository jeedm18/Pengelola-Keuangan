const CACHE = "trackly-app-shell-v19";
const ASSETS = ["./", "./index.html", "./styles.css", "./app.js", "./manifest.json", "./icon.svg", "./apple-touch-icon.png", "./icon-192.png", "./icon-512.png"];
self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE).then(async cache => {
    await Promise.all(ASSETS.map(async asset => {
      const cacheKey = new URL(asset, self.registration.scope);
      const freshUrl = new URL(cacheKey);
      // Avoid copying stale assets from a previously active service worker.
      freshUrl.searchParams.set("cache-version", CACHE);
      const response = await fetch(freshUrl, { cache: "reload" });
      if (!response.ok) throw new Error(`App asset failed to load: ${asset}`);
      await cache.put(cacheKey.href, response);
    }));
  }));
  self.skipWaiting();
});
self.addEventListener("activate", event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key)))));
  self.clients.claim();
});
self.addEventListener("fetch", event => {
  if (event.request.method !== "GET") return;
  event.respondWith(caches.match(event.request).then(cached => cached || fetch(event.request).then(response => {
    if (new URL(event.request.url).origin === self.location.origin) {
      const copy = response.clone();
      caches.open(CACHE).then(cache => cache.put(event.request, copy));
    }
    return response;
  })));
});
