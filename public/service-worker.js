const CACHE_NAME = "d50-app-shell-v64";
const APP_SHELL = [
  "/",
  "/index.html",
  "/style.css",
  "/group-subscription.css",
  "/script.js",
  "/legal/legal.css",
  "/legal/terms.html",
  "/legal/privacy.html",
  "/legal/cookies.html",
  "/legal/affiliate.html",
  "/legal/contact.html",
  "/legal/contact.js",
  "/pwa.js",
  "/manifest.webmanifest",
  "/icons/d50-icon-180.png",
  "/icons/d50-icon-192.png",
  "/icons/d50-icon-512.png",
  "/icons/d50-icon-maskable-192.png",
  "/icons/d50-icon-maskable-512.png"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)),
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith("d50-app-shell-") && key !== CACHE_NAME)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith("/api/") || url.pathname === "/verify-email")
    return;
  // Audio is streamed only by the active player. Never cache or fetch audio
  // on behalf of app-shell resources or upcoming queue entries.
  if (
    request.destination === "audio" ||
    /\.(mp3|wav|m4a|aac|ogg|flac)(?:$|\?)/i.test(url.pathname)
  )
    return;

  const isNavigation = request.mode === "navigate";
  const shellAsset = APP_SHELL.includes(url.pathname);
  if (!isNavigation && !shellAsset) return;
  event.respondWith((async()=>{
    const cache = await caches.open(CACHE_NAME);
    try {
      const response = await fetch(request);
      if(response.ok && response.type==="basic" && shellAsset && !isNavigation) {
        await cache.put(request,response.clone()).catch(()=>{});
      }
      return response;
    } catch {
      const fallback = await cache.match(request) ||
        (isNavigation ? await cache.match(url.pathname) || await cache.match("/index.html") :
          await cache.match(url.pathname));
      return fallback || Response.error();
    }
  })());
});
