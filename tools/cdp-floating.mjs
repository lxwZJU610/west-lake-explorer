// Find geometries that are large, flat, and hovering at/above the water plane
// inside the lake — the stray pale polygon seen on the water surface.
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
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 600));
  return r.result?.value;
};

(async () => {
  const res = await fetch(`${CDP}/json/new?about:blank`, { method: "PUT" });
  const t = await res.json();
  const cdp = await connect(t.webSocketDebuggerUrl);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await cdp.send("Page.navigate", { url: URL });
  for (let i = 0; i < 90; i++) {
    await sleep(1000);
    if (await ev(cdp, `!!window.__WEST_LAKE__`)) {
      const h = await ev(cdp, `(()=>{const s=document.getElementById('loading-screen');return !s||s.hidden||s.classList.contains('is-hidden');})()`);
      if (h) break;
    }
  }
  await sleep(2000);

  // List meshes whose bounding box sits near y=0 and is wide but very flat,
  // and whose centre is inside the lake polygon.
  const out = await ev(cdp, `(() => {
    const root = window.__WEST_LAKE_SCENE__;
    root.updateMatrixWorld(true);
    const rows = [];
    root.traverse((o) => {
      if (!(o.isMesh || o.isInstancedMesh)) return;
      const g = o.geometry;
      if (!g || !g.attributes.position) return;
      g.computeBoundingBox();
      const bb = g.boundingBox.clone();
      bb.applyMatrix4(o.matrixWorld);
      const sx = bb.max.x - bb.min.x;
      const sy = bb.max.y - bb.min.y;
      const sz = bb.max.z - bb.min.z;
      const cy = (bb.min.y + bb.max.y) / 2;
      // Flat, wide, near water level.
      const flat = sy < Math.max(3, Math.max(sx, sz) * 0.05);
      const nearWater = Math.abs(cy) < 8;
      const big = Math.max(sx, sz) > 20;
      if (flat && nearWater && big) {
        rows.push({
          name: o.name || o.type,
          inst: !!o.isInstancedMesh,
          count: o.count || 0,
          size: [+sx.toFixed(0), +sy.toFixed(1), +sz.toFixed(0)],
          centre: [+((bb.min.x+bb.max.x)/2).toFixed(0), +cy.toFixed(2), +((bb.min.z+bb.max.z)/2).toFixed(0)],
          verts: g.attributes.position.count,
          mat: o.material && o.material.name,
        });
      }
    });
    rows.sort((a, b) => Math.max(...b.size) - Math.max(...a.size));
    return JSON.stringify(rows, null, 1);
  })()`);
  console.log("=== flat, wide, near-water meshes ===");
  console.log(out);
  process.exit(0);
})().catch((e) => { console.error("FAIL:", e); process.exit(2); });
