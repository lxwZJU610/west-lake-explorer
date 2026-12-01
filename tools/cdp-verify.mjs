// Drives headless Chrome over the DevTools Protocol to verify the built app:
// loads the page, captures console output and page errors, evaluates the
// runtime debug handle, and writes a screenshot.
//
// Uses the global WebSocket (Node 22+) so no dependencies are needed.
import fs from "node:fs";
import path from "node:path";

const CDP = process.argv[2] || "http://127.0.0.1:9333";
const URL_TO_OPEN = process.argv[3] || "http://127.0.0.1:4173/";
const OUT = process.argv[4] || "artifacts/verify";
const WAIT_MS = Number(process.argv[5] || 30000);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function httpJson(url) {
  const res = await fetch(url);
  return res.json();
}

/** Open a fresh tab and return its websocket debugger URL. */
async function newTab() {
  const res = await fetch(`${CDP}/json/new?about:blank`, { method: "PUT" });
  if (!res.ok) {
    // Older Chrome builds require GET.
    const alt = await fetch(`${CDP}/json/new`);
    return alt.json();
  }
  return res.json();
}

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Map();
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id !== undefined && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
        return;
      }
      if (msg.method) {
        const fns = this.listeners.get(msg.method);
        if (fns) for (const fn of fns) fn(msg.params);
      }
    });
  }

  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`timeout: ${method}`));
        }
      }, 60000);
    });
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }
}

async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", (e) => reject(new Error("ws error: " + e.message)), { once: true });
  });
  return new Cdp(ws);
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });

  const target = await newTab();
  const cdp = await connect(target.webSocketDebuggerUrl);

  const consoleLogs = [];
  const pageErrors = [];
  const failedRequests = [];

  cdp.on("Runtime.consoleAPICalled", (p) => {
    const text = (p.args || [])
      .map((a) => {
        if (a.type === "string") return a.value;
        if (a.value !== undefined) return JSON.stringify(a.value);
        if (a.description) return a.description;
        return a.type;
      })
      .join(" ");
    consoleLogs.push({ level: p.type, text });
  });

  cdp.on("Runtime.exceptionThrown", (p) => {
    const d = p.exceptionDetails || {};
    const desc =
      d.exception?.description || d.text || JSON.stringify(d).slice(0, 500);
    pageErrors.push({ text: d.text || "", description: desc, line: d.lineNumber });
  });

  cdp.on("Log.entryAdded", (p) => {
    const e = p.entry || {};
    if (e.level === "error" || e.level === "warning") {
      consoleLogs.push({ level: e.level, text: `[${e.source}] ${e.text}` });
    }
  });

  cdp.on("Network.loadingFailed", (p) => {
    failedRequests.push({ error: p.errorText, type: p.type });
  });

  await cdp.send("Runtime.enable");
  await cdp.send("Log.enable");
  await cdp.send("Page.enable");
  await cdp.send("Network.enable");

  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 1600,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });

  console.log(`navigating to ${URL_TO_OPEN} ...`);
  await cdp.send("Page.navigate", { url: URL_TO_OPEN });

  // Wait for the app to signal readiness, or for the timeout.
  const deadline = Date.now() + WAIT_MS;
  let readyState = null;
  while (Date.now() < deadline) {
    await sleep(1000);
    try {
      const r = await cdp.send("Runtime.evaluate", {
        expression: `(() => {
          const s = document.getElementById('loading-screen');
          const err = document.getElementById('error-screen');
          const errText = document.getElementById('error-message');
          const d = window.__WEST_LAKE__;
          return JSON.stringify({
            hasDebug: !!d,
            exportIds: d ? d.exportIds() : [],
            counts: d ? d.counts() : null,
            loadingHidden: s ? (s.hidden || s.classList.contains('is-hidden')) : null,
            errorShown: err ? (!err.hidden && !err.classList.contains('is-hidden')) : null,
            errorText: errText ? errText.textContent : null,
            canvasW: document.getElementById('scene-canvas')?.width ?? 0,
            canvasH: document.getElementById('scene-canvas')?.height ?? 0,
            poiItems: document.querySelectorAll('#poi-list .poi-item').length,
            presetItems: document.querySelectorAll('#preset-list button').length,
            exportItems: document.querySelectorAll('#export-list .export-item').length,
            glLost: !!(document.getElementById('scene-canvas')?.getContext('webgl2') === null),
          });
        })()`,
        returnByValue: true,
      });
      readyState = JSON.parse(r.result.value);
      if (readyState.errorShown) break;
      if (readyState.hasDebug && readyState.loadingHidden) break;
    } catch (e) {
      // Page may be mid-navigation; keep waiting.
    }
  }

  console.log("\n=== READY STATE ===");
  console.log(JSON.stringify(readyState, null, 2));

  // Give the render loop a few seconds to draw real frames.
  await sleep(3000);

  // Probe the WebGL renderer actually in use.
  const glInfo = await cdp.send("Runtime.evaluate", {
    expression: `(() => {
      const c = document.getElementById('scene-canvas');
      if (!c) return 'no canvas';
      const gl = c.getContext('webgl2') || c.getContext('webgl');
      if (!gl) return 'no webgl context';
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      return JSON.stringify({
        vendor: dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
        renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
        version: gl.getParameter(gl.VERSION),
      });
    })()`,
    returnByValue: true,
  });
  console.log("\n=== WEBGL ===");
  console.log(glInfo.result.value);

  // Exercise interactions: select a POI, toggle daylight, restore view.
  const interaction = await cdp.send("Runtime.evaluate", {
    expression: `(() => {
      const out = {};
      const d = window.__WEST_LAKE__;
      if (!d) return JSON.stringify({ error: 'no debug handle' });
      try {
        const before = document.getElementById('poi-info')?.className || '';
        d.selectPoi('leifeng');
        out.afterSelectClass = document.getElementById('poi-info')?.className || '';
        out.infoName = document.getElementById('poi-info-name')?.textContent || '';
        out.infoDescLen = (document.getElementById('poi-info-desc')?.textContent || '').length;
        out.infoChanged = before !== out.afterSelectClass;
      } catch (e) { out.selectError = String(e); }
      try {
        d.toggleDaylight();
        out.daylightLabel = document.getElementById('btn-daylight')?.textContent?.trim() || '';
      } catch (e) { out.daylightError = String(e); }
      try {
        d.goHome();
        out.homeOk = true;
      } catch (e) { out.homeError = String(e); }
      return JSON.stringify(out);
    })()`,
    returnByValue: true,
  });
  console.log("\n=== INTERACTION ===");
  console.log(interaction.result.value);

  // Let the fly-to finish, then screenshot the settled scene.
  await sleep(5000);

  const shot = await cdp.send("Page.captureScreenshot", { format: "png" });
  const shotPath = path.join(OUT, "scene.png");
  fs.writeFileSync(shotPath, Buffer.from(shot.data, "base64"));
  console.log(`\nscreenshot -> ${shotPath} (${fs.statSync(shotPath).size} bytes)`);

  // A second shot from the POI view to confirm selection moves the camera.
  await cdp.send("Runtime.evaluate", { expression: `window.__WEST_LAKE__?.selectPoi('santanyinyue')` });
  await sleep(4500);
  const shot2 = await cdp.send("Page.captureScreenshot", { format: "png" });
  const shotPath2 = path.join(OUT, "scene-poi.png");
  fs.writeFileSync(shotPath2, Buffer.from(shot2.data, "base64"));
  console.log(`screenshot -> ${shotPath2} (${fs.statSync(shotPath2).size} bytes)`);

  // Evening mode shot.
  await cdp.send("Runtime.evaluate", { expression: `window.__WEST_LAKE__?.toggleDaylight()` });
  await sleep(2500);
  const shot3 = await cdp.send("Page.captureScreenshot", { format: "png" });
  const shotPath3 = path.join(OUT, "scene-evening.png");
  fs.writeFileSync(shotPath3, Buffer.from(shot3.data, "base64"));
  console.log(`screenshot -> ${shotPath3} (${fs.statSync(shotPath3).size} bytes)`);

  // Read final stats.
  const stats = await cdp.send("Runtime.evaluate", {
    expression: `document.getElementById('stats')?.textContent?.trim() || ''`,
    returnByValue: true,
  });

  console.log("\n=== CONSOLE LOG ===");
  for (const l of consoleLogs.slice(-60)) console.log(`  [${l.level}] ${l.text.slice(0, 300)}`);

  console.log("\n=== PAGE ERRORS ===");
  if (pageErrors.length === 0) console.log("  (none)");
  for (const e of pageErrors) console.log(`  ${e.text} ${e.description}`.slice(0, 600));

  console.log("\n=== FAILED REQUESTS ===");
  if (failedRequests.length === 0) console.log("  (none)");
  for (const f of failedRequests) console.log(`  ${f.type} ${f.error}`);

  console.log(`\n=== STATS ELEMENT ===\n  ${stats.result.value}`);

  fs.writeFileSync(
    path.join(OUT, "report.json"),
    JSON.stringify({ readyState, consoleLogs, pageErrors, failedRequests }, null, 2)
  );

  const errorCount = pageErrors.length + consoleLogs.filter((l) => l.level === "error").length;
  console.log(`\n=== RESULT: ${errorCount === 0 ? "NO ERRORS" : errorCount + " ERROR(S)"} ===`);
  process.exit(0);
})().catch((e) => {
  console.error("HARNESS FAILURE:", e);
  process.exit(2);
});
