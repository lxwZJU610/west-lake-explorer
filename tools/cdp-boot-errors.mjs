// Capture console output and uncaught errors during boot.
//
// `buildPhases` stopped after "营造景观建筑", so the boot sequence is throwing or
// silently returning. The console is the only place that will say why.
const CDP = "http://127.0.0.1:9333";
const URL = "http://127.0.0.1:4173/?quality=high";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.logs = [];
    this.errors = [];
    ws.addEventListener("message", (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id !== undefined && this.pending.has(m.id)) {
        const { resolve, reject } = this.pending.get(m.id);
        this.pending.delete(m.id);
        m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
        return;
      }
      if (m.method === "Runtime.consoleAPICalled") {
        const text = (m.params.args || [])
          .map((a) => (a.value !== undefined ? a.value : a.description || a.type))
          .join(" ");
        this.logs.push(m.params.type + ": " + text);
      }
      if (m.method === "Runtime.exceptionThrown") {
        const d = m.params.exceptionDetails || {};
        this.errors.push(
          (d.exception && (d.exception.description || d.exception.value)) || d.text || "exception"
        );
      }
      if (m.method === "Log.entryAdded") {
        const e = m.params.entry || {};
        this.logs.push("log/" + e.level + ": " + e.text);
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

(async () => {
  const res = await fetch(CDP + "/json/new?about:blank", { method: "PUT" });
  const t = await res.json();
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((a, b) => {
    ws.addEventListener("open", a, { once: true });
    ws.addEventListener("error", () => b(new Error("ws")), { once: true });
  });
  const cdp = new Cdp(ws);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await cdp.send("Log.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 1600,
    height: 1000,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await cdp.send("Page.navigate", { url: URL });

  const ev = async (expression) => {
    const q = await cdp.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    return q.result?.value;
  };
  for (let i = 0; i < 200; i++) {
    await sleep(400);
    if (await ev("!!window.__WEST_LAKE__")) break;
  }
  // Wait long enough for the slow software-rendered build to finish.\n  for (let i = 0; i < 12; i++) {\n    await sleep(5000);\n    const st = await ev('(() => { const s=document.getElementById("loading-screen"); return !!(s && (s.hidden || s.classList.contains("is-hidden"))); })()');\n    if (st) break;\n  }

  console.log("=== uncaught exceptions ===");
  if (cdp.errors.length === 0) console.log("  (none)");
  for (const e of cdp.errors) console.log("  " + String(e).split("\n").slice(0, 6).join("\n  "));

  console.log("=== console (last 40) ===");
  for (const l of cdp.logs) if (l.includes("[water]") || l.includes("[build]")) console.log("  " + l);

  const state = await ev(`(() => ({
    hasWestLake: !!window.__WEST_LAKE__,
    ready: window.__WEST_LAKE__ ? window.__WEST_LAKE__.ready : null,
    phases: window.__WEST_LAKE__ ? window.__WEST_LAKE__.buildPhases() : null,
    loadingHidden: (() => { const s = document.getElementById("loading-screen");
      return s ? (s.hidden || s.classList.contains("is-hidden")) : null; })(),
    errorScreenVisible: (() => { const s = document.getElementById("error-screen");
      return s ? !s.hidden : null; })(),
    errorText: (() => { const s = document.getElementById("error-message");
      return s ? s.textContent : null; })(),
  }))()`);
  console.log("=== state ===");
  console.log(JSON.stringify(state, null, 1));
  process.exit(0);
})().catch((e) => {
  console.error("FAIL:", e.message);
  process.exit(2);
});
