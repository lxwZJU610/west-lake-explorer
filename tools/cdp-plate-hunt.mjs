// Identify the pale plate by brute force: hide each candidate mesh one at a
// time and screenshot, looking for the one whose removal clears the plate.
const CDP = process.argv[2] || "http://127.0.0.1:9333";
const URL = process.argv[3] || "http://127.0.0.1:4173/";
const OUT = process.argv[4] || "artifacts/plate-hunt";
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
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false });
  await cdp.send("Page.navigate", { url: URL });
  for (let i = 0; i < 90; i++) {
    await sleep(1000);
    if (await ev(cdp, `!!window.__WEST_LAKE__`)) {
      const h = await ev(cdp, `(()=>{const s=document.getElementById('loading-screen');return !s||s.hidden||s.classList.contains('is-hidden');})()`);
      if (h) break;
    }
  }
  await sleep(2000);

  await ev(cdp, `(() => {
    const rig = window.__WEST_LAKE_RIG__;
    rig.cancelFlight();
    rig.camera.position.set(-300, 260, 900);
    rig.controls.target.set(-300, 10, 200);
    rig.controls.update();
    return 'ok';
  })()`);
  // Hide UI so only the 3D content is compared.
  await ev(cdp, `(() => { const h=document.getElementById('hud'); if(h) h.style.display='none'; return 'ok'; })()`);
  await sleep(900);

  const shot = async (name) => {
    const s = await cdp.send("Page.captureScreenshot", { format: "png" });
    const p = path.join(OUT, `${name}.png`);
    fs.writeFileSync(p, Buffer.from(s.data, "base64"));
    return fs.statSync(p).size;
  };

  await shot("00-baseline");

  // Enumerate every renderable with an index and a readable label.
  const list = JSON.parse(await ev(cdp, `(() => {
    const root = window.__WEST_LAKE_SCENE__;
    const out = [];
    root.traverse(o => {
      if (!(o.isMesh || o.isInstancedMesh)) return;
      out.push({
        name: o.name || '(unnamed)',
        parent: o.parent ? (o.parent.name || o.parent.type) : '-',
        mat: o.material && (o.material.name || o.material.type),
      });
    });
    return JSON.stringify(out);
  })()`));

  console.log(`renderables: ${list.length}`);

  // Only test candidates near water level that could be the plate.
  const candidates = JSON.parse(await ev(cdp, `(() => {
    const root = window.__WEST_LAKE_SCENE__;
    root.updateMatrixWorld(true);
    const out = [];
    let idx = -1;
    root.traverse(o => {
      if (!(o.isMesh || o.isInstancedMesh)) return;
      idx++;
      const g = o.geometry;
      if (!g || !g.attributes.position) return;
      g.computeBoundingBox();
      const bb = g.boundingBox.clone();
      bb.applyMatrix4(o.matrixWorld);
      const sy = bb.max.y - bb.min.y;
      const cy = (bb.min.y + bb.max.y) / 2;
      const span = Math.max(bb.max.x - bb.min.x, bb.max.z - bb.min.z);
      if (sy < 8 && cy > -2 && cy < 10 && span > 15 && span < 700) {
        out.push({ idx, name: o.name || '(unnamed)', parent: o.parent ? (o.parent.name || o.parent.type) : '-', span:+span.toFixed(0), cy:+cy.toFixed(1) });
      }
    });
    return JSON.stringify(out);
  })()`));

  console.log("candidates:", JSON.stringify(candidates, null, 1));

  for (const c of candidates) {
    await ev(cdp, `(() => {
      const root = window.__WEST_LAKE_SCENE__;
      let idx = -1;
      root.traverse(o => {
        if (!(o.isMesh || o.isInstancedMesh)) return;
        idx++;
        o.visible = (idx !== ${c.idx});
      });
      return 'ok';
    })()`);
    await sleep(500);
    const size = await shot(`hide-${String(c.idx).padStart(3,"0")}-${c.name.replace(/[^\w-]/g,"_")}`);
    console.log(`hid idx ${c.idx} (${c.name} / ${c.parent}) -> ${size} B`);
    // restore
    await ev(cdp, `(() => { window.__WEST_LAKE_SCENE__.traverse(o => { if (o.isMesh || o.isInstancedMesh) o.visible = true; }); return 'ok'; })()`);
  }

  process.exit(0);
})().catch((e) => { console.error("FAIL:", e); process.exit(2); });
