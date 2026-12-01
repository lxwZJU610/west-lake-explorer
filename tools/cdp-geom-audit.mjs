// Inspect the ACTUAL vertex data of each vegetation geometry. A tree should
// have all vertices within a few metres of its origin. Any vertex far outside
// that means the geometry builder is emitting garbage, which renders as huge
// stretched triangles.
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
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 700));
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
      const h = await ev(cdp, `(()=>{const s=document.getElementById('loading-screen');return !s||s.hidden||s.classList.contains('is-hidden');})()`);
      if (h) break;
    }
  }
  await sleep(1500);

  const out = await ev(cdp, `(() => {
    const root = window.__WEST_LAKE_SCENE__;
    const rows = [];
    root.traverse(o => {
      if (!o.isInstancedMesh) return;
      const p = o.geometry.attributes.position;
      if (!p) return;
      let minX=1e9,minY=1e9,minZ=1e9,maxX=-1e9,maxY=-1e9,maxZ=-1e9;
      let farVerts = 0, nanVerts = 0;
      const farSamples = [];
      for (let i = 0; i < p.count; i++) {
        const x=p.getX(i), y=p.getY(i), z=p.getZ(i);
        if (!Number.isFinite(x)||!Number.isFinite(y)||!Number.isFinite(z)) { nanVerts++; continue; }
        if (x<minX)minX=x; if (x>maxX)maxX=x;
        if (y<minY)minY=y; if (y>maxY)maxY=y;
        if (z<minZ)minZ=z; if (z>maxZ)maxZ=z;
        const d = Math.hypot(x, y, z);
        if (d > 30) { farVerts++; if (farSamples.length < 3) farSamples.push([+x.toFixed(1),+y.toFixed(1),+z.toFixed(1)]); }
      }
      rows.push({
        name: o.name,
        verts: p.count,
        bbox: [ +minX.toFixed(1), +minY.toFixed(1), +minZ.toFixed(1), +maxX.toFixed(1), +maxY.toFixed(1), +maxZ.toFixed(1) ],
        extent: [ +(maxX-minX).toFixed(1), +(maxY-minY).toFixed(1), +(maxZ-minZ).toFixed(1) ],
        farVerts, nanVerts, farSamples,
      });
    });
    rows.sort((a,b) => b.farVerts - a.farVerts);
    return JSON.stringify(rows, null, 1);
  })()`);
  console.log(out);
  process.exit(0);
})().catch((e) => { console.error("FAIL:", e); process.exit(2); });
