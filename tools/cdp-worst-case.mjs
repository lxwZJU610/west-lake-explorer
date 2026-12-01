// Measure the WORST-CASE triangle load: move the camera inside the near-LOD
// radius (850 m) so the detailed tier activates, and report the cost.
// This is what crashes weaker GPUs.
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

const COUNT = `(() => {
  const root = window.__WEST_LAKE_SCENE__;
  if (!root) return JSON.stringify({ error: 'no scene' });
  const tris = (o) => {
    const g = o.geometry;
    if (!g || !g.attributes.position) return 0;
    const idx = g.index ? g.index.count : g.attributes.position.count;
    return Math.floor(idx / 3) * (o.isInstancedMesh ? o.count : 1);
  };
  let main = 0, shadow = 0, inst = 0;
  root.traverse((o) => {
    if (!o.isMesh && !o.isInstancedMesh) return;
    let vis = true, p = o;
    while (p) { if (p.visible === false) { vis = false; break; } p = p.parent; }
    if (!vis) return;
    const t = tris(o);
    main += t;
    if (o.castShadow) shadow += t;
    if (o.isInstancedMesh) inst += o.count;
  });
  const rig = window.__WEST_LAKE_RIG__;
  const d = rig ? rig.camera.position.distanceTo(rig.controls.target) : -1;
  return JSON.stringify({ main, shadow, total: main + shadow, instancedTotal: inst, camDist: Math.round(d) });
})()`;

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

  // Fly inside the near-LOD radius: 400 m camera-to-target.
  await ev(cdp, `(() => {
    const rig = window.__WEST_LAKE_RIG__;
    rig.cancelFlight();
    rig.camera.position.set(-300, 60, 120);
    rig.controls.target.set(-300, 5, -160);
    rig.controls.update();
    return 'ok';
  })()`);
  await sleep(1500);
  console.log("NEAR-LOD (camera 400 m from target):");
  console.log(" ", await ev(cdp, COUNT));

  // Pull back outside the radius.
  await ev(cdp, `(() => {
    const rig = window.__WEST_LAKE_RIG__;
    rig.cancelFlight();
    rig.camera.position.set(620, 780, 1620);
    rig.controls.target.set(-120, 0, -180);
    rig.controls.update();
    return 'ok';
  })()`);
  await sleep(1500);
  console.log("\nFAR-LOD (home view):");
  console.log(" ", await ev(cdp, COUNT));

  process.exit(0);
})().catch((e) => { console.error("FAIL:", e); process.exit(2); });
