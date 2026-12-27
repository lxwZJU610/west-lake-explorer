// One complete HTML/JS/CSS shell per revision. The previous worker owns its
// open tabs until they close. Do not force a takeover mid-navigation.
const revision = "__RELEASE_SHA__";
const shell = /* shell-manifest */ {};
const scope = self.registration.scope;
const prefix = "west-lake:" + scope + ":";
const nameForBuild = prefix + "shell2:" + revision;
const stamped = /^[a-f0-9]{40}$/.test(revision);
const absolute = path => new URL(path, scope).href;
const verified = path => new Request(absolute(path), {
  integrity: shell[path], cache: "no-store", redirect: "error", credentials: "same-origin"
});

self.addEventListener("install", event => {
  if (!stamped) return;
  event.waitUntil((async () => {
    if (!shell["index.html"] || !shell["favicon.svg"]) throw Error("Missing release manifest");
    const cache = await caches.open(nameForBuild);
    // addAll commits only when every resource passes HTTP and integrity checks.
    await cache.addAll(Object.keys(shell).map(verified));
  })());
});

self.addEventListener("activate", event => {
  if (!stamped) return;
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith(prefix) && name !== nameForBuild) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (!stamped || request.method !== "GET" || !request.url.startsWith(scope) || request.headers.has("range")) return;
  const path = new URL(request.url).pathname.slice(new URL(scope).pathname.length);
  const documentRequest = request.mode === "navigate" && (path === "" || path === "index.html");
  const key = documentRequest ? "index.html" : path;
  const pinned = Object.hasOwn(shell, key);
  if (!pinned && !/^(assets|models|textures)\//.test(path)) return;
  event.respondWith((async () => {
    const cache = await caches.open(nameForBuild).catch(() => null);
    if (!pinned && /^assets\/.*\.(js|css)$/i.test(path)) {
      return new Response("Unknown release asset", {status:409});
    }
    const url = pinned ? absolute(key) : request;
    const hit = cache && await cache.match(url);
    if (hit) return hit;
    try {
      const response = await fetch(pinned ? verified(key) : request, {cache:"no-store"});
      if (!response.ok || response.redirected ||
          (!documentRequest && response.headers.get("content-type")?.includes("text/html"))) {
        return new Response("Resource unavailable", {status:503});
      }
      if (cache) await cache.put(url, response.clone()).catch(() => {});
      return response;
    } catch {
      if (!documentRequest) return new Response("Resource unavailable", {status:503});
      return new Response('<meta charset="utf-8"><p role="alert">此版本缓存不完整，请联网后重试。</p><button onclick="location.reload()">重试</button>',
        {status:503,headers:{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store"}});
    }
  })());
});
