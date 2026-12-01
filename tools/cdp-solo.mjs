// Show EXACTLY ONE renderable at a time and screenshot it. The object that
// produces the giant green sheets will be immediately obvious, with no guessing.
const CDP = process.argv[2] || "http://127.0.0.1:9333";
const URL = process.argv[3] || "http://127.0.0.1:4173/";
const OUT = process.argv[4] || "artifacts/solo";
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
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 960, height: 540, deviceScaleFactor: 1, mobile: false });
  await cdp.send("Page.navigate", { url: URL });
  for (let i = 0; i < 60; i++) {
    await sleep(1000);
    if (await ev(cdp, `!!window.__WEST_LAKE__`)) {
      if (await ev(cdp, `(()=>{const s=document.getElementById('loading-screen');return !s||s.hidden||s.classList.contains('is-hidden');})()`)) break;
    }
  }
  await sleep(1500);

  // Day, lake-level camera pointed at the artefact area.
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

  // Give every renderable a stable index.
  await ev(cdp, `(() => {
    const root = window.__WEST_LAKE_SCENE__;
    window.__SOLO_LIST__ = [];
    root.traverse((o) => {
      if (!o.isMesh && !o.isInstancedMesh) return;
      window.__SOLO_LIST__.push(o);
    });
    return window.__SOLO_LIST__.length;
  })()`);

  const total = await ev(cdp, `window.__SOLO_LIST__.length`);
  console.log("renderables:", total);

  const shot = async (name) => {
    const s = await cdp.send("Page.captureScreenshot", { format: "png" });
    const p = path.join(OUT, `${name}.png`);
    fs.writeFileSync(p, Buffer.from(s.data, "base64"));
    return fs.statSync(p).size;
  };

  // Show only one object at a time.
  for (let i = 0; i < total; i++) {
    const name = await ev(cdp, `(() => {
      const list = window.__SOLO_LIST__;
      const root = window.__WEST_LAKE_SCENE__;
      root.traverse(o => { if (o.isMesh || o.isInstancedMesh) o.visible = false; });
      const o = list[${i}];
      if (!o) return null;
      o.visible = true;
      // Also show all ancestors so it is actually rendered.
      let p = o.parent;
      while (p) { p.visible = true; p = p.parent; }
      return o.name || o.type;
    })()`);
    if (name === null) continue;
    await sleep(220);
    const size = await shot(`solo-${String(i).padStart(3, "0")}-${name.replace(/[^\w\u4e00-\u9fa5-]/g, "_")}`);
    console.log(`${i}: ${name} -> ${size} B`);
  }

  process.exit(0);
})().catch((e) => { console.error("FAIL:", e); process.exit(2); });
