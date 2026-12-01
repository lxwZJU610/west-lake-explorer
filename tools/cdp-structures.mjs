// Are the buildings and causeways actually present in the scene, and where?
// Also: how much of the land mesh survived the lake cut around the causeways?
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
    root.updateMatrixWorld(true);
    const rows = [];
    root.traverse(o => {
      if (!(o.isMesh || o.isInstancedMesh)) return;
      const n = o.name || o.type;
      // Only report causeway / building / structural meshes.
      if (!/causeway|bridge|leifeng|baochu|santan|huxinting|pavilion|island/.test(n)) return;
      const g = o.geometry;
      if (!g || !g.attributes.position) return;
      g.computeBoundingBox();
      const bb = g.boundingBox;
      // World position of the object.
      const wp = new (o.position.constructor)();
      o.getWorldPosition(wp);
      rows.push({
        name: n,
        verts: g.attributes.position.count,
        visible: o.visible,
        y: +wp.y.toFixed(2),
        pos: [+wp.x.toFixed(0), +wp.z.toFixed(0)],
        localBB: [ +bb.min.y.toFixed(1), +bb.max.y.toFixed(1) ],
      });
    });
    return JSON.stringify(rows.sort((a,b)=>a.name.localeCompare(b.name)).slice(0, 30), null, 1);
  })()`);
  console.log(out);
  process.exit(0);
})().catch((e) => { console.error("FAIL:", e); process.exit(2); });
