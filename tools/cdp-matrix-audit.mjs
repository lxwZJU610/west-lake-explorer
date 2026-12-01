// Inspect raw instance matrices for anomalies: non-finite values, absurd scale,
// or shear. A NaN/Infinity in any matrix would produce exactly the kind of
// wildly stretched geometry we are seeing.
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
      const a = o.instanceMatrix.array;
      let bad = 0, maxScale = 0, minScale = 1e9, shearCount = 0;
      const badSamples = [];
      for (let i = 0; i < o.count; i++) {
        const o16 = i * 16;
        let hasBad = false;
        for (let k = 0; k < 16; k++) {
          if (!Number.isFinite(a[o16 + k])) { hasBad = true; break; }
        }
        if (hasBad) { bad++; if (badSamples.length < 3) badSamples.push({ i, row: Array.from(a.slice(o16, o16+16)).map(v=>+v.toFixed(2)) }); continue; }
        // Scale from basis columns.
        const sx = Math.hypot(a[o16], a[o16+1], a[o16+2]);
        const sy = Math.hypot(a[o16+4], a[o16+5], a[o16+6]);
        const sz = Math.hypot(a[o16+8], a[o16+9], a[o16+10]);
        const s = Math.max(sx, sy, sz);
        if (s > maxScale) maxScale = s;
        if (s < minScale) minScale = s;
        // Shear / non-orthogonality: dot of normalized columns should be ~0.
        const d01 = Math.abs((a[o16]*a[o16+4] + a[o16+1]*a[o16+5] + a[o16+2]*a[o16+6]) / (sx*sy || 1));
        if (d01 > 0.2) shearCount++;
      }
      rows.push({
        name: o.name, count: o.count,
        nonFinite: bad, badSamples,
        scaleRange: [+minScale.toFixed(2), +maxScale.toFixed(2)],
        sheared: shearCount,
      });
    });
    rows.sort((a,b) => b.nonFinite - a.nonFinite || b.sheared - a.sheared);
    return JSON.stringify(rows, null, 1);
  })()`);
  console.log(out);
  process.exit(0);
})().catch((e) => { console.error("FAIL:", e); process.exit(2); });
