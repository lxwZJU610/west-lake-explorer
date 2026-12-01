// Definitive isolation: hide EVERY mesh and instanced mesh, then add back one
// group at a time. This pins the artefact to a specific object beyond doubt.
const CDP = process.argv[2] || "http://127.0.0.1:9333";
const URL = process.argv[3] || "http://127.0.0.1:4173/";
const OUT = process.argv[4] || "artifacts/isolation2";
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
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  await cdp.send("Page.navigate", { url: URL });
  for (let i = 0; i < 60; i++) {
    await sleep(1000);
    if (await ev(cdp, `!!window.__WEST_LAKE__`)) {
      if (await ev(cdp, `(()=>{const s=document.getElementById('loading-screen');return !s||s.hidden||s.classList.contains('is-hidden');})()`)) break;
    }
  }
  await sleep(1500);

  await ev(cdp, `(()=>{const l=document.getElementById('btn-daylight')?.textContent||'';if(l.includes('暮'))window.__WEST_LAKE__.toggleDaylight();})()`);
  await ev(cdp, `(() => {
    const rig = window.__WEST_LAKE_RIG__;
    rig.cancelFlight();
    rig.camera.position.set(300, 22, 700);
    rig.controls.target.set(-200, 4, 120);
    rig.controls.update();
    return 'ok';
  })()`);
  await sleep(1200);

  const shot = async (name) => {
    const s = await cdp.send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(s.data, "base64"));
    console.log("shot", name);
  };

  // Inventory every renderable with an index, so we can toggle exactly one.
  const inventory = JSON.parse(await ev(cdp, `(() => {
    const root = window.__WEST_LAKE_SCENE__;
    const list = [];
    root.traverse((o) => {
      if (!o.isMesh && !o.isInstancedMesh) return;
      list.push({ name: o.name || o.type, inst: !!o.isInstancedMesh, count: o.count || 0 });
    });
    return JSON.stringify(list);
  })()`));
  console.log("renderables:", inventory.length);
  const counts = {};
  for (const r of inventory) counts[r.name] = (counts[r.name] || 0) + 1;
  console.log("distinct names:", Object.keys(counts).length);

  // Hide ALL renderables.
  await ev(cdp, `(() => { window.__WEST_LAKE_SCENE__.traverse(o => { if (o.isMesh || o.isInstancedMesh) o.visible = false; }); })()`);
  await sleep(900);
  await shot("00-nothing");

  // Show only the water.
  await ev(cdp, `(() => { window.__WEST_LAKE_SCENE__.traverse(o => { if (o.name === 'lake-water') o.visible = true; }); })()`);
  await sleep(900);
  await shot("01-water-only");

  // Show water + vegetation.
  await ev(cdp, `(() => { window.__WEST_LAKE_SCENE__.traverse(o => { if (o.isInstancedMesh) o.visible = true; }); })()`);
  await sleep(900);
  await shot("02-water-plus-instanced");

  // Show everything again.
  await ev(cdp, `(() => { window.__WEST_LAKE_SCENE__.traverse(o => { if (o.isMesh || o.isInstancedMesh) o.visible = true; }); })()`);
  await sleep(900);
  await shot("03-all");

  process.exit(0);
})().catch((e) => { console.error("FAIL:", e); process.exit(2); });
