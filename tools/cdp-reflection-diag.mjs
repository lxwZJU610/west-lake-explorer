// Deep diagnostic for the planar reflection.
//
// Reads back the render target AND reports the virtual camera state, so a black
// target can be attributed either to "nothing was rendered" (bad camera / clip
// plane) or to "it rendered but the result is empty".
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
      }, 240000);
    });
  }
}

const READY = `(() => {
  if (!window.__WEST_LAKE__) return false;
  const s = document.getElementById("loading-screen");
  return !s || !!(s.hidden || s.classList.contains("is-hidden") ||
    getComputedStyle(s).opacity === "0");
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
    if (q.exceptionDetails) throw new Error(JSON.stringify(q.exceptionDetails).slice(0, 900));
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
    if (await ev(READY)) break;
  }
  await sleep(2500);

  // Aim across the water at the pagoda.
  await ev(`(() => {
    const r = window.__WEST_LAKE_RIG__;
    const pq = window.__WEST_LAKE__.pois().find(p => p.id === "leifeng").position;
    r.cancelFlight();
    r.controls.target.set(pq.x, 30, pq.z);
    r.camera.position.set(pq.x - 120, 14, pq.z + 620);
    r.controls.update();
    r.camera.position.set(pq.x - 120, 14, pq.z + 620);
    r.camera.lookAt(r.controls.target);
    return 1;
  })()`);
  await sleep(4000);

  const out = await ev(`(() => {
    const ref = window.__WEST_LAKE_REFLECTION__;
    const renderer = window.__WEST_LAKE_RENDERER__;
    const scene = window.__WEST_LAKE_SCENE__;
    const cam = window.__WEST_LAKE_RIG__.camera;
    const rt = ref.renderTarget;
    const result = {};

    result.target = rt ? { w: rt.width, h: rt.height,
      samples: rt.samples, depthBuffer: rt.depthBuffer } : null;
    result.renderer = {
      autoClear: renderer.autoClear,
      xrEnabled: renderer.xr.enabled,
      toneMapping: renderer.toneMapping,
      outputColorSpace: renderer.outputColorSpace,
    };
    result.waterVisible = (() => {
      const w = scene.getObjectByName("water") || scene.getObjectByName("water-surface") || null; let found = null; scene.traverse(o => { if (!found && o.isMesh && o.material && o.material.isShaderMaterial && o.name) found = o.name; });
      return w ? { visible: w.visible, layers: w.layers.mask } : { notFound: true, sampleShaderMesh: found };
    })();
    result.cameraLayers = cam.layers.mask;

    // Manual re-render into the target with a plain camera at the mirrored
    // position, to see whether anything at all can be drawn there.
    if (rt) {
      const THREE_CAM = cam.constructor;
      const testCam = new THREE_CAM(52, rt.width / rt.height, 1, 26000);
      testCam.position.copy(cam.position);
      testCam.position.y = -cam.position.y; // mirror about y=0
      testCam.up.set(0, -1, 0);
      testCam.lookAt(cam.position.x, -30, cam.position.z === 0 ? 1 : cam.position.z);
      testCam.updateMatrixWorld();

      const prev = renderer.getRenderTarget();
      renderer.setRenderTarget(rt);
      renderer.clear();
      renderer.render(scene, testCam);
      const buf = new Uint8Array(rt.width * rt.height * 4);
      renderer.readRenderTargetPixels(rt, 0, 0, rt.width, rt.height, buf);
      renderer.setRenderTarget(prev);
      let sum = 0, nonBlack = 0;
      for (let i = 0; i < buf.length; i += 4) {
        const v = (buf[i] + buf[i + 1] + buf[i + 2]) / 3;
        sum += v;
        if (v > 8) nonBlack++;
      }
      const n = buf.length / 4;
      result.manualRender = {
        meanLuma: +(sum / n).toFixed(2),
        nonBlackPct: +((nonBlack / n) * 100).toFixed(1),
      };
    }
    return result;
  })()`);

  console.log(JSON.stringify(out, null, 1));
  process.exit(0);
})().catch((e) => {
  console.error("FAIL:", e.message);
  process.exit(2);
});
