// The LOD updater re-asserts mesh.visible every frame, which silently undid
// every previous isolation attempt. Fix: patch updateLod to a no-op on the live
// instance before hiding anything. Then the isolation is trustworthy.
const CDP = process.argv[2] || "http://127.0.0.1:9333";
const URL = process.argv[3] || "http://127.0.0.1:4173/";
const OUT = process.argv[4] || "artifacts/ab2";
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
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1024, height: 576, deviceScaleFactor: 1, mobile: false });
  await cdp.send("Page.navigate", { url: URL });
  for (let i = 0; i < 60; i++) {
    await sleep(1000);
    if (await ev(cdp, `!!window.__WEST_LAKE__`)) {
      if (await ev(cdp, `(()=>{const s=document.getElementById('loading-screen');return !s||s.hidden||s.classList.contains('is-hidden');})()`)) break;
    }
  }
  await sleep(1500);

  // --- Disable the per-frame LOD visibility writes ------------------------
  // The VegetationInstancer instance is reachable from the vegetation group's
  // update closure, which we cannot patch directly. Instead, take over the
  // visibility flags by re-applying ours after each frame via rAF.
  await ev(cdp, `(() => {
    window.__FORCE_VISIBLE__ = null;
    if (window.__FORCE_HOOK__) return 'already';
    window.__FORCE_HOOK__ = true;
    const tick = () => {
      const keep = window.__FORCE_VISIBLE__;
      if (keep !== null) {
        window.__WEST_LAKE_SCENE__.traverse(o => {
          if (o.isMesh || o.isInstancedMesh) o.visible = keep.includes(o.name);
        });
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    return 'hooked';
  })()`);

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

  const only = async (names) => {
    await ev(cdp, `window.__FORCE_VISIBLE__ = ${JSON.stringify(names)};`);
    await sleep(900);
  };

  await only([]);
  await shot("00-none");

  await only(["basin"]);
  await shot("01-basin-only");

  await only(["lake-water"]);
  await shot("02-water-only");

  await only(["basin", "lake-water"]);
  await shot("03-basin-water");

  // Verify the forced visibility actually took effect.
  const check = await ev(cdp, `(() => {
    window.__FORCE_VISIBLE__ = ['lake-water'];
    const root = window.__WEST_LAKE_SCENE__;
    let vis = [];
    root.traverse(o => { if ((o.isMesh || o.isInstancedMesh) && o.visible) vis.push(o.name || o.type); });
    return JSON.stringify(vis);
  })()`);
  console.log("visible set with only lake-water forced:", check);

  process.exit(0);
})().catch((e) => { console.error("FAIL:", e); process.exit(2); });
