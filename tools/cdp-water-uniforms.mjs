// Inspect the water material's live uniforms.
//
// Both the render-target readback and the on/off screenshot A/B say the reflection
// contributes nothing. Before touching the code, read the actual uniform values the
// shader is using — strength, gain, and whether a texture is bound at all.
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
  await sleep(3000);

  const out = await ev(`(() => {
    const scene = window.__WEST_LAKE_SCENE__;
    const water = scene.getObjectByName("lake-water");
    if (!water) {
      const names = [];
      scene.traverse(o => { if (o.isMesh) names.push(o.name || "(anon)"); });
      return { found: false, meshNames: names.slice(0, 40) };
    }
    const m = water.material;
    const shader = (window.__WATER_SHADER__) || (m.userData && m.userData.shader) || null;
    if (shader) {
      const su = shader.uniforms;
      return {
        found: true,
        via: "shader.uniforms",
        meshVisible: water.visible,
        reflection: {
          strength: su.uReflectionStrength ? su.uReflectionStrength.value : "MISSING",
          gain: su.uReflectionGain ? su.uReflectionGain.value : "MISSING",
          hasMap: !!(su.uReflectionMap && su.uReflectionMap.value),
          mapSize: su.uReflectionMap && su.uReflectionMap.value && su.uReflectionMap.value.image
            ? [su.uReflectionMap.value.image.width, su.uReflectionMap.value.image.height] : null,
        },
        matrixCol0: su.uReflectionMatrix
          ? Array.from(su.uReflectionMatrix.value.elements.slice(0, 4)).map(v => +v.toFixed(3))
          : null,
      };
    }
    const m2 = water.material;
    const u = m.uniforms || {};
    const tex = u.uReflectionMap ? u.uReflectionMap.value : null;
    return {
      found: true,
      meshName: water.name,
      meshVisible: water.visible,
      renderOrder: water.renderOrder,
      uniformKeys: Object.keys(u),
      reflection: {
        strength: u.uReflectionStrength ? u.uReflectionStrength.value : "MISSING",
        gain: u.uReflectionGain ? u.uReflectionGain.value : "MISSING",
        hasMap: !!tex,
        mapType: tex ? tex.constructor.name : null,
        mapSize: tex && tex.image ? [tex.image.width, tex.image.height] : null,
      },
      material: { type: m.type, transparent: m.transparent, side: m.side },
    };
  })()`);

  console.log(JSON.stringify(out, null, 1));
  process.exit(0);
})().catch((e) => {
  console.error("FAIL:", e.message);
  process.exit(2);
});
