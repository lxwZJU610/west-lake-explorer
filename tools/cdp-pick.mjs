// Raycast from the camera through the pale plate's screen position and report
// exactly which object was hit. This removes all guesswork about what it is.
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
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
  await cdp.send("Page.navigate", { url: URL });
  for (let i = 0; i < 90; i++) {
    await sleep(1000);
    if (await ev(cdp, `!!window.__WEST_LAKE__`)) {
      const h = await ev(cdp, `(()=>{const s=document.getElementById('loading-screen');return !s||s.hidden||s.classList.contains('is-hidden');})()`);
      if (h) break;
    }
  }
  await sleep(2000);

  // Reproduce the exact 04-sudi camera.
  await ev(cdp, `(() => {
    const rig = window.__WEST_LAKE_RIG__;
    rig.cancelFlight();
    rig.camera.position.set(-300, 260, 900);
    rig.controls.target.set(-300, 10, 200);
    rig.controls.update();
    return 'ok';
  })()`);
  await sleep(1000);

  // The plate was around screen (990, 555) in a 1600x1000 shot.
  const targets = [[990, 555], [1030, 570], [960, 545], [1010, 560]];
  for (const [sx, sy] of targets) {
    const hit = await ev(cdp, `(() => {
      const cam = window.__WEST_LAKE_RIG__.camera;
      const scene = window.__WEST_LAKE_SCENE__;
      // Build NDC from screen coords (1600x1000 viewport).
      const ndcX = (${sx} / 1600) * 2 - 1;
      const ndcY = -(${sy} / 1000) * 2 + 1;

      // Reach THREE via an existing object's constructor chain.
      const RaycasterCtor = window.__RAYCASTER__;
      if (!RaycasterCtor) return JSON.stringify({ error: 'no raycaster exposed' });
      const ray = new RaycasterCtor();
      ray.setFromCamera({ x: ndcX, y: ndcY }, cam);
      ray.params.Points.threshold = 2;
      const hits = ray.intersectObjects(scene.children, true).slice(0, 4);
      return JSON.stringify(hits.map(h => ({
        name: h.object.name || h.object.type,
        parent: h.object.parent ? (h.object.parent.name || h.object.parent.type) : '-',
        mat: h.object.material && (h.object.material.name || h.object.material.type),
        dist: +h.distance.toFixed(1),
        point: [+h.point.x.toFixed(0), +h.point.y.toFixed(1), +h.point.z.toFixed(0)],
      })), null, 1);
    })()`);
    console.log(`screen(${sx},${sy}):`, hit);
  }
  process.exit(0);
})().catch((e) => { console.error("FAIL:", e); process.exit(2); });
