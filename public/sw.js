// The build stamps this file as well as index.html to trigger an update on release.
const revision = "__RELEASE_SHA__";
const scope = self.registration.scope;
const prefix = "west-lake:" + scope + ":";
const nameForBuild = prefix + revision;
const index = new URL("index.html", scope).href;

self.addEventListener("install", event => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if ((name.startsWith(prefix) && name !== nameForBuild) || name === "west-lake-v1") {
        await caches.delete(name);
      }
    }
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET" || !request.url.startsWith(scope) || request.headers.has("range")) return;
  const path = new URL(request.url).pathname.slice(new URL(scope).pathname.length);
  const documentRequest = request.mode === "navigate" && (path === "" || path === "index.html");
  if (!documentRequest && !/^(assets|models|textures)\//.test(path)) return;
  if (!/^[a-f0-9]{40}$/.test(revision)) return; // Unversioned local development.
  event.respondWith((async () => {
    const cache = await caches.open(nameForBuild).catch(() => null);
    const key = documentRequest ? index : request;
    if (!documentRequest && cache) {
      const hit = await cache.match(key);
      if (hit) return hit;
    }
    let response;
    try {
      response = await fetch(request, { cache: "no-cache" });
    } catch (error) {
      const fallback = cache && await cache.match(key);
      if (fallback) return fallback;
      throw error;
    }
    const html = response.headers.get("content-type")?.includes("text/html");
    if (cache && response.ok && !response.redirected && (documentRequest ? html : !html)) {
      await cache.put(key, response.clone()).catch(() => {});
    }
    return response;
  })());
});
