const CACHE_NAME = "illam-mobile-20261225_213507";
const ASSETS = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./build_info.js",
  "./manifest.webmanifest",
  "./emblem.jpg",
  "./om_favicon.png",
  "./illam_directory.db",
  "./vendor/sql-asm.js",
  "./vendor/jspdf.umd.min.js",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  const isDynamicUpdate =
    url.pathname.endsWith(".db") ||
    url.pathname.endsWith("build_info.js") ||
    url.pathname.endsWith("index.html") ||
    url.pathname.endsWith("app.js") ||
    url.pathname.endsWith("/");

  if (isDynamicUpdate) {
    // Network-first so members automatically receive updated fixed DB & app when online,
    // while seamlessly falling back to the cached offline copy when offline.
    event.respondWith(
      fetch(event.request)
        .then((resp) => {
          if (resp && resp.ok) {
            const copy = resp.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
          }
          return resp;
        })
        .catch(() => caches.match(event.request, { ignoreSearch: true }))
    );
    return;
  }

  event.respondWith(
    caches.match(event.request, { ignoreSearch: true }).then((cached) => cached || fetch(event.request))
  );
});
