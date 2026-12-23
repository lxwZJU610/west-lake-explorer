/**
 * Service worker: cache the app shell so a second visit starts instantly.
 *
 * WHY
 * ---
 * This scene ships ~1.5 MB of JavaScript plus its textures. On a cold load the browser
 * spends most of the time downloading and parsing that, and the world build then runs on
 * top of it. The user hit the boot watchdog on a slow machine, so the download half of the
 * problem needs fixing too: once the shell is cached, a repeat visit skips the network
 * entirely and goes straight to building the world.
 *
 * STRATEGY
 * --------
 *   * Precache the HTML, the two JS bundles and the leaf textures on install.
 *   * Cache-first for those immutable, hashed assets (their names change on every build,
 *     so a cached entry is by definition still correct).
 *   * Network-first for the HTML document, falling back to cache — that way a new build
 *     with new hashed asset names is picked up immediately instead of being shadowed by
 *     a stale shell.
 *   * Everything else (there is nothing else today) passes straight through.
 *
 * The cache version is bumped whenever the precache list changes shape, and old caches are
 * deleted on activate so a stale copy can never accumulate.
 */

const CACHE = "west-lake-v1";

/** Files fetched at install. Hashed names are injected by the build step. */
const PRECACHE = [
  "./",
  "./index.html",
  "./textures/foliage/leaf-color.jpg",
  "./textures/foliage/leaf-normal.jpg",
  "./textures/foliage/leaf-opacity.jpg",
  "./textures/foliage/leaf-roughness.jpg",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      // `addAll` fails the whole install if any single entry 404s, which would silently
      // disable offline caching entirely. Add them individually so one missing file does
      // not take the rest down.
      await Promise.all(
        PRECACHE.map((url) => cache.add(url).catch(() => undefined))
      );
      await self.skipWaiting();
    })()
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(names.filter((n) => n !== CACHE).map((n) => caches.delete(n)));
      await self.clients.claim();
    })()
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // The document: network first so a new build is never hidden behind a stale shell.
  const isDocument =
    req.mode === "navigate" ||
    (req.headers.get("accept") || "").includes("text/html");
  if (isDocument) {
    event.respondWith(
      (async () => {
        try {
          const fresh = await fetch(req);
          const cache = await caches.open(CACHE);
          cache.put("./index.html", fresh.clone()).catch(() => undefined);
          return fresh;
        } catch {
          const cached = await caches.match("./index.html");
          return cached || Response.error();
        }
      })()
    );
    return;
  }

  // Hashed assets and textures: cache first — a hit is always the right file.
  event.respondWith(
    (async () => {
      const cached = await caches.match(req);
      if (cached) return cached;
      try {
        const fresh = await fetch(req);
        if (fresh.ok) {
          const cache = await caches.open(CACHE);
          cache.put(req, fresh.clone()).catch(() => undefined);
        }
        return fresh;
      } catch {
        return Response.error();
      }
    })()
  );
});
