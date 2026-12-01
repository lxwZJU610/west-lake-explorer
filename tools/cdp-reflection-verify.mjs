// Verify that the planar reflection is actually producing a usable texture.
//
// The stage-two brief asks for water that reflects its surroundings. A black or
// empty reflection target still "works" (no errors) while showing nothing, so the
// only reliable check is to read the texture's pixels back.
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
    if (q.exceptionDetails) throw new Error(JSON.stringify(q.exceptionDetails).slice(0, 600));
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

  // Point the camera at the pagoda from across the water so the tower is the
  // dominant thing a working reflection should show.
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

  const info = await ev(`(() => {
    const ref = window.__WEST_LAKE_REFLECTION__;
    const renderer = window.__WEST_LAKE_RENDERER__;
    if (!ref) return { available: false };
    const rt = ref.renderTarget;
    if (!rt) return { available: true, target: null, note: "no render target yet" };
    const w = rt.width, h = rt.height;
    const buf = new Uint8Array(w * h * 4);
    // readRenderTargetPixels handles the framebuffer binding, colour space and
    // multisampling for us; reading gl.readPixels directly targets the wrong FBO
    // on a multisampled target and comes back all zero.
    renderer.readRenderTargetPixels(rt, 0, 0, w, h, buf);
    let sum = 0, nonBlack = 0, maxV = 0;
    for (let i = 0; i < buf.length; i += 4) {
      const v = (buf[i] + buf[i + 1] + buf[i + 2]) / 3;
      sum += v;
      if (v > 8) nonBlack++;
      if (v > maxV) maxV = v;
    }
    const n = buf.length / 4;
    return {
      available: true,
      width: w,
      height: h,
      stats: {
        meanLuma: +(sum / n).toFixed(2),
        nonBlackPct: +((nonBlack / n) * 100).toFixed(1),
        maxLuma: maxV,
      },
    };
  })()`);
  console.log(JSON.stringify(info, null, 1));
  process.exit(0);
})().catch((e) => {
  console.error("FAIL:", e.message);
  process.exit(2);
});
