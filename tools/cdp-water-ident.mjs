// Identify the exact object `world.water.mesh` refers to, versus the mesh actually
// named "lake-water" in the scene graph, and report every mesh whose layer mask is
// not 1.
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
  const named = s.getObjectByName("lake-water");
  const nonStandard = [];
  s.traverse((o) => {
    if (!o.isMesh) return;
    if (o.layers.mask !== 1) nonStandard.push({ n: o.name || "(anon)", mask: o.layers.mask });
  });
  const refl = window.__WEST_LAKE_REFLECTION__;
  return {
    namedWaterMask: named ? named.layers.mask : null,
    namedWaterType: named ? named.type : null,
    reflIsNull: refl === null,
    reflIsUndefined: refl === undefined,
    nonStandardMeshes: nonStandard.slice(0, 10),
    nonStandardCount: nonStandard.length,
    camMask: window.__WEST_LAKE_RIG__.camera.layers.mask,
    buildPhases: window.__WEST_LAKE__.buildPhases(),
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
  // Wait for the LOADING OVERLAY TO CLEAR, not merely for the debug handle to
  // exist. `__WEST_LAKE__` is defined near the end of the module but the scene is
  // still building; sampling early reported the reflection handle as null and the
  // water on layer 0, which looked like a reflection bug but was just a half-built
  // page.
  const READY = `(() => {
    const s = document.getElementById("loading-screen");
    return !!(s && (s.hidden || s.classList.contains("is-hidden")));
  })()`;
  for (let i = 0; i < 360; i++) {
    await sleep(500);
    if (await ev(READY)) break;
  }
  await sleep(2500);
  console.log(JSON.stringify(await ev(PROBE), null, 1));
  process.exit(0);
})().catch((e) => {
  console.error("FAIL:", e.message);
  process.exit(2);
});
