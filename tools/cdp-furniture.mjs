// Inspect the actual causeway-furniture geometry: dump per-material merged mesh
// bounds AND the vertex positions of the offending meshes to find which prop
// produced a lake-spanning plate.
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
    let target = null;
    root.traverse(o => {
      if (o.name === 'causeway-prop-dressedStone') target = o;
    });
    if (!target) return JSON.stringify({ error: 'not found' });

    const g = target.geometry;
    const p = g.attributes.position;
    // Collect extreme vertices to see what shape this is.
    let minX=1e9,maxX=-1e9,minY=1e9,maxY=-1e9,minZ=1e9,maxZ=-1e9;
    const extremes = [];
    for (let i = 0; i < p.count; i++) {
      const x=p.getX(i), y=p.getY(i), z=p.getZ(i);
      if (x<minX)minX=x; if(x>maxX)maxX=x;
      if (y<minY)minY=y; if(y>maxY)maxY=y;
      if (z<minZ)minZ=z; if(z>maxZ)maxZ=z;
    }
    // Cluster vertices coarsely to see if there are a few far-away outliers.
    const cell = 200;
    const buckets = new Map();
    for (let i = 0; i < p.count; i++) {
      const k = Math.round(p.getX(i)/cell) + ',' + Math.round(p.getZ(i)/cell);
      buckets.set(k, (buckets.get(k) || 0) + 1);
    }
    const clusters = [...buckets.entries()].sort((a,b)=>b[1]-a[1]).slice(0, 12);

    // Find the single largest triangle edge in the mesh.
    let maxEdge = 0, maxTri = null;
    const triCount = p.count / 3;
    for (let t = 0; t < triCount; t++) {
      const i0=t*3, i1=t*3+1, i2=t*3+2;
      const ax=p.getX(i0),ay=p.getY(i0),az=p.getZ(i0);
      const bx=p.getX(i1),by=p.getY(i1),bz=p.getZ(i1);
      const cx=p.getX(i2),cy=p.getY(i2),cz=p.getZ(i2);
      const e = Math.max(
        Math.hypot(bx-ax,by-ay,bz-az),
        Math.hypot(cx-bx,cy-by,cz-bz),
        Math.hypot(ax-cx,ay-cy,az-cz)
      );
      if (e > maxEdge) { maxEdge = e; maxTri = { t, e:+e.toFixed(1), a:[+ax.toFixed(0),+ay.toFixed(1),+az.toFixed(0)], b:[+bx.toFixed(0),+by.toFixed(1),+bz.toFixed(0)], c:[+cx.toFixed(0),+cy.toFixed(1),+cz.toFixed(0)] }; }
    }

    return JSON.stringify({
      verts: p.count,
      tris: triCount,
      bbox: { minX:+minX.toFixed(0), maxX:+maxX.toFixed(0), minY:+minY.toFixed(1), maxY:+maxY.toFixed(1), minZ:+minZ.toFixed(0), maxZ:+maxZ.toFixed(0) },
      clusters,
      maxEdge,
      maxTri,
    }, null, 1);
  })()`);
  console.log(out);
  process.exit(0);
})().catch((e) => { console.error("FAIL:", e); process.exit(2); });
