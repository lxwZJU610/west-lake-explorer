// Stage-two acceptance renders: the fixed "before / after" shot set.
//
// Every viewpoint targets one of the four stage-two subsystems (water, terrain
// material, vegetation, causeways) so the same camera can be re-shot after each
// change and compared side by side. No debug overlays, no UI: these images are
// judged on material and geometry quality.
//
// Usage: node tools/cdp-stage2-shots.mjs [cdpUrl] [pageUrl] [outDir]
import fs from "node:fs";
import path from "node:path";

const CDP = process.argv[2] || "http://127.0.0.1:9333";
// The headless test browser falls back to software rendering, which the
// app (correctly) maps to the lowest quality tier. Acceptance material must
// show the real high-quality path, so the tier is forced explicitly.
const URL = process.argv[3] || "http://127.0.0.1:4173/?quality=high";
const OUT = process.argv[4] || "artifacts/stage2/after";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.h = new Map();
    ws.addEventListener("message", (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id !== undefined && this.pending.has(m.id)) {
        const { resolve, reject } = this.pending.get(m.id);
        this.pending.delete(m.id);
        m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
      } else if (m.method && this.h.has(m.method)) for (const f of this.h.get(m.method)) f(m.params);
    });
  }
  on(m, f) {
    if (!this.h.has(m)) this.h.set(m, []);
    this.h.get(m).push(f);
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      this.pending.set(id, { resolve: res, reject: rej });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          rej(new Error("timeout " + method));
        }
      }, 180000);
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
const ev = async (cdp, expression) => {
  const r = await cdp.send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 800));
  return r.result?.value;
};

/** [name, camera, target, note] */
const SHOTS = [
  // --- water -------------------------------------------------------------
  ["10-water-open", { x: 260, y: 14, z: 780 }, { x: -180, y: 6, z: 240 }, "开阔湖面：颜色变化、波纹、镜面高光"],
  ["11-water-shore", { x: -250, y: 5, z: 620 }, { x: -372, y: 1.2, z: 430 }, "水陆交界：垂直切面 / 材质断层"],
  ["12-water-reflection", { x: 700, y: 9, z: 480 }, { x: 470, y: 26, z: 1100 }, "向光反射：山体与塔的倒影"],
  // --- terrain material --------------------------------------------------
  ["20-hills-mid", { x: 240, y: 150, z: -260 }, { x: -1150, y: 110, z: -1000 }, "中景山体：色块、碎斑、坡度材质"],
  ["21-hills-close", { x: -700, y: 120, z: 620 }, { x: -1250, y: 55, z: 900 }, "近景山坡：草地/裸土/岩石过渡"],
  ["22-hills-far", { x: 900, y: 420, z: 900 }, { x: -1500, y: 200, z: -1600 }, "远景山脊：细节密度与重复感"],
  // --- vegetation --------------------------------------------------------
  ["30-foliage-close", { x: -350, y: 4, z: 352 }, { x: -372, y: 3.5, z: 432 }, "近景树冠：黑叶、缺面、轮廓"],
  ["31-trees-causeway", { x: -300, y: 22, z: 250 }, { x: -360, y: 3, z: 430 }, "苏堤行道树：间距/朝向/冠幅变化"],
  ["32-trees-hill", { x: -300, y: 60, z: -700 }, { x: -700, y: 40, z: -950 }, "山坡林：疏密与层次"],
  // --- causeways ---------------------------------------------------------
  ["40-sudi-deck", { x: -392, y: 4.2, z: 520 }, { x: -330, y: 2.4, z: 200 }, "苏堤路面：宽度/颜色/护坡/树穿路"],
  ["41-sudi-aerial", { x: -760, y: 190, z: -200 }, { x: -350, y: 0, z: 520 }, "苏堤鸟瞰：堤岸尺度与节奏"],
  ["42-baidi", { x: 300, y: 26, z: -880 }, { x: 620, y: 2, z: -1400 }, "白堤：堤岸尺度、护坡、桥梁"],
  // --- overall -----------------------------------------------------------
  ["50-panorama", { x: 620, y: 780, z: 1620 }, { x: -120, y: 0, z: -180 }, "全景鸟瞰"],
  ["51-evening", { x: 260, y: 30, z: 780 }, { x: -400, y: 40, z: -300 }, "傍晚光照一致性"],
];

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const res = await fetch(`${CDP}/json/new?about:blank`, { method: "PUT" });
  const target = await res.json();
  const cdp = await connect(target.webSocketDebuggerUrl);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  const errors = [];
  cdp.on("Runtime.exceptionThrown", (p) => errors.push(p?.exceptionDetails?.text || "exception"));
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 1600,
    height: 1000,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await cdp.send("Page.navigate", { url: URL });

  for (let i = 0; i < 120; i++) {
    await sleep(1000);
    if (await ev(cdp, "!!window.__WEST_LAKE__")) {
      const hidden = await ev(
        cdp,
        `(()=>{const s=document.getElementById('loading-screen');return !s||s.hidden||s.classList.contains('is-hidden');})()`
      );
      if (hidden) break;
    }
  }
  await sleep(2500);
  await ev(
    cdp,
    `(() => { const s=document.createElement('style'); s.id='shot-css';
       s.textContent='#hud,#label-layer,#toast,.overlay{display:none !important}';
       document.head.appendChild(s);
       // Hide the geographic verification overlay: it is a debugging aid, and
       // leaving it on puts cyan/red marker ribbons through every acceptance
       // frame (which is exactly what happened here).
       if (window.__WEST_LAKE__ && window.__WEST_LAKE__.debug) {
         window.__WEST_LAKE__.debug.setAll(false);
       }
       return 'ok'; })()`
  );

  const setCam = async (cam, tgt) => {
    await ev(
      cdp,
      `(() => { const r = window.__WEST_LAKE_RIG__; r.cancelFlight();
         r.camera.position.set(${cam.x}, ${cam.y}, ${cam.z});
         r.controls.target.set(${tgt.x}, ${tgt.y}, ${tgt.z});
         r.controls.update(); return 'ok'; })()`
    );
    await sleep(900);
  };

  for (const [name, cam, tgt, note] of SHOTS) {
    const evening = name === "51-evening";
    // Make sure the lighting mode matches the shot.
    const isEvening = await ev(
      cdp,
      `(document.getElementById('btn-daylight')?.textContent || '').includes('暮')`
    );
    if (evening !== isEvening) {
      await ev(cdp, `window.__WEST_LAKE__.toggleDaylight()`);
      await sleep(600);
    }
    await setCam(cam, tgt);
    const s = await cdp.send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(s.data, "base64"));
    console.log(`shot ${name.padEnd(20)} ${note}`);
  }

  const stats = await ev(
    cdp,
    `(() => { const r = window.__WEST_LAKE_RENDERER__;
       return r ? { calls: r.info.render.calls, tris: r.info.render.triangles } : null; })()`
  );
  console.log("render info:", JSON.stringify(stats));
  console.log("runtime errors:", errors.length);
  fs.writeFileSync(
    path.join(OUT, "shots.json"),
    JSON.stringify({ shots: SHOTS.map(([name, cam, tgt, note]) => ({ name, cam, tgt, note })), stats, errors }, null, 2),
    "utf8"
  );
  process.exit(errors.length ? 1 : 0);
})().catch((e) => {
  console.error("FAIL:", e);
  process.exit(2);
});
