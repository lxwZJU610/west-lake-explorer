// Visual inspection harness: captures day/evening/aerial/POI views and reports
// scene statistics that matter for quality and performance.
import fs from "node:fs";
import path from "node:path";

const CDP = process.argv[2] || "http://127.0.0.1:9333";
const URL_TO_OPEN = process.argv[3] || "http://127.0.0.1:4173/";
const OUT = process.argv[4] || "artifacts/visual";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.handlers = new Map();
    ws.addEventListener("message", (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id !== undefined && this.pending.has(m.id)) {
        const { resolve, reject } = this.pending.get(m.id);
        this.pending.delete(m.id);
        m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
      } else if (m.method && this.handlers.has(m.method)) {
        for (const fn of this.handlers.get(m.method)) fn(m.params);
      }
    });
  }
  on(method, fn) {
    if (!this.handlers.has(method)) this.handlers.set(method, []);
    this.handlers.get(method).push(fn);
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      this.pending.set(id, { resolve: res, reject: rej });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) { this.pending.delete(id); rej(new Error("timeout " + method)); }
      }, 60000);
    });
  }
}

async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((res, rej) => {
    ws.addEventListener("open", res, { once: true });
    ws.addEventListener("error", () => rej(new Error("ws fail")), { once: true });
  });
  return new Cdp(ws);
}

const evalJs = async (cdp, expression) => {
  const r = await cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  return r.result?.value;
};

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const res = await fetch(`${CDP}/json/new?about:blank`, { method: "PUT" });
  const target = await res.json();
  const cdp = await connect(target.webSocketDebuggerUrl);

  const errors = [];
  cdp.on("Runtime.exceptionThrown", (p) => {
    errors.push(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || "unknown");
  });
  cdp.on("Runtime.consoleAPICalled", (p) => {
    if (p.type === "error") {
      errors.push((p.args || []).map((a) => a.value ?? a.description ?? a.type).join(" "));
    }
  });

  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await cdp.send("Network.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 1600, height: 900, deviceScaleFactor: 1, mobile: false,
  });

  await cdp.send("Page.navigate", { url: URL_TO_OPEN });

  // Wait for the scene to be up.
  for (let i = 0; i < 60; i++) {
    await sleep(1000);
    const ok = await evalJs(cdp, `!!window.__WEST_LAKE__`);
    const hidden = await evalJs(cdp, `(()=>{const s=document.getElementById('loading-screen');return !s||s.hidden||s.classList.contains('is-hidden');})()`);
    if (ok && hidden) break;
  }

  // Force day mode and a clean aerial view for an honest look at the lake.
  await evalJs(cdp, `(() => {
    const d = window.__WEST_LAKE__;
    const lbl = document.getElementById('btn-daylight')?.textContent?.trim();
    if (lbl && lbl.includes('暮')) d.toggleDaylight();
    return lbl;
  })()`);

  const shots = [
    { name: "01-day-aerial", script: `(() => { const d=window.__WEST_LAKE__; d.goHome(); return 'home'; })()`, wait: 6000 },
    { name: "02-day-lakelevel", script: `(() => {
        const d=window.__WEST_LAKE__; d.__rig = d.__rig; return 'x';
      })()`, wait: 1000 },
  ];

  // Shot 1: home aerial (day)
  await evalJs(cdp, shots[0].script);
  await sleep(shots[0].wait);
  let s = await cdp.send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(path.join(OUT, "01-day-aerial.png"), Buffer.from(s.data, "base64"));

  // Also grab multi-angle POI shots.
  const poiShots = [
    ["leifeng", "02-day-leifeng"],
    ["duanqiao", "03-day-duanqiao"],
    ["santanyinyue", "04-day-santan"],
    ["huxinting", "05-day-huxinting"],
  ];
  for (const [id, name] of poiShots) {
    await evalJs(cdp, `window.__WEST_LAKE__.selectPoi('${id}')`);
    await sleep(4200);
    s = await cdp.send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(s.data, "base64"));
  }

  // Evening aerial.
  await evalJs(cdp, `window.__WEST_LAKE__.toggleDaylight(); window.__WEST_LAKE__.goHome();`);
  await sleep(5500);
  s = await cdp.send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(path.join(OUT, "06-evening-aerial.png"), Buffer.from(s.data, "base64"));

  // Report renderer stats + triangle breakdown by scene node.
  const stats = await evalJs(cdp, `(() => {
    const el = document.getElementById('stats');
    return el ? el.textContent.replace(/\\s+/g,' ').trim() : '';
  })()`);

  const summary = await evalJs(cdp, `(() => {
    const d = window.__WEST_LAKE__;
    return JSON.stringify({ counts: d.counts ? d.counts() : null, exports: d.exportIds ? d.exportIds() : [] });
  })()`);

  console.log("=== STATS ===");
  console.log(stats);
  console.log("\n=== SUMMARY ===");
  console.log(summary);
  console.log("\n=== ERRORS ===");
  console.log(errors.length ? errors.join("\n") : "(none)");
  console.log(`\nshots written to ${OUT}`);
  process.exit(0);
})().catch((e) => { console.error("FAIL:", e); process.exit(2); });
