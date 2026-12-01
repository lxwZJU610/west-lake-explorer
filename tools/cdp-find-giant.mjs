// Find the mesh whose instances occupy absurdly large world-space volumes.
// A tree should be metres across; anything spanning hundreds of metres is the
// source of the giant green slabs visible over the lake.
const CDP = process.argv[2] || "http://127.0.0.1:9333";
const URL = process.argv[3] || "http://127.0.0.1:4173/";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Cdp {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map(); this.h = new Map();
    ws.addEventListener("message", (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id !== undefined && this.pending.has(m.id)) {
        const { resolve, reject } = this.pending.get(m.id);
        this.pending.delete(m.id);
        m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
      } else if (m.method && this.h.has(m.method)) for (const f of this.h.get(m.method)) f(m.params);
    });
  }
  on(m, f) { if (!this.h.has(m)) this.h.set(m, []); this.h.get(m).push(f); }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      this.pending.set(id, { resolve: res, reject: rej });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); rej(new Error("timeout")); } }, 120000);
    });
  }
}
async function connect(u) {
  const ws = new WebSocket(u);
  await new Promise((res, rej) => {
    ws.addEventListener("open", res, { once: true });
    ws.addEventListener("error", () => rej(new Error("ws fail")), { once: true });
  });
  return new Cdp(ws);
}
const ev = async (cdp, e) => {
  const r = await cdp.send("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 500));
  return r.result?.value;
};

(async () => {
  const res = await fetch(`${CDP}/json/new?about:blank`, { method: "PUT" });
  const t = await res.json();
  const cdp = await connect(t.webSocketDebuggerUrl);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  await cdp.send("Page.navigate", { url: URL });
  for (let i = 0; i < 60; i++) {
    await sleep(1000);
    if (await ev(cdp, `!!window.__WEST_LAKE__`)) {
      if (await ev(cdp, `(()=>{const s=document.getElementById('loading-screen');return !s||s.hidden||s.classList.contains('is-hidden');})()`)) break;
    }
  }
  await sleep(1500);

  const out = await ev(cdp, `(() => {
    const root = window.__WEST_LAKE_SCENE__;
    if (!root) return JSON.stringify({ error: 'no scene' });

    // Per InstancedMesh: geometry local bbox, and the LARGEST world extent that
    // any single instance can reach (local extent * instance scale).
    const rows = [];
    root.traverse((o) => {
      if (!o.isInstancedMesh) return;
      const g = o.geometry;
      g.computeBoundingBox();
      const bb = g.boundingBox;
      const lx = bb.max.x - bb.min.x, ly = bb.max.y - bb.min.y, lz = bb.max.z - bb.min.z;

      const arr = o.instanceMatrix.array;
      let maxScale = 0, worstI = -1, maxWorld = 0;
      for (let i = 0; i < o.count; i++) {
        const o16 = i * 16;
        const sx = Math.hypot(arr[o16], arr[o16+1], arr[o16+2]);
        const sy = Math.hypot(arr[o16+4], arr[o16+5], arr[o16+6]);
        const sz = Math.hypot(arr[o16+8], arr[o16+9], arr[o16+10]);
        const s = Math.max(sx, sy, sz);
        const world = Math.max(lx, ly, lz) * s;
        if (world > maxWorld) { maxWorld = world; worstI = i; }
        if (s > maxScale) maxScale = s;
      }
      rows.push({
        name: o.name,
        count: o.count,
        localExtent: [ +lx.toFixed(2), +ly.toFixed(2), +lz.toFixed(2) ],
        maxInstanceScale: +maxScale.toFixed(2),
        maxWorldExtent: +maxWorld.toFixed(1),
        verts: g.attributes.position.count,
      });
    });
    rows.sort((a, b) => b.maxWorldExtent - a.maxWorldExtent);
    return JSON.stringify(rows, null, 1);
  })()`);
  console.log(out);
  process.exit(0);
})().catch((e) => { console.error("FAIL:", e); process.exit(2); });
