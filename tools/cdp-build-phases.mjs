// Report the per-phase boot timings and the vegetation sub-phase breakdown.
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

const READY_PROBE = `(() => {
  if (!window.__WEST_LAKE__) return false;
  const s = document.getElementById("loading-screen");
  if (!s) return true;
  return !!(s.hidden || s.classList.contains("is-hidden") || getComputedStyle(s).opacity === "0");
})()`;

(async () => {
  const res = await fetch(CDP + "/json/new?about:blank", { method: "PUT" });
  const t = await res.json();
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res2, rej) => {
    ws.addEventListener("open", res2, { once: true });
    ws.addEventListener("error", () => rej(new Error("ws fail")), { once: true });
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

  const t0 = Date.now();
  await cdp.send("Page.navigate", { url: URL });
  for (let i = 0; i < 200; i++) {
    await sleep(400);
    if (await ev(READY_PROBE)) break;
  }
  const readyMs = Date.now() - t0;
  await sleep(1200);

  const phases = (await ev("window.__WEST_LAKE__.buildPhases()")) || {};
  const veg = (await ev("window.__WEST_LAKE__.buildTimings()")) || {};

  console.log("readyMs = " + readyMs);
  console.log("=== boot phases (ms) ===");
  let sum = 0;
  for (const [k, v] of Object.entries(phases)) {
    console.log("  " + k.padEnd(20) + String(v).padStart(6));
    if (k !== "firstFrame") sum += v;
  }
  console.log("  " + "build sum".padEnd(20) + String(Math.round(sum)).padStart(6));
  console.log("=== vegetation sub-phases (ms) ===");
  let vsum = 0;
  for (const [k, v] of Object.entries(veg).sort((a, b) => b[1] - a[1])) {
    console.log("  " + k.padEnd(20) + String(v).padStart(6));
    vsum += v;
  }
  console.log("  " + "veg sum".padEnd(20) + String(Math.round(vsum)).padStart(6));
  process.exit(0);
})().catch((e) => {
  console.error("FAIL:", e.message);
  process.exit(2);
});
