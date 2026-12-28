/* Harness Remote service worker: caches the static shell only. API and auth responses are never stored. */
// The build fills both markers (vite-sw-precache.ts): a per-build cache name and the hashed route chunks.
const BUILD = /*BUILD*/ "dev";
const CACHE = "harness-shell-" + BUILD;
// Fonts are stable public URLs (not content-hashed), so the worker caches them with the shell for offline text rendering.
const FONTS = [
  "/fonts/instrument-sans-latin-wght-normal.woff2",
  "/fonts/instrument-sans-latin-ext-wght-normal.woff2",
  "/fonts/fraunces-latin-wght-normal.woff2",
  "/fonts/fraunces-latin-ext-wght-normal.woff2",
  "/fonts/fraunces-latin-wght-italic.woff2",
  "/fonts/jetbrains-mono-latin-wght-normal.woff2",
  "/fonts/jetbrains-mono-latin-ext-wght-normal.woff2",
];
const SHELL = ["/", "/theme-init.js", "/manifest.webmanifest", "/icon.svg", "/favicon.ico", "/favicon-32.png", "/icons/icon-192.png", "/icons/apple-touch-icon.png", ...FONTS];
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

// A push may carry one pending approval; only well-formed ids reach the API from a button.
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PERMISSION_ID = /^[a-zA-Z0-9_-]{1,120}$/;
// Android can show notification buttons on the lock screen, where anyone holding the phone can tap them. So only
// "Recusar" answers from the notification; allowing opens the session, and opening the app asks to unlock first.
// "Permitir uma vez" and "Permitir sempre" stay on the approval card in the app.
const APPROVAL_ACTIONS = [{ action: "open", title: "Abrir para permitir" }, { action: "reject", title: "Recusar" }];
const ANSWERED = { reject: "Autorização recusada" };

function approvalTarget(data) {
  const permission = data && data.kind === "approval" ? data.permission : undefined;
  return permission && typeof permission.sessionId === "string" && SESSION_ID.test(permission.sessionId) &&
    typeof permission.id === "string" && PERMISSION_ID.test(permission.id)
    ? { sessionId: permission.sessionId, id: permission.id } : undefined;
}

self.addEventListener("push", event => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { /* Malformed payloads fall back to a generic notice. */ }
  const title = typeof data.title === "string" ? data.title : "Harness Remote";
  const permission = approvalTarget(data);
  const body = typeof data.body === "string" ? data.body : "";
  event.waitUntil(self.registration.showNotification(title, {
    body,
    tag: typeof data.tag === "string" ? data.tag : undefined,
    icon: "/icons/icon-192.png",
    badge: "/icon.svg",
    ...(permission ? { actions: APPROVAL_ACTIONS, requireInteraction: true } : {}),
    data: { url: typeof data.url === "string" && data.url.startsWith("/") && !data.url.startsWith("//") ? data.url : "/", permission, body },
  }));
});

function openTarget(url) {
  const target = new URL(url ?? "/", self.location.origin).href;
  return self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(windows => {
    for (const client of windows) {
      if ("focus" in client) {
        if ("navigate" in client) void client.navigate(target);
        return client.focus();
      }
    }
    return self.clients.openWindow(target);
  });
}

/** Answers through the same authenticated API as the approval card; any failure opens the session instead. */
async function answerApproval(data, reply) {
  const permission = approvalTarget({ kind: "approval", permission: data.permission });
  if (!permission) return openTarget(data.url);
  try {
    const response = await fetch(`/api/sessions/${permission.sessionId}/permissions/${encodeURIComponent(permission.id)}`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reply }),
      // An auth proxy that bounces to a sign-in page must not read as an answered approval.
      redirect: "manual",
    });
    if (!response.ok) return openTarget(data.url);
    // Its own tag: a newer approval for the same session must never be replaced by this receipt.
    return self.registration.showNotification(ANSWERED[reply], {
      body: typeof data.body === "string" ? data.body : "",
      tag: `answered-${permission.sessionId}`,
      icon: "/icons/icon-192.png",
      badge: "/icon.svg",
      data: { url: data.url },
    });
  } catch {
    return openTarget(data.url);
  }
}

self.addEventListener("notificationclick", event => {
  event.notification.close();
  const data = event.notification.data ?? {};
  if (event.action === "reject") {
    event.waitUntil(answerApproval(data, event.action));
    return;
  }
  event.waitUntil(openTarget(data.url));
});
