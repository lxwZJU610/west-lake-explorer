// Minimal static file server for the built site.
// Used to verify the production build in a real browser without invoking
// Vite's CLI (whose config loader spawns a child process with piped stdio,
// which the Windows sandbox blocks with EPERM).
import http from "node:http";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// `node tools/serve-dist.mjs [port] [root]` — the optional root lets the
// harnesses serve an alternative build (e.g. a copy with the CSS stripped, to
// prove the inline critical CSS keeps the page from rendering unstyled).
const PORT = Number(process.argv[2] || 4173);
const ROOT = process.argv[3]
  ? path.resolve(process.argv[3])
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "dist");

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

const server = http.createServer((req, res) => {
  let urlPath = decodeURIComponent((req.url || "/").split("?")[0]);
  if (urlPath === "/") urlPath = "/index.html";

  // Keep every resolved path inside dist.
  const target = path.resolve(ROOT, "." + urlPath);
  if (!target.startsWith(ROOT)) {
    res.writeHead(403).end("Forbidden");
    return;
  }

  fs.readFile(target, (err, data) => {
    if (err) {
      // SPA fallback.
      fs.readFile(path.join(ROOT, "index.html"), (e2, html) => {
        if (e2) {
          res.writeHead(404).end("Not found");
          return;
        }
        res.writeHead(200, { "Content-Type": TYPES[".html"] }).end(html);
      });
      return;
    }
    const ext = path.extname(target).toLowerCase();
    res.writeHead(200, {
      "Content-Type": TYPES[ext] || "application/octet-stream",
      "Cache-Control": "no-store",
      // Not strictly required by this app, but keeps the door open for
      // features that need it and mirrors the dev server's behaviour.
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "credentialless",
    });
    res.end(data);
  });
});

// Bind to ALL interfaces so a phone on the same Wi-Fi can reach the scene.
//
// The dev workflow only ever needed loopback, but "open it on my phone" needs a LAN
// address. 0.0.0.0 makes the server reachable at http://<your-lan-ip>:<port>; loopback
// still works too.
server.listen(PORT, "0.0.0.0", () => {
  console.log(`serving ${ROOT} at http://127.0.0.1:${PORT}`);
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === "IPv4" && !net.internal) {
        console.log(`  LAN: http://${net.address}:${PORT}`);
      }
    }
  }
});
