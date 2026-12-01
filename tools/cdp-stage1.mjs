// Stage-1 acceptance views: overhead, low-altitude, and key landmark shots.
// These are the images used to judge whether the geographic skeleton is right.
const CDP = process.argv[2] || "http://127.0.0.1:9333";
const URL = process.argv[3] || "http://127.0.0.1:4173/";
const OUT = process.argv[4] || "artifacts/stage1";
import fs from "node:fs";
import path from "node:path";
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
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); rej(new Error("timeout " + method)); } }, 120000);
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
  fs.mkdirSync(OUT, { recursive: true });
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
  await ev(cdp, `(()=>{const l=document.getElementById('btn-daylight')?.textContent||'';if(l.includes('暮'))window.__WEST_LAKE__.toggleDaylight();})()`);
  // Hide the label layer so it does not obscure the geography in acceptance shots.
  await ev(cdp, `(() => { const l=document.getElementById('label-layer'); if(l) l.style.display='none'; return 'ok'; })()`);
  await ev(cdp, `(() => { const b=document.getElementById('btn-labels'); if(b) b.click(); return 'ok'; })()`);
  await sleep(600);

  const shots = [
    // name, camX, camY, camZ, tgtX, tgtY, tgtZ
    ["01-overhead", 0, 3400, 900, 0, 0, 0],
    ["02-overhead-high", 0, 5200, 1400, 0, 0, 0],
    ["03-low-altitude", 900, 420, 1500, -200, 30, -200],
    ["04-sudi", -300, 260, 900, -300, 10, 200],
    ["05-leifeng", 900, 180, 1750, 636, 40, 1347],
    ["06-baidi-duanqiao", 700, 200, -1300, 820, 10, -1650],
    ["07-gushan", 500, 240, -600, -60, 20, -910],
    ["08-santan", 600, 200, 900, 210, 5, 545],
    ["09-lake-wide", 1500, 600, 1800, -300, 20, -200],
  ];

  for (const [name, cx, cy, cz, tx, ty, tz] of shots) {
    await ev(cdp, `(() => {
      const rig = window.__WEST_LAKE_RIG__;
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

  // Report scene stats alongside the shots.
  const stats = await ev(cdp, `(() => {
    const el = document.getElementById('stats');
    return el ? el.textContent.replace(/\\s+/g, ' ').trim() : '';
  })()`);
  console.log("\nscene stats:", stats);
  process.exit(0);
})().catch((e) => { console.error("FAIL:", e); process.exit(2); });
