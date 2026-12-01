// Identify the pale plate by raycasting through its screen position with the
// pick helper the app now exposes.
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

  await ev(cdp, `(() => {
    const rig = window.__WEST_LAKE_RIG__;
    rig.cancelFlight();
    rig.camera.position.set(-300, 260, 900);
    rig.controls.target.set(-300, 10, 200);
    rig.controls.update();
    return 'ok';
  })()`);
  await sleep(1200);

  // Probe a small grid of screen positions around where the plate appears.
  const probes = [];
  for (let y = 520; y <= 600; y += 20) {
    for (let x = 940; x <= 1080; x += 25) probes.push([x, y]);
  }

  for (const [x, y] of probes) {
    const hit = await ev(cdp, `JSON.stringify(window.__WEST_LAKE_PICK__ && window.__WEST_LAKE_PICK__(${x}, ${y}))`);
    if (hit && hit !== "null" && hit !== "undefined") {
      const parsed = JSON.parse(hit);
      if (parsed && parsed.length) {
        const top = parsed[0];
        console.log(`(${x},${y}) -> ${top.name} / parent=${top.parent} / mat=${top.material} / dist=${top.distance} / pt=[${top.point}]`);
      }
    }
  }
  process.exit(0);
})().catch((e) => { console.error("FAIL:", e); process.exit(2); });
