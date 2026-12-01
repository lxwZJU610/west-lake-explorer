// Task F: the verification camera set phase two explicitly requires.
//
// Phase two, section 八 asks for at least these views:
//   1. 全湖俯视图        — shoreline outline, islands, spatial relations
//   2. 高空斜视全景      — hills, shore, islands, surroundings continuity
//   3. 接近水面的低空镜头 — water/land interface, island rims, shoreline seams
//   4. 苏堤/白堤附近镜头  — causeway to terrain and water connection
//   5. 主要景点附近镜头   — landmark placement and ground relationship intact
//
// This complements the existing `cdp-stage2-shots.mjs`, which targets the stage-two
// MATERIAL/vegetation views. These are the geometry-verification views.
//
// Run: node tools/cdp-stage2-geometry-shots.mjs [cdp] [url] [outDir] [label]
import fs from "node:fs";
import path from "node:path";

const CDP = process.argv[2] || "http://127.0.0.1:9333";
const URL = process.argv[3] || "http://127.0.0.1:4173/?quality=medium";
const OUT = process.argv[4] || "artifacts/stage2-geometry";
const LABEL = process.argv[5] || "after";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    ws.addEventListener("message", (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id !== undefined && this.pending.has(m.id)) {
        const { resolve, reject } = this.pending.get(m.id);
        this.pending.delete(m.id);
        m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
      }
    });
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
      }, 300000);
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

// Each entry: [file name, description, body executed inside the page].
// `poi(id)` returns a POI position; `r` is the camera rig.
const SHOTS = [
  [
    "01-lake-top",
    "全湖俯视图 — 湖岸轮廓、岛屿、主要空间关系",
    `
      r.controls.target.set(0, 0, 0);
      r.camera.position.set(0, 4300, 1);
      r.controls.update();
      r.camera.position.set(0, 4300, 1);
      r.camera.lookAt(0, 0, 0);`,
  ],
  [
    "02-aerial-oblique",
    "高空斜视全景 — 山体、湖岸、岛屿、周边地形连续性",
    `
      r.controls.target.set(0, 0, 0);
      r.camera.position.set(-2200, 1500, 2800);
      r.controls.update();
      r.camera.position.set(-2200, 1500, 2800);
      r.camera.lookAt(0, 0, 0);`,
  ],
  [
    "03-low-water",
    "接近水面的低空镜头 — 水陆交界、岛屿边缘、岸线接缝",
    `
      const p = poi("santanyinyue");
      r.controls.target.set(p.x, 3, p.z);
      r.camera.position.set(p.x + 200, 12, p.z + 270);
      r.controls.update();
      r.camera.position.set(p.x + 200, 12, p.z + 270);
      r.camera.lookAt(p.x, 3, p.z);`,
  ],
  [
    "04-baidi",
    "白堤附近镜头 — 堤道与地形、水面的衔接",
    `
      const p = poi("baidi");
      r.controls.target.set(p.x, 4, p.z);
      r.camera.position.set(p.x - 170, 44, p.z + 340);
      r.controls.update();
      r.camera.position.set(p.x - 170, 44, p.z + 340);
      r.camera.lookAt(p.x, 4, p.z);`,
  ],
  [
    "05-sudi",
    "苏堤附近镜头 — 堤道与地形、水面、植被的衔接",
    `
      const p = poi("sudi");
      r.controls.target.set(p.x, 4, p.z);
      r.camera.position.set(p.x + 350, 62, p.z + 210);
      r.controls.update();
      r.camera.position.set(p.x + 350, 62, p.z + 210);
      r.camera.lookAt(p.x, 4, p.z);`,
  ],
  [
    "06-leifeng",
    "主要景点：雷峰塔 — 定位与地面关系",
    `
      const p = poi("leifeng");
      r.controls.target.set(p.x, 34, p.z);
      r.camera.position.set(p.x + 155, 64, p.z + 225);
      r.controls.update();
      r.camera.position.set(p.x + 155, 64, p.z + 225);
      r.camera.lookAt(p.x, 34, p.z);`,
  ],
  [
    "07-island-rim",
    "岛屿边缘近景 — 岛缘与水面接触",
    `
      const p = poi("huxinting");
      r.controls.target.set(p.x, 1, p.z);
      r.camera.position.set(p.x + 64, 10, p.z + 90);
      r.controls.update();
      r.camera.position.set(p.x + 64, 10, p.z + 90);
      r.camera.lookAt(p.x, 1, p.z);`,
  ],
];

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const list = await (await fetch(CDP + "/json/list")).json();
  for (const t of list) {
    if (t.type === "page") {
      try {
        await fetch(CDP + "/json/close/" + t.id);
      } catch {
        /* ignore */
      }
    }
  }
  await sleep(1200);
  const res = await fetch(CDP + "/json/new?about:blank", { method: "PUT" });
  const tab = await res.json();
  const cdp = await connect(tab.webSocketDebuggerUrl);
  const ev = async (expression) => {
    const r = await cdp.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 800));
    return r.result?.value;
  };

  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 1600,
    height: 1000,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await cdp.send("Page.navigate", { url: URL });
  for (let i = 0; i < 400; i++) {
    await sleep(500);
    const ready = await ev(
      `(() => { const s = document.getElementById("loading-screen");
        return !!(s && (s.hidden || s.classList.contains("is-hidden"))); })()`
    );
    if (ready) break;
  }
  await sleep(2500);

  // Hide the UI chrome, keep the 3D view clean. Labels stay on: landmark placement is
  // one of the things this set verifies.
  await ev(`(() => {
    const s = document.createElement("style");
    s.textContent = "#hud,#panel-pois,#poi-info,#stats,#attribution,#help-panel," +
                    "#export-panel{display:none!important}";
    document.head.appendChild(s);
    return 1;
  })()`);
  await ev(`window.__WEST_LAKE__.debug.setAll(false)`);

  const poiCount = await ev(`(() => {
    window.__SHOT_POI__ = {};
    for (const p of window.__WEST_LAKE__.pois()) window.__SHOT_POI__[p.id] = p.position;
    return Object.keys(window.__SHOT_POI__).length;
  })()`);
  console.log(`POI 数量: ${poiCount}`);

  for (const [name, desc, body] of SHOTS) {
    const ok = await ev(`(() => {
      const r = window.__WEST_LAKE_RIG__;
      if (!r) return false;
      r.cancelFlight();
      const poi = (id) => {
        const p = window.__SHOT_POI__[id];
        if (p) return p;
        const all = Object.values(window.__SHOT_POI__);
        return all.length ? all[0] : { x: 0, y: 0, z: 0 };
      };
      ${body}
      return true;
    })()`);

    await sleep(3200);
    let prev = null;
    let last = null;
    for (let i = 0; i < 26; i++) {
      await sleep(340);
      const shot = await cdp.send("Page.captureScreenshot", { format: "png" });
      last = shot.data;
      const luma = await ev(
        "(async()=>{const i=new Image();i.src='data:image/png;base64," +
          last +
          "';await i.decode();const c=document.createElement('canvas');c.width=120;c.height=76;" +
          "const x=c.getContext('2d');x.drawImage(i,0,0,120,76);const d=x.getImageData(0,0,120,76).data;" +
          "let L=0,n=0;for(let k=0;k<d.length;k+=4){L+=(d[k]+d[k+1]+d[k+2])/3;n++;}return +(L/n).toFixed(2);})()"
      );
      if (typeof luma === "number" && luma > 10 && prev !== null && Math.abs(luma - prev) < 2.5) break;
      prev = luma;
    }
    fs.writeFileSync(path.join(OUT, `${LABEL}-${name}.png`), Buffer.from(last, "base64"));
    console.log(`  ${ok ? "OK " : "FAIL"} ${name.padEnd(18)} ${desc}`);
  }

  const stats = await ev(`(() => {
    const r = window.__WEST_LAKE_RENDERER__;
    const info = window.__WEST_LAKE__.renderInfo();
    return {
      drawCalls: r.info.render.calls,
      triangles: r.info.render.triangles,
      pixelRatio: info ? info.pixelRatio : null,
      canvas: info ? info.canvasWidth + "x" + info.canvasHeight : null,
    };
  })()`);
  console.log("\nrender info: " + JSON.stringify(stats));
  console.log(`wrote ${SHOTS.length} shots to ${OUT}`);
  process.exit(0);
})().catch((e) => {
  console.error("FAIL:", e.message || e);
  process.exit(2);
});
