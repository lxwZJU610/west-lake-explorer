// Attribute the "giant green slabs over the lake" artefact to a pipeline stage
// by toggling renderer/depth features and screenshotting each state.
const CDP = process.argv[2] || "http://127.0.0.1:9333";
const URL = process.argv[3] || "http://127.0.0.1:4173/";
const OUT = process.argv[4] || "artifacts/render-diag";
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
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); rej(new Error("timeout " + method)); } }, 120000);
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
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  await cdp.send("Page.navigate", { url: URL });
  for (let i = 0; i < 60; i++) {
    await sleep(1000);
    if (await ev(cdp, `!!window.__WEST_LAKE__`)) {
      if (await ev(cdp, `(()=>{const s=document.getElementById('loading-screen');return !s||s.hidden||s.classList.contains('is-hidden');})()`)) break;
    }
  }
  await sleep(1500);

  console.log("renderer exposed:", await ev(cdp, `!!window.__WEST_LAKE_RENDERER__`));

  // Day mode + a lake-level camera looking across the water.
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

  const shot = async (name) => {
    const s = await cdp.send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(s.data, "base64"));
    console.log("shot", name);
  };

  await shot("01-baseline");

  // --- A. shadows off ---
  await ev(cdp, `(() => { const r=window.__WEST_LAKE_RENDERER__; r.shadowMap.enabled=false; r.shadowMap.needsUpdate=true; return 'ok'; })()`);
  await sleep(1000);
  await shot("02-shadows-off");
  await ev(cdp, `(() => { const r=window.__WEST_LAKE_RENDERER__; r.shadowMap.enabled=true; r.shadowMap.needsUpdate=true; return 'ok'; })()`);
  await sleep(800);

  // --- B. logarithmic depth buffer effect: check depth precision settings ---
  const depthInfo = await ev(cdp, `(() => {
    const r = window.__WEST_LAKE_RENDERER__;
    const rig = window.__WEST_LAKE_RIG__;
    return JSON.stringify({
      shadowMapEnabled: r.shadowMap.enabled,
      shadowMapType: r.shadowMap.type,
      toneMapping: r.toneMapping,
      cameraNear: rig.camera.near,
      cameraFar: rig.camera.far,
      outputColorSpace: r.outputColorSpace,
      logarithmicDepthBuffer: r.capabilities.logarithmicDepthBuffer,
    });
  })()`);
  console.log("depth info:", depthInfo);

  // --- C. hide only near-tier instanced meshes ---
  await ev(cdp, `(() => { window.__WEST_LAKE_SCENE__.traverse(o => { if (o.isInstancedMesh && /near/.test(o.name)) o.visible = false; }); })()`);
  await sleep(900);
  await shot("03-near-hidden");
  await ev(cdp, `(() => { window.__WEST_LAKE_SCENE__.traverse(o => { if (o.isInstancedMesh) o.visible = true; }); })()`);
  await sleep(600);

  // --- D. hide far-tier ---
  await ev(cdp, `(() => { window.__WEST_LAKE_SCENE__.traverse(o => { if (o.isInstancedMesh && /far/.test(o.name)) o.visible = false; }); })()`);
  await sleep(900);
  await shot("04-far-hidden");
  await ev(cdp, `(() => { window.__WEST_LAKE_SCENE__.traverse(o => { if (o.isInstancedMesh) o.visible = true; }); })()`);
  await sleep(600);

  // --- E. water only ---
  await ev(cdp, `(() => {
    window.__WEST_LAKE_SCENE__.traverse(o => {
      if ((o.isMesh || o.isInstancedMesh) && o.name !== 'lake-water') o.visible = false;
    });
  })()`);
  await sleep(900);
  await shot("05-water-only");
  await ev(cdp, `(() => { window.__WEST_LAKE_SCENE__.traverse(o => { if (o.isMesh || o.isInstancedMesh) o.visible = true; }); })()`);
  await sleep(600);

  // --- F. raise camera high: do the slabs persist from above? ---
  await ev(cdp, `(() => {
    const rig = window.__WEST_LAKE_RIG__;
    rig.cancelFlight();
    rig.camera.position.set(0, 400, 900);
    rig.controls.target.set(0, 0, 0);
    rig.controls.update();
    return 'ok';
  })()`);
  await sleep(1200);
  await shot("06-from-above");

  process.exit(0);
})().catch((e) => { console.error("FAIL:", e); process.exit(2); });
