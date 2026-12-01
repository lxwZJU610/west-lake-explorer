// Scene diagnostic: walks the live scene graph over CDP and reports triangle
// counts, draw calls and instance counts per top-level group, so performance
// work targets the real hot spots instead of guessing.
import fs from "node:fs";

const CDP = process.argv[2] || "http://127.0.0.1:9333";
const URL_TO_OPEN = process.argv[3] || "http://127.0.0.1:4173/";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Cdp {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map(); this.handlers = new Map();
    ws.addEventListener("message", (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id !== undefined && this.pending.has(m.id)) {
        const { resolve, reject } = this.pending.get(m.id);
        this.pending.delete(m.id);
        m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
      } else if (m.method && this.handlers.has(m.method)) {
        for (const fn of this.handlers.get(m.method)) fn(m.params);
      }
    });
  }
  on(method, fn) { if (!this.handlers.has(method)) this.handlers.set(method, []); this.handlers.get(method).push(fn); }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      this.pending.set(id, { resolve: res, reject: rej });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); rej(new Error("timeout " + method)); } }, 90000);
    });
  }
}
async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((res, rej) => {
    ws.addEventListener("open", res, { once: true });
    ws.addEventListener("error", () => rej(new Error("ws fail")), { once: true });
  });
  return new Cdp(ws);
}
const evalJs = async (cdp, expression) => {
  const r = await cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400));
  return r.result?.value;
};

(async () => {
  const res = await fetch(`${CDP}/json/new?about:blank`, { method: "PUT" });
  const target = await res.json();
  const cdp = await connect(target.webSocketDebuggerUrl);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  await cdp.send("Page.navigate", { url: URL_TO_OPEN });

  for (let i = 0; i < 60; i++) {
    await sleep(1000);
    const ok = await evalJs(cdp, `!!window.__WEST_LAKE__`);
    const hidden = await evalJs(cdp, `(()=>{const s=document.getElementById('loading-screen');return !s||s.hidden||s.classList.contains('is-hidden');})()`);
    if (ok && hidden) break;
  }
  await sleep(1500);

  // The app doesn't expose the scene, so reach it through the canvas'
  // renderer via a known three.js internal is not possible. Instead we rely on
  // THREE being bundled: count from the DOM-visible stats plus a scene walk
  // exposed for debugging.
  const walk = await evalJs(cdp, `(() => {
    if (!window.__WEST_LAKE_SCENE__) return JSON.stringify({ error: 'scene handle not exposed' });
    const THREE_TRI = (g, count) => {
      if (!g) return 0;
      const idx = g.index ? g.index.count : (g.attributes.position ? g.attributes.position.count : 0);
      return Math.floor(idx / 3) * (count || 1);
    };
    const rows = [];
    const root = window.__WEST_LAKE_SCENE__;
    for (const child of root.children) {
      let tris = 0, meshes = 0, instanced = 0, instances = 0;
      child.traverse((o) => {
        if (o.isInstancedMesh) { instanced++; instances += o.count; tris += THREE_TRI(o.geometry, o.count); }
        else if (o.isMesh) { meshes++; tris += THREE_TRI(o.geometry, 1); }
      });
      rows.push({ name: child.name || child.type, tris, meshes, instanced, instances });
    }
    rows.sort((a,b) => b.tris - a.tris);
    return JSON.stringify({ rows, total: rows.reduce((a,r)=>a+r.tris,0) });
  })()`);

  console.log(walk);
  process.exit(0);
})().catch((e) => { console.error("FAIL:", e); process.exit(2); });
