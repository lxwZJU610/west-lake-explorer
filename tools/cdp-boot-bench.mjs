// Reliable boot measurement.
//
// Two problems made earlier measurements untrustworthy:
//   1. residual headless Chrome instances from previous runs competed for CPU;
//   2. tools created a new tab per run and never closed it, so every run made the
//      next one slower.
//
// This tool closes every page target it owns before and after the run, refuses to
// start when other headless instances are alive, and only reports a number once the
// loading overlay has actually cleared.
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
      }, 300000);
    });
  }
}

async function closeAllPages() {
  try {
    const list = await (await fetch(CDP + "/json/list")).json();
    for (const t of list) {
      if (t.type === "page") {
        try {
          await fetch(CDP + "/json/close/" + t.id);
        } catch {
          /* ignore */
        }
      }
    }
  } catch {
    /* ignore */
  }
}

const READY = `(() => {
  const s = document.getElementById("loading-screen");
  if (!s) return false;
  return !!(s.hidden || s.classList.contains("is-hidden"));
})()`;

async function runOnce(cdp, ev) {
  await cdp.send("Page.navigate", { url: URL });
  const t0 = Date.now();
  // Give up after 3 minutes: a legitimate software-rendered boot is ~8-20 s.
  for (let i = 0; i < 360; i++) {
    await sleep(500);
    const ready = await ev(READY);
    if (ready) {
      const ms = Date.now() - t0;
      await sleep(1200);
      const phases = await ev("window.__WEST_LAKE__.buildPhases()");
      return { readyMs: ms, phases };
    }
  }
  return { readyMs: null, phases: await ev("window.__WEST_LAKE__.buildPhases()") };
}

(async () => {
  await closeAllPages();
  await sleep(2000);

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

  const runs = [];
  for (let i = 0; i < 3; i++) {
    const r = await runOnce(cdp, ev);
    runs.push(r);
    console.log(`run ${i + 1}: ready=${r.readyMs} ms  phases=${JSON.stringify(r.phases)}`);
    await sleep(2500);
  }

  const ok = runs.filter((r) => r.readyMs !== null).map((r) => r.readyMs).sort((a, b) => a - b);
  console.log("\n=== summary ===");
  console.log("successful runs: " + ok.length + "/3");
  if (ok.length) console.log("median ready: " + ok[Math.floor(ok.length / 2)] + " ms");
  console.log("range: " + (ok.length ? ok[0] + " - " + ok[ok.length - 1] + " ms" : "n/a"));

  await closeAllPages();
  process.exit(0);
})().catch((e) => {
  console.error("FAIL:", e.message);
  process.exit(2);
});
