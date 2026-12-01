// Decisive group test: water is always on layer 1. Each candidate CATEGORY is
// put on its own layer, and the camera renders water + exactly one category.
// The layer the slabs appear with is the culprit.
const CDP = process.argv[2] || "http://127.0.0.1:9333";
const URL = process.argv[3] || "http://127.0.0.1:4173/";
const OUT = process.argv[4] || "artifacts/groups";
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
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); rej(new Error("timeout")); } }, 120000);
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
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 700));
  return r.result?.value;
};

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const res = await fetch(`${CDP}/json/new?about:blank`, { method: "PUT" });
  const t = await res.json();
  const cdp = await connect(t.webSocketDebuggerUrl);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1024, height: 576, deviceScaleFactor: 1, mobile: false });
  await cdp.send("Page.navigate", { url: URL });
  for (let i = 0; i < 60; i++) {
    await sleep(1000);
    if (await ev(cdp, `!!window.__WEST_LAKE__`)) {
      const h = await ev(cdp, `(()=>{const s=document.getElementById('loading-screen');return !s||s.hidden||s.classList.contains('is-hidden');})()`);
      if (h) break;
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

  // Assign: layer 1 = water; layers 2..N = categories by name pattern.
  const setup = await ev(cdp, `(() => {
    const root = window.__WEST_LAKE_SCENE__;
    const cam = window.__WEST_LAKE_RIG__.camera;

    const CATS = [
      { idx: 2, label: 'terrain',        test: n => n === 'basin' || n === 'lakebed' || n === 'distant-hills' || n.startsWith('island-skirt') },
      { idx: 3, label: 'veg-near',       test: n => /-near/.test(n) },
      { idx: 4, label: 'veg-far',        test: n => /-far/.test(n) },
      { idx: 5, label: 'veg-other',      test: n => n === '草丛' || n === 'shoreline-rocks' },
      { idx: 6, label: 'buildings',      test: n => /^(leifeng|baochu|bridge|santan|huxinting|pavilion|causeway)/.test(n) },
      { idx: 7, label: 'sky',            test: n => n === 'sky-dome' },
      { idx: 8, label: 'unnamed-mesh',   test: n => n === 'Mesh' },
    ];

    const assigned = {};
    root.traverse(o => {
      if (!(o.isMesh || o.isInstancedMesh)) return;
      const n = o.name || o.type;
      if (n === 'lake-water') { o.layers.set(1); return; }
      const cat = CATS.find(c => c.test(n));
      if (cat) {
        o.layers.set(cat.idx);
        assigned[cat.label] = (assigned[cat.label] || 0) + 1;
      } else {
        o.layers.set(9);
        assigned['OTHER'] = (assigned['OTHER'] || 0) + 1;
        assigned['OTHER_names'] = (assigned['OTHER_names'] || []).concat(n).slice(0, 12);
      }
    });
    cam.layers.set(1);
    return JSON.stringify(assigned);
  })()`);
  console.log("assigned:", setup);

  const shot = async (name) => {
    const s = await cdp.send("Page.captureScreenshot", { format: "png" });
    const p = path.join(OUT, `${name}.png`);
    fs.writeFileSync(p, Buffer.from(s.data, "base64"));
    console.log("shot", name, fs.statSync(p).size);
  };

  const show = async (layers) => {
    await ev(cdp, `(() => {
      const cam = window.__WEST_LAKE_RIG__.camera;
      cam.layers.set(0);
      ${layers.map((l) => `cam.layers.enable(${l});`).join("\n      ")}
      return 'ok';
    })()`);
    await sleep(800);
  };

  // Water only.
  await show([1]);
  await shot("00-water");

  for (const [idx, label] of [[2,'terrain'],[3,'veg-near'],[4,'veg-far'],[5,'veg-other'],[6,'buildings'],[8,'unnamed-mesh'],[9,'other']]) {
    await show([1, idx]);
    await shot(`${String(idx).padStart(2,'0')}-water-plus-${label}`);
  }

  // Everything.
  await ev(cdp, `(() => { window.__WEST_LAKE_RIG__.camera.layers.enableAll(); return 'ok'; })()`);
  await sleep(800);
  await shot("99-all");

  process.exit(0);
})().catch((e) => { console.error("FAIL:", e); process.exit(2); });
