try {
  importScripts("https://www.gstatic.com/firebasejs/10.8.0/firebase-app-compat.js");
  importScripts("https://www.gstatic.com/firebasejs/10.8.0/firebase-messaging-compat.js");
  firebase.initializeApp({
    apiKey: "AIzaSyA73dc8GmXaqCCNB80k0ZwBVsKcGOCU_Fg",
    authDomain: "speranta-bulboaca.firebaseapp.com",
    projectId: "speranta-bulboaca",
    storageBucket: "speranta-bulboaca.firebasestorage.app",
    messagingSenderId: "390792657659",
    appId: "1:390792657659:web:b65adcda9b096c9d5ece5e"
  });

  firebase.messaging().onBackgroundMessage((payload) => {
    // FCM displays notification payloads itself while the PWA is in the background.
    // Showing them again here creates duplicate notifications.
    if (payload.notification) return;
    const title = payload.data?.title || "Depozit Speranța";
    const body = payload.data?.body || "Ai o actualizare în lista de cumpărături.";
    const tab = payload.data?.tab || "cumparaturi";
    self.registration.showNotification(title, {
      body,
      icon: "/icons/icon-192.png",
      badge: "/icons/icon-192.png",
      tag: "depozit-speranta-lista",
      data: { url: `/?tab=${encodeURIComponent(tab)}` }
    });
  });
} catch {
  // Keep the offline shell working if the messaging SDK cannot load.
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetUrl = event.notification.data?.url || "/?tab=cumparaturi";
  event.waitUntil(
    clients.matchAll({ type: "window", includeUncontrolled: true }).then((windowClients) => {
      const existing = windowClients.find((client) => new URL(client.url).origin === self.location.origin);
      if (existing) return existing.navigate(targetUrl).then(() => existing.focus());
      return clients.openWindow ? clients.openWindow(targetUrl) : undefined;
    })
  );
});

const CACHE_NAME = "depozit-speranta-v7";
const STATIC_ASSETS = [
  "/",
  "/index.html",
  "/offline.html",
  "/manifest.json",
  "/app.js",
  "/vendor/capacitor.js",
  "/vendor/capacitor-push-notifications.js",
  "/firebase-config.js",
  "/invoice-parser.js",
  "/images/speranta-logo.jpg",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-maskable-512.png",
  "/icons/apple-touch-icon.png"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(STATIC_ASSETS)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) return;

  event.respondWith(
    (async () => {
      try {
        const res = await fetch(req);
        if (res && res.status === 200) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
        }
        return res;
      } catch {
        if (req.mode === "navigate") {
          return (await caches.match("/offline.html")) || (await caches.match("/index.html"));
        }
        const cached = await caches.match(req);
        if (cached) return cached;
        return new Response("Offline", { status: 503, statusText: "Offline" });
      }
    })()
  );
});
