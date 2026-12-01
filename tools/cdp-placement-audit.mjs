// Where are the vegetation instances actually placed, and at what HEIGHT?
// Giant slabs across the water most likely mean instances are being dropped at
// wild Y values (below the lake, or hundreds of metres up) rather than that the
// geometry itself is oversized.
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
    const rows = [];
    root.traverse((o) => {
      if (!o.isInstancedMesh) return;
      const arr = o.instanceMatrix.array;
      let minX=1e9,maxX=-1e9,minY=1e9,maxY=-1e9,minZ=1e9,maxZ=-1e9;
      let belowWater=0, above40=0;
      for (let i = 0; i < o.count; i++) {
        const o16 = i*16;
        const x = arr[o16+12], y = arr[o16+13], z = arr[o16+14];
        if (x<minX)minX=x; if (x>maxX)maxX=x;
        if (y<minY)minY=y; if (y>maxY)maxY=y;
        if (z<minZ)minZ=z; if (z>maxZ)maxZ=z;
        if (y < -0.5) belowWater++;
        if (y > 40) above40++;
      }
      rows.push({
        name:o.name, count:o.count,
        xRange:[+minX.toFixed(0),+maxX.toFixed(0)],
        yRange:[+minY.toFixed(2),+maxY.toFixed(2)],
        zRange:[+minZ.toFixed(0),+maxZ.toFixed(0)],
        belowWater, above40,
      });
    });
    rows.sort((a,b)=>b.belowWater-a.belowWater);
    return JSON.stringify(rows,null,1);
  })()`);
  console.log(out);

  // Also: are there any NON-instanced meshes with huge extents (e.g. a broken
  // basin or causeway ribbon)?
  const meshes = await ev(cdp, `(() => {
    const root = window.__WEST_LAKE_SCENE__;
    const rows = [];
    root.traverse((o) => {
      if (!o.isMesh || o.isInstancedMesh) return;
      const g = o.geometry;
      if (!g) return;
      g.computeBoundingBox();
      const bb = g.boundingBox;
      if (!bb) return;
      const sx = bb.max.x-bb.min.x, sy = bb.max.y-bb.min.y, sz = bb.max.z-bb.min.z;
      rows.push({ name:o.name||o.type, size:[+sx.toFixed(0),+sy.toFixed(0),+sz.toFixed(0)], verts:g.attributes.position.count });
    });
    rows.sort((a,b)=>Math.max(...b.size)-Math.max(...a.size));
    return JSON.stringify(rows.slice(0,14),null,1);
  })()`);
  console.log("\\n=== non-instanced meshes by size ===");
  console.log(meshes);
  process.exit(0);
})().catch((e) => { console.error("FAIL:", e); process.exit(2); });
