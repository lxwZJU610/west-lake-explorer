// Replicates the visual harness's exact interaction sequence and reports both
// the on-screen stats element AND a ground-truth scene-graph triangle count, so
// any disagreement between them is visible.
const CDP = process.argv[2] || "http://127.0.0.1:9333";
const URL_TO_OPEN = process.argv[3] || "http://127.0.0.1:4173/";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Cdp {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map(); this.handlers = new Map();
    ws.addEventListener("message", (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id !== undefined && this.pending.has(m.id)) {
        const { resolve, reject } = this.pending.get(m.id);
        this.pending.delete(m.id);
        m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
      } else if (m.method && this.handlers.has(m.method)) {
        for (const fn of this.handlers.get(m.method)) fn(m.params);
      }
    });
  }
  on(m, f) { if (!this.handlers.has(m)) this.handlers.set(m, []); this.handlers.get(m).push(f); }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      this.pending.set(id, { resolve: res, reject: rej });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); rej(new Error("timeout")); } }, 90000);
    });
  }
}
async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((res, rej) => {
    ws.addEventListener("open", res, { once: true });
    ws.addEventListener("error", () => rej(new Error("ws fail")), { once: true });
  });
  return new Cdp(ws);
}
const evalJs = async (cdp, e) => {
  const r = await cdp.send("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 300));
  return r.result?.value;
};

const SCENE_COUNT = `(() => {
  const root = window.__WEST_LAKE_SCENE__;
  if (!root) return JSON.stringify({ error: 'no scene' });
  const tris = (o) => {
    const g = o.geometry;
    if (!g || !g.attributes.position) return 0;
    const idx = g.index ? g.index.count : g.attributes.position.count;
    return Math.floor(idx / 3) * (o.isInstancedMesh ? o.count : 1);
  };
  let main = 0, shadow = 0;
  root.traverse((o) => {
    if (!o.isMesh && !o.isInstancedMesh) return;
    let vis = true, p = o;
    while (p) { if (p.visible === false) { vis = false; break; } p = p.parent; }
    if (!vis) return;
    const t = tris(o);
    main += t;
    if (o.castShadow) shadow += t;
  });
  const rig = window.__WEST_LAKE_RIG__;
  const dist = rig ? rig.camera.position.distanceTo(rig.controls.target) : -1;
  return JSON.stringify({ main, shadow, total: main + shadow, cameraToTarget: Math.round(dist) });
})()`;

(async () => {
  const res = await fetch(`${CDP}/json/new?about:blank`, { method: "PUT" });
  const target = await res.json();
  const cdp = await connect(target.webSocketDebuggerUrl);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp.send("Page.navigate", { url: URL_TO_OPEN });
  for (let i = 0; i < 60; i++) {
    await sleep(1000);
    if (await evalJs(cdp, `!!window.__WEST_LAKE__`)) {
      if (await evalJs(cdp, `(()=>{const s=document.getElementById('loading-screen');return !s||s.hidden||s.classList.contains('is-hidden');})()`)) break;
    }
  }
  await sleep(1500);

  const report = async (label) => {
    const statsText = await evalJs(cdp, `(document.getElementById('stats')||{}).textContent ? document.getElementById('stats').textContent.replace(/\\s+/g,' ').trim() : ''`);
    const truth = JSON.parse(await evalJs(cdp, SCENE_COUNT));
    console.log(`\n[${label}]`);
    console.log(`  HUD stats      : ${statsText}`);
    console.log(`  scene-graph    : main=${truth.main?.toLocaleString()} shadow=${truth.shadow?.toLocaleString()} total=${truth.total?.toLocaleString()}`);
    console.log(`  camera->target : ${truth.cameraToTarget} m`);
  };

  await report("initial");

  // Replicate the visual harness: day mode, then POI shots.
  for (const id of ["leifeng", "duanqiao", "santanyinyue", "huxinting"]) {
    await evalJs(cdp, `window.__WEST_LAKE__.selectPoi('${id}')`);
    await sleep(4200);
    await report(`selected ${id}`);
  }

  // Evening + home.
  await evalJs(cdp, `window.__WEST_LAKE__.toggleDaylight(); window.__WEST_LAKE__.goHome();`);
  await sleep(5500);
  await report("evening + goHome (final)");

  process.exit(0);
})().catch((e) => { console.error("FAIL:", e); process.exit(2); });
