// Layer audit for the planar reflection.
//
// The virtual camera renders layer 0 and excludes REFLECTION_EXCLUDE_LAYER (2).
// If the scene's meshes are not actually on layer 0, the reflection renders an
// empty scene — which is exactly what a black reflection target looks like.
const CDP = "http://127.0.0.1:9333";
const URL = "http://127.0.0.1:4173/?quality=high";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    ws.addEventListener("message", (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id !== undefined && this.pending.has(m.id)) {
        const { resolve, reject } = this.pending.get(m.id);
        this.pending.delete(m.id);
        m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      this.pending.set(id, { resolve: res, reject: rej });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          rej(new Error("timeout " + method));
        }
      }, 180000);
    });
  }
}

const PROBE = `(() => {
  const s = window.__WEST_LAKE_SCENE__;
  const w = s.getObjectByName("lake-water");
  const cam = window.__WEST_LAKE_RIG__.camera;
  let onLayer0 = 0, onLayer2 = 0, other = 0;
  const samples = [];
  s.traverse((o) => {
    if (!o.isMesh) return;
    const m = o.layers.mask;
    if (m & 1) onLayer0++;
    else if (m & 4) onLayer2++;
    else { other++; if (samples.length < 6) samples.push({ n: o.name, mask: m }); }
  });
  return {
    waterLayerMask: w ? w.layers.mask : null,
    waterParent: w && w.parent ? w.parent.name || w.parent.type : null,
    excludeLayerEnabledOnCam: !!(cam.layers.mask & 4),
    reflectionHandlePresent: !!window.__WEST_LAKE_REFLECTION__,
    reflectionTargetSize: (() => { const r = window.__WEST_LAKE_REFLECTION__; return r && r.renderTarget ? [r.renderTarget.width, r.renderTarget.height] : null; })(),
    cameraLayerMask: cam.layers.mask,
    meshesOnLayer0: onLayer0,
    meshesOnLayer2: onLayer2,
    meshesOther: other,
    otherSamples: samples,
  };
})()`;

(async () => {
  const res = await fetch(CDP + "/json/new?about:blank", { method: "PUT" });
  const t = await res.json();
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((a, b) => {
    ws.addEventListener("open", a, { once: true });
    ws.addEventListener("error", () => b(new Error("ws")), { once: true });
  });
  const cdp = new Cdp(ws);
  const ev = async (expression) => {
    const q = await cdp.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (q.exceptionDetails) throw new Error(JSON.stringify(q.exceptionDetails).slice(0, 500));
    return q.result?.value;
  };
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 1600,
    height: 1000,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await cdp.send("Page.navigate", { url: URL });
  for (let i = 0; i < 200; i++) {
    await sleep(400);
    if (await ev("!!window.__WEST_LAKE__")) break;
  }
  await sleep(2500);
  console.log(JSON.stringify(await ev(PROBE), null, 1));
  process.exit(0);
})().catch((e) => {
  console.error("FAIL:", e.message);
  process.exit(2);
});
