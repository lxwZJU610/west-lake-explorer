// Dump every unnamed "Mesh" with its bounds and material, plus any island top
// surfaces, to identify the pale octagonal plate floating on the water.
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

  const out = await ev(cdp, `(() => {
    const root = window.__WEST_LAKE_SCENE__;
    root.updateMatrixWorld(true);
    const rows = [];
    root.traverse((o) => {
      if (!(o.isMesh || o.isInstancedMesh)) return;
      const g = o.geometry;
      if (!g || !g.attributes.position) return;
      // Only report meshes near water level with a modest footprint.
      g.computeBoundingBox();
      const bb = g.boundingBox.clone();
      bb.applyMatrix4(o.matrixWorld);
      const sx = bb.max.x - bb.min.x;
      const sy = bb.max.y - bb.min.y;
      const sz = bb.max.z - bb.min.z;
      const cy = (bb.min.y + bb.max.y) / 2;
      const maxSpan = Math.max(sx, sz);
      // Pale flat plates: flat, near water, 20-400 m across.
      if (sy < 6 && Math.abs(cy) < 8 && maxSpan > 18 && maxSpan < 500) {
        rows.push({
          name: o.name || '(unnamed)',
          parent: o.parent ? (o.parent.name || o.parent.type) : '-',
          size: [+sx.toFixed(0), +sy.toFixed(1), +sz.toFixed(0)],
          centre: [+((bb.min.x+bb.max.x)/2).toFixed(0), +cy.toFixed(2), +((bb.min.z+bb.max.z)/2).toFixed(0)],
          mat: o.material && (o.material.name || o.material.type),
          colour: o.material && o.material.color ? '#' + o.material.color.getHexString() : '-',
          verts: g.attributes.position.count,
        });
      }
    });
    return JSON.stringify(rows, null, 1);
  })()`);
  console.log("=== pale flat plates 18-500 m across, near water ===");
  console.log(out);
  process.exit(0);
})().catch((e) => { console.error("FAIL:", e); process.exit(2); });
