// Verify the page stays responsive during the long build, and that it never
// gets stuck at the "种植植被" step. Watches the loading overlay and measures
// how long the main thread is blocked in one go.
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
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); rej(new Error("timeout")); } }, 200000);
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
const ev = async (cdp, e, timeout = 200000) => {
  const r = await cdp.send("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: true, timeout });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 600));
  return r.result?.value;
};

(async () => {
  const res = await fetch(`${CDP}/json/new?about:blank`, { method: "PUT" });
  const t = await res.json();
  const cdp = await connect(t.webSocketDebuggerUrl);

  const errors = [];
  cdp.on("Runtime.exceptionThrown", (p) => {
    errors.push(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || "?");
  });

  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });

  const t0 = Date.now();
  await cdp.send("Page.navigate", { url: URL });

  // Poll the loading overlay and measure responsiveness.
  let lastLabel = "";
  let maxGapMs = 0;
  let lastPoll = Date.now();
  let done = false;
  let finalState = null;

  for (let i = 0; i < 120; i++) {
    await sleep(400);
    const now = Date.now();
    try {
      const state = JSON.parse(await ev(cdp, `(() => {
        const s = document.getElementById('loading-screen');
        const txt = document.getElementById('loading-text');
        const err = document.getElementById('error-screen');
        return JSON.stringify({
          label: txt ? txt.textContent : '',
          hidden: s ? (s.hidden || s.classList.contains('is-hidden')) : true,
          errShown: err ? (!err.hidden && !err.classList.contains('is-hidden')) : false,
          hasDebug: !!window.__WEST_LAKE__,
        });
      })()`, 20000));
      const gap = now - lastPoll;
      if (gap > maxGapMs) maxGapMs = gap;
      lastPoll = now;
      if (state.label !== lastLabel) {
        console.log(`  [${((now - t0) / 1000).toFixed(1)}s] ${state.label}`);
        lastLabel = state.label;
      }
      if (state.errShown) { finalState = state; break; }
      if (state.hidden && state.hasDebug) { finalState = state; done = true; break; }
    } catch (e) {
      // The main thread was busy — that is exactly what we are measuring.
      const gap = Date.now() - lastPoll;
      if (gap > maxGapMs) maxGapMs = gap;
      lastPoll = Date.now();
    }
  }

  console.log("");
  console.log(`LOADED: ${done}   total ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  console.log(`LONGEST main-thread block: ${maxGapMs} ms  (browsers warn above ~5000 ms)`);
  console.log(`errors: ${errors.length}`);
  if (errors.length) errors.slice(0, 3).forEach((e) => console.log("  ", e.slice(0, 300)));
  if (finalState) console.log("final state:", JSON.stringify(finalState));

  process.exit(done && errors.length === 0 ? 0 : 1);
})().catch((e) => { console.error("FAIL:", e); process.exit(2); });
