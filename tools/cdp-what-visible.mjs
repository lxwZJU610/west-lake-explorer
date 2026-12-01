// When ONLY 'lake-water' is visible, what is actually being drawn?
// Enumerate every renderable's visibility and the render call count.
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
  for (let i = 0; i < 60; i++) {
    await sleep(1000);
    if (await ev(cdp, `!!window.__WEST_LAKE__`)) {
      if (await ev(cdp, `(()=>{const s=document.getElementById('loading-screen');return !s||s.hidden||s.classList.contains('is-hidden');})()`)) break;
    }
  }
  await sleep(1500);

  await ev(cdp, `(() => {
    window.__WEST_LAKE_SCENE__.traverse(o => {
      if (o.isMesh || o.isInstancedMesh) o.visible = (o.name === 'lake-water');
    });
  })()`);
  await sleep(1000);

  // What is visible right now?
  const vis = await ev(cdp, `(() => {
    const root = window.__WEST_LAKE_SCENE__;
    const out = { namedLakeWater: 0, visibleMeshes: 0, details: [] };
    root.traverse(o => {
      if (!(o.isMesh || o.isInstancedMesh)) return;
      if (o.name === 'lake-water') out.namedLakeWater++;
      // effective visibility (own flag AND all ancestors)
      let v = o.visible, p = o.parent;
      while (v && p) { v = p.visible; p = p.parent; }
      if (v) {
        out.visibleMeshes++;
        out.details.push({
          name: o.name || o.type,
          inst: !!o.isInstancedMesh,
          count: o.count || 0,
          verts: o.geometry && o.geometry.attributes.position ? o.geometry.attributes.position.count : 0,
          matName: o.material && o.material.name,
          matType: o.material && o.material.type,
        });
      }
    });
    return JSON.stringify(out, null, 1);
  })()`);
  console.log("=== VISIBLE WHEN ONLY lake-water SHOULD BE ===");
  console.log(vis);

  process.exit(0);
})().catch((e) => { console.error("FAIL:", e); process.exit(2); });
