// Dump a real vegetation geometry's triangles to see whether the geometry is
// well-formed (small coherent triangles) or garbage (huge, crossing triangles).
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
    let g = null;
    root.traverse(o => { if (o.isInstancedMesh && o.name === '柳树-near-near') g = o.geometry; });
    if (!g) return 'not found';
    const p = g.attributes.position;
    const n = p.count;
    const tris = n / 3;

    // Triangle size distribution: a tree's triangles should be well under 2 m.
    let maxEdge = 0, huge = 0, degenerate = 0;
    const hugeSamples = [];
    for (let t = 0; t < tris; t++) {
      const i0 = t*3, i1 = t*3+1, i2 = t*3+2;
      const ax=p.getX(i0), ay=p.getY(i0), az=p.getZ(i0);
      const bx=p.getX(i1), by=p.getY(i1), bz=p.getZ(i1);
      const cx=p.getX(i2), cy=p.getY(i2), cz=p.getZ(i2);
      const e1 = Math.hypot(bx-ax, by-ay, bz-az);
      const e2 = Math.hypot(cx-bx, cy-by, cz-bz);
      const e3 = Math.hypot(ax-cx, ay-cy, az-cz);
      const e = Math.max(e1, e2, e3);
      if (e > maxEdge) maxEdge = e;
      if (e > 3) { huge++; if (hugeSamples.length < 5) hugeSamples.push({ t, e:+e.toFixed(2), a:[+ax.toFixed(2),+ay.toFixed(2),+az.toFixed(2)], b:[+bx.toFixed(2),+by.toFixed(2),+bz.toFixed(2)], c:[+cx.toFixed(2),+cy.toFixed(2),+cz.toFixed(2)] }); }
      // Degenerate: all three vertices identical.
      if (e1 < 1e-6 && e2 < 1e-6) degenerate++;
    }

    // Colour range.
    const col = g.attributes.color;
    let cmin = 1e9, cmax = -1e9;
    for (let i = 0; i < col.array.length; i++) {
      const v = col.array[i];
      if (v < cmin) cmin = v;
      if (v > cmax) cmax = v;
    }

    return JSON.stringify({
      verts: n, tris, maxEdge: +maxEdge.toFixed(2), hugeTris: huge, degenerate,
      colorRange: [+cmin.toFixed(3), +cmax.toFixed(3)],
      hugeSamples,
    }, null, 1);
  })()`);
  console.log(out);
  process.exit(0);
})().catch((e) => { console.error("FAIL:", e); process.exit(2); });
