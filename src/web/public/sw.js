/* Harness Remote service worker: caches the static shell only. API and auth responses are never stored. */
// The build fills both markers (vite-sw-precache.ts): a per-build cache name and the hashed route chunks.
const BUILD = /*BUILD*/ "dev";
const CACHE = "harness-shell-" + BUILD;
const SHELL = ["/", "/manifest.webmanifest", "/icon.svg", "/favicon.ico", "/favicon-32.png", "/icons/icon-192.png", "/icons/apple-touch-icon.png"];
const PRECACHE = /*PRECACHE*/ [];

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(SHELL);
    // Route chunks make every page open offline; one failed chunk must not block the update.
    await Promise.allSettled(PRECACHE.map(url => cache.add(url)));
    // A new build waits until the page asks to activate it, so updates are never a surprise reload.
  })());
});

// The page posts SKIP_WAITING when the person accepts the update bar.
self.addEventListener("message", event => {
  if (event.data?.type === "SKIP_WAITING") self.skipWaiting();
});

self.addEventListener("activate", event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/") || url.pathname.startsWith("/auth/")) return;
  if (request.mode === "navigate") {
    event.respondWith(fetch(request).catch(() => caches.match("/")));
    return;
  }
  const hashedAsset = url.pathname.startsWith("/assets/");
  if (hashedAsset || SHELL.includes(url.pathname)) {
    event.respondWith(caches.match(request).then(cached => cached ?? fetch(request).then(response => {
      if (response.ok) void caches.open(CACHE).then(cache => cache.put(request, response.clone()));
      return response;
    })));
  }
});

self.addEventListener("push", event => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { /* Malformed payloads fall back to a generic notice. */ }
  const title = typeof data.title === "string" ? data.title : "Harness Remote";
  event.waitUntil(self.registration.showNotification(title, {
    body: typeof data.body === "string" ? data.body : "",
    tag: typeof data.tag === "string" ? data.tag : undefined,
    icon: "/icon.svg",
    badge: "/icon.svg",
    data: { url: typeof data.url === "string" && data.url.startsWith("/") ? data.url : "/" },
  }));
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  const target = new URL(event.notification.data?.url ?? "/", self.location.origin).href;
  event.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(windows => {
    for (const client of windows) {
      if ("focus" in client) {
        if ("navigate" in client) void client.navigate(target);
        return client.focus();
      }
    }
    return self.clients.openWindow(target);
  }));
});
