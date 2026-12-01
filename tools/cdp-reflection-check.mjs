// Verify the planar reflection is actually rendering: check that the render
// target is non-empty and that the water uniforms received the texture.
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
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 800));
  return r.result?.value;
};

(async () => {
  const res = await fetch(`${CDP}/json/new?about:blank`, { method: "PUT" });
  const t = await res.json();
  const cdp = await connect(t.webSocketDebuggerUrl);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false });
  await cdp.send("Page.navigate", { url: URL });
  for (let i = 0; i < 90; i++) {
    await sleep(1000);
    if (await ev(cdp, `!!window.__WEST_LAKE__`)) {
      const h = await ev(cdp, `(()=>{const s=document.getElementById('loading-screen');return !s||s.hidden||s.classList.contains('is-hidden');})()`);
      if (h) break;
    }
  }
  await sleep(2500);

  // Move the camera to a spot where a tall object should clearly reflect.
  await ev(cdp, `(() => {
    const rig = window.__WEST_LAKE_RIG__;
    rig.cancelFlight();
    rig.camera.position.set(400, 60, 1500);
    rig.controls.target.set(300, 20, 900);
    rig.controls.update();
    return 'ok';
  })()`);
  await sleep(2500);

  const info = await ev(cdp, `(() => {
    const root = window.__WEST_LAKE_SCENE__;
    let water = null;
    root.traverse(o => { if (o.name === 'lake-water') water = o; });
    if (!water) return JSON.stringify({ error: 'no water' });
    const u = water.material.userData.shaderUniforms || null;
    // Try to read the uniform values via the material's onBeforeCompile capture.
    const shader = window.__WATER_SHADER__ || null;
    const out = {
      hasShader: !!shader,
      reflectionMapBound: false,
      reflectionStrength: null,
      reflectionMatrixSet: false,
      shoreFieldBound: false,
    };
    if (shader && shader.uniforms) {
      out.reflectionMapBound = !!shader.uniforms.uReflectionMap.value;
      out.reflectionStrength = shader.uniforms.uReflectionStrength.value;
      out.shoreFieldBound = !!shader.uniforms.uShoreField.value;
      const m = shader.uniforms.uReflectionMatrix.value.elements;
      out.reflectionMatrixSet = m.some(v => Math.abs(v) > 0.0001 && v !== 1);
    }
    void u;
    return JSON.stringify(out, null, 1);
  })()`);
  console.log("=== REFLECTION STATE ===");
  console.log(info);

  // Also read the actual render target size from the renderer.
  const rtInfo = await ev(cdp, `(() => {
    const r = window.__WEST_LAKE_RENDERER__;
    if (!r) return 'no renderer';
    return JSON.stringify({
      drawingBufferW: r.domElement.width,
      drawingBufferH: r.domElement.height,
      info: { calls: r.info.render.calls, tris: r.info.render.triangles },
    });
  })()`);
  console.log("\n=== RENDERER ===");
  console.log(rtInfo);
  process.exit(0);
})().catch((e) => { console.error("FAIL:", e); process.exit(2); });
