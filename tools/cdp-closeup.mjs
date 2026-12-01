// Close-up inspection: positions the camera near specific scene features to
// judge geometry/material quality at detail range.
import fs from "node:fs";
import path from "node:path";

const CDP = process.argv[2] || "http://127.0.0.1:9333";
const URL_TO_OPEN = process.argv[3] || "http://127.0.0.1:4173/";
const OUT = process.argv[4] || "artifacts/closeup";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Cdp {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map(); this.handlers = new Map();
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
  on(m, f) { if (!this.handlers.has(m)) this.handlers.set(m, []); this.handlers.get(m).push(f); }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      this.pending.set(id, { resolve: res, reject: rej });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); rej(new Error("timeout " + method)); } }, 90000);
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
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 300));
  return r.result?.value;
};

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const res = await fetch(`${CDP}/json/new?about:blank`, { method: "PUT" });
  const target = await res.json();
  const cdp = await connect(target.webSocketDebuggerUrl);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  await cdp.send("Page.navigate", { url: URL_TO_OPEN });

  for (let i = 0; i < 60; i++) {
    await sleep(1000);
    if (await evalJs(cdp, `!!window.__WEST_LAKE__`)) {
      const hidden = await evalJs(cdp, `(()=>{const s=document.getElementById('loading-screen');return !s||s.hidden||s.classList.contains('is-hidden');})()`);
      if (hidden) break;
    }
  }
  // Ensure daytime.
  await evalJs(cdp, `(()=>{const l=document.getElementById('btn-daylight')?.textContent||'';if(l.includes('暮'))window.__WEST_LAKE__.toggleDaylight();})()`);
  await sleep(1200);

  // Camera placements: [name, camX, camY, camZ, tgtX, tgtY, tgtZ]
  const shots = [
    ["01-sudi-trees", -300, 26, 420, -300, 8, 100],
    ["02-willow-close", -300, 8, 200, -300, 10, 120],
    ["03-leifeng", 760, 60, 1750, 635, 30, 1349],
    ["04-duanqiao", 900, 22, -1560, 821, 4, -1644],
    ["05-santan-pagodas", 350, 10, 690, 245, 3, 560],
    ["06-huxinting", 210, 16, -520, 90, 6, -700],
    ["07-baochuta", -80, 90, -1500, -190, 30, -1720],
    ["08-shoreline", 1300, 12, 600, 600, 4, 300],
  ];

  for (const [name, cx, cy, cz, tx, ty, tz] of shots) {
    await evalJs(cdp, `(() => {
      const rig = window.__WEST_LAKE_RIG__;
      if (!rig) return 'no rig';
      rig.cancelFlight();
      rig.camera.position.set(${cx}, ${cy}, ${cz});
      rig.controls.target.set(${tx}, ${ty}, ${tz});
      rig.controls.update();
      return 'ok';
    })()`);
    await sleep(900);
    const s = await cdp.send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(s.data, "base64"));
    console.log("shot", name);
  }

  console.log("done ->", OUT);
  process.exit(0);
})().catch((e) => { console.error("FAIL:", e); process.exit(2); });
