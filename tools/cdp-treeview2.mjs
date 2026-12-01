// Find the real world position of the causeway deck and frame it closely, so
// the tree and paving quality can actually be judged.
const CDP = process.argv[2] || "http://127.0.0.1:9333";
const URL = process.argv[3] || "http://127.0.0.1:4173/";
const OUT = process.argv[4] || "artifacts/treeview2";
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
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 500));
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
  for (let i = 0; i < 90; i++) {
    await sleep(1000);
    if (await ev(cdp, `!!window.__WEST_LAKE__`)) {
      const h = await ev(cdp, `(()=>{const s=document.getElementById('loading-screen');return !s||s.hidden||s.classList.contains('is-hidden');})()`);
      if (h) break;
    }
  }
  await sleep(2000);
  await ev(cdp, `(()=>{const l=document.getElementById('btn-daylight')?.textContent||'';if(l.includes('暮'))window.__WEST_LAKE__.toggleDaylight();})()`);
  await sleep(600);

  // Inspect the actual bounds of the sudi causeway mesh and the willow instances.
  const info = await ev(cdp, `(() => {
    const root = window.__WEST_LAKE_SCENE__;
    const out = {};
    root.traverse(o => {
      if (o.name === 'causeway-sudi') {
        o.geometry.computeBoundingBox();
        const bb = o.geometry.boundingBox;
        out.sudi = { min: [bb.min.x, bb.min.y, bb.min.z], max: [bb.max.x, bb.max.y, bb.max.z] };
      }
      if (o.isInstancedMesh && o.name.startsWith('柳树')) {
        const arr = o.instanceMatrix.array;
        const pts = [];
        for (let i = 0; i < o.count; i += Math.max(1, Math.floor(o.count / 300))) {
          pts.push([+arr[i*16+12].toFixed(0), +arr[i*16+13].toFixed(1), +arr[i*16+14].toFixed(0)]);
        }
        // Pick the willow closest to the sudi centreline mid.
        out.willowsSample = pts.slice(0, 6);
        out.willowCount = o.count;
      }
    });
    return JSON.stringify(out, null, 1);
  })()`);
  console.log(info);

  // Choose a camera based on the sudi bbox centre.
  const parsed = JSON.parse(info);
  let cx = -300, cz = 100;
  if (parsed.sudi) {
    cx = (parsed.sudi.min[0] + parsed.sudi.max[0]) / 2;
    cz = (parsed.sudi.min[2] + parsed.sudi.max[2]) / 2;
  }
  console.log(`sudi centre ~ (${cx.toFixed(0)}, ${cz.toFixed(0)})`);

  const shots = [
    ["01-deck-close", cx + 60, 12, cz + 40, cx, 3, cz],
    ["02-deck-along", cx, 9, cz + 120, cx, 3, cz - 60],
    ["03-trees-above", cx + 120, 55, cz + 90, cx, 6, cz],
    ["04-willow-detail", cx + 25, 8, cz + 20, cx, 7, cz],
  ];
  for (const [name, x, y, z, tx, ty, tz] of shots) {
    await ev(cdp, `(() => {
      const rig = window.__WEST_LAKE_RIG__;
      rig.cancelFlight();
      rig.camera.position.set(${x}, ${y}, ${z});
      rig.controls.target.set(${tx}, ${ty}, ${tz});
      rig.controls.update();
      return 'ok';
    })()`);
    await sleep(900);
    const s = await cdp.send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(s.data, "base64"));
    console.log("shot", name);
  }
  process.exit(0);
})().catch((e) => { console.error("FAIL:", e); process.exit(2); });
