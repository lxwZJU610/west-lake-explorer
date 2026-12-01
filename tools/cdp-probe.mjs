// Diagnostic probe: put the camera at a known viewpoint and raycast through a
// list of screen points, reporting what object/material each pixel actually is.
// Used to identify unattributed geometry (e.g. "what are those flat green
// quads on the causeway?") instead of guessing from a screenshot.
//
// Usage: node tools/cdp-probe.mjs [cdpUrl] [pageUrl] [x,y ...]
const CDP = process.argv[2] || "http://127.0.0.1:9333";
const URL = process.argv[3] || "http://127.0.0.1:4173/";
const points = process.argv.slice(4).length
  ? process.argv.slice(4).map((s) => s.split(",").map(Number))
  : [
      [847, 833],
      [820, 700],
      [960, 780],
      [800, 950],
    ];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.h = new Map();
    ws.addEventListener("message", (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id !== undefined && this.pending.has(m.id)) {
        const { resolve, reject } = this.pending.get(m.id);
        this.pending.delete(m.id);
        m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
      } else if (m.method && this.h.has(m.method)) for (const f of this.h.get(m.method)) f(m.params);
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
      }, 120000);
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
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 1600,
    height: 1000,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await cdp.send("Page.navigate", { url: URL });
  for (let i = 0; i < 120; i++) {
    await sleep(1000);
    if (await ev(cdp, `!!window.__WEST_LAKE__`)) {
      const hidden = await ev(
        cdp,
        `(()=>{const s=document.getElementById('loading-screen');return !s||s.hidden||s.classList.contains('is-hidden');})()`
      );
      if (hidden) break;
    }
  }
  await sleep(2500);
  await ev(cdp, `(() => { const s=document.createElement('style'); s.textContent='#hud,#label-layer{display:none!important}'; document.head.appendChild(s); return 1; })()`);

  // 苏堤春晓 viewpoint, the same one the acceptance shot uses.
  await ev(
    cdp,
    `(() => { const r=window.__WEST_LAKE_RIG__; r.cancelFlight();
       r.camera.position.set(-551.58,210,-317.10);
       r.controls.target.set(-369.19,12,420.12); r.controls.update(); return 1; })()`
  );
  await sleep(1200);

  for (const [x, y] of points) {
    const hit = await ev(cdp, `window.__WEST_LAKE_PICK__(${x},${y})`);
    console.log(`(${x},${y}) ->`, JSON.stringify(hit));
  }
  process.exit(0);
})().catch((e) => {
  console.error("FAIL:", e);
  process.exit(2);
});
