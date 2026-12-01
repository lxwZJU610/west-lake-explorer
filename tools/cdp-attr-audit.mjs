// Check that every geometry attribute has the same element count as `position`.
// A mismatch (especially for the newly added per-vertex `color` attribute) makes
// the GPU read past the end of the buffer, which produces garbage triangles.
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
      const g = o.geometry;
      const p = g.attributes.position;
      if (!p) return;
      const counts = {};
      for (const k of Object.keys(g.attributes)) {
        counts[k] = g.attributes[k].count;
      }
      const mismatched = Object.entries(counts).filter(([k, c]) => c !== p.count).map(([k,c]) => k + '=' + c);
      rows.push({
        name: o.name,
        verts: p.count,
        attrs: counts,
        mismatched: mismatched.length ? mismatched : 'OK',
      });
    });
    return JSON.stringify(rows.filter(r => r.mismatched !== 'OK'), null, 1);
  })()`);
  console.log("=== geometries with mismatched attribute counts ===");
  console.log(out === "[]" ? "(none — all attribute counts match position)" : out);

  // Also dump the attribute set of one foliage geometry.
  const sample = await ev(cdp, `(() => {
    const root = window.__WEST_LAKE_SCENE__;
    let g = null;
    root.traverse(o => { if (o.isInstancedMesh && o.name.indexOf('柳树-near') === 0) g = o.geometry; });
    if (!g) return 'not found';
    const out = { attrs: {}, drawRange: g.drawRange, hasIndex: !!g.index };
    for (const k of Object.keys(g.attributes)) {
      const a = g.attributes[k];
      out.attrs[k] = { count: a.count, itemSize: a.itemSize, normalized: a.normalized, arrayLen: a.array.length };
    }
    out.index = g.index ? { count: g.index.count, arrayLen: g.index.array.length } : null;
    return JSON.stringify(out, null, 1);
  })()`);
  console.log("\n=== sample foliage geometry ===");
  console.log(sample);

  process.exit(0);
})().catch((e) => { console.error("FAIL:", e); process.exit(2); });
