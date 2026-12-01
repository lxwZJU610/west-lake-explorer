// Reliable isolation: monkey-patch Object3D.prototype.visible? No — instead
// intercept at the RENDER level by setting layers. Layers cannot be overwritten
// by the LOD updater, so this isolation is trustworthy.
const CDP = process.argv[2] || "http://127.0.0.1:9333";
const URL = process.argv[3] || "http://127.0.0.1:4173/";
const OUT = process.argv[4] || "artifacts/layers";
import fs from "node:fs";
import path from "node:path";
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
  fs.mkdirSync(OUT, { recursive: true });
  const res = await fetch(`${CDP}/json/new?about:blank`, { method: "PUT" });
  const t = await res.json();
  const cdp = await connect(t.webSocketDebuggerUrl);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1024, height: 576, deviceScaleFactor: 1, mobile: false });
  await cdp.send("Page.navigate", { url: URL });
  for (let i = 0; i < 60; i++) {
    await sleep(1000);
    if (await ev(cdp, `!!window.__WEST_LAKE__`)) {
      if (await ev(cdp, `(()=>{const s=document.getElementById('loading-screen');return !s||s.hidden||s.classList.contains('is-hidden');})()`) !== undefined) {
        const h = await ev(cdp, `(()=>{const s=document.getElementById('loading-screen');return !s||s.hidden||s.classList.contains('is-hidden');})()`);
        if (h) break;
      }
    }
  }
  await sleep(1500);

  // Put the camera where the artefact is visible.
  await ev(cdp, `(()=>{const l=document.getElementById('btn-daylight')?.textContent||'';if(l.includes('暮'))window.__WEST_LAKE__.toggleDaylight();})()`);
  await ev(cdp, `(() => {
    const rig = window.__WEST_LAKE_RIG__;
    rig.cancelFlight();
    rig.camera.position.set(300, 22, 700);
    rig.controls.target.set(-200, 4, 120);
    rig.controls.update();
    return 'ok';
  })()`);
  await sleep(1200);

  // Give every renderable a unique layer. The camera only renders layer 0 plus
  // whichever layer we enable, and `layers` cannot be reset by the LOD code.
  const setup = await ev(cdp, `(() => {
    const root = window.__WEST_LAKE_SCENE__;
    const cam = window.__WEST_LAKE_RIG__.camera;
    window.__NAMES__ = {};
    let n = 0;
    root.traverse(o => {
      if (!(o.isMesh || o.isInstancedMesh)) return;
      // Keep layer 0 so normal rendering works; give a private layer too.
      const layer = 1 + (n % 30);
      o.layers.set(layer);
      window.__NAMES__[layer] = (window.__NAMES__[layer] ? window.__NAMES__[layer] + ',' : '') + (o.name || o.type);
      n++;
    });
    cam.layers.set(0);
    return JSON.stringify({ count: n, layers: Object.keys(window.__NAMES__).length });
  })()`);
  console.log("setup:", setup);

  const shot = async (name) => {
    const s = await cdp.send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(s.data, "base64"));
    console.log("shot", name);
  };

  // Method A: enable ONLY the layer that holds lake-water.
  const waterLayer = await ev(cdp, `(() => {
    const root = window.__WEST_LAKE_SCENE__;
    let layer = -1;
    root.traverse(o => { if (o.name === 'lake-water') layer = o.layers.mask; });
    // layers.mask is a bitmask; find its index
    let idx = -1;
    for (let i = 0; i < 32; i++) if (layer & (1 << i)) idx = i;
    const cam = window.__WEST_LAKE_RIG__.camera;
    cam.layers.set(idx);
    return JSON.stringify({ idx, name: window.__NAMES__[idx] });
  })()`);
  console.log("water layer:", waterLayer);
  await sleep(900);
  await shot("A-water-only");

  // Method B: only the basin layer.
  const basinLayer = await ev(cdp, `(() => {
    const root = window.__WEST_LAKE_SCENE__;
    let mask = 0;
    root.traverse(o => { if (o.name === 'basin') mask = o.layers.mask; });
    let idx = -1;
    for (let i = 0; i < 32; i++) if (mask & (1 << i)) idx = i;
    const cam = window.__WEST_LAKE_RIG__.camera;
    cam.layers.set(idx);
    return JSON.stringify({ idx, name: window.__NAMES__[idx] });
  })()`);
  console.log("basin layer:", basinLayer);
  await sleep(900);
  await shot("B-basin-only");

  // Method C: restore all layers (everything visible).
  await ev(cdp, `(() => {
    const cam = window.__WEST_LAKE_RIG__.camera;
    cam.layers.enableAll();
    return 'ok';
  })()`);
  await sleep(900);
  await shot("C-all");

  process.exit(0);
})().catch((e) => { console.error("FAIL:", e); process.exit(2); });
