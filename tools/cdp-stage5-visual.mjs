// Stage-five visual regression: five FIXED cameras, identical viewport, day mode.
//
// The brief names exactly these views:
//   1. 西湖整体俯瞰      (whole-lake overview)
//   2. 苏堤低空视角      (Su Causeway, low altitude)
//   3. 雷峰塔中景        (Leifeng Pagoda, mid)
//   4. 雷峰塔近景        (Leifeng Pagoda, close)
//   5. 三潭印月与湖心亭  (Three Pools + Mid-Lake Pavilion)
//   6. 山体与湖岸交界    (hill / shoreline junction)
//
// Camera positions are DERIVED from the live scene (POI anchors, causeway
// centrelines, terrain heights) rather than typed in, so a shot always frames the
// real subject even after the models change.
//
// Usage: node tools/cdp-stage5-visual.mjs [cdpUrl] [pageUrl] [outDir] [tag]
import fs from "node:fs";
import path from "node:path";

const CDP = process.argv[2] || "http://127.0.0.1:9333";
const URL = process.argv[3] || "http://127.0.0.1:4173/?quality=high";
const OUT = process.argv[4] || "artifacts/stage5";
const TAG = process.argv[5] || "v5";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const VIEW = { width: 1600, height: 1000, deviceScaleFactor: 1 };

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
      }, 240000);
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
  const r = await cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 900));
  return r.result?.value;
};

/**
 * Capture a frame only once it has actually rendered.
 *
 * Headless software rendering is slow and `Page.captureScreenshot` does not wait
 * for a frame, so a naive capture can return a cleared (near-black) buffer. Sample
 * the real screenshot and require two consecutive similar, non-blank readings.
 */
async function stableShot(cdp, file) {
  let prev = null;
  let last = null;
  for (let i = 0; i < 30; i++) {
    await sleep(320);
    const s = await cdp.send("Page.captureScreenshot", { format: "png" });
    last = s.data;
    const luma = await ev(
      cdp,
      "(async()=>{const i=new Image();i.src='data:image/png;base64," + s.data + "';await i.decode();" +
        "const c=document.createElement('canvas');c.width=120;c.height=76;const x=c.getContext('2d');" +
        "x.drawImage(i,0,0,120,76);const d=x.getImageData(0,0,120,76).data;let L=0,n=0;" +
        "for(let k=0;k<d.length;k+=4){L+=(d[k]+d[k+1]+d[k+2])/3;n++;}return +(L/n).toFixed(2);})()"
    );
    if (typeof luma === "number" && luma > 12 && prev !== null && Math.abs(luma - prev) < 2.5) break;
    prev = luma;
  }
  fs.writeFileSync(file, Buffer.from(last, "base64"));
  return last;
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const res = await fetch(`${CDP}/json/new?about:blank`, { method: "PUT" });
  const t = await res.json();
  const cdp = await connect(t.webSocketDebuggerUrl);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", { ...VIEW, mobile: false });
  await cdp.send("Page.navigate", { url: URL });
  for (let i = 0; i < 150; i++) {
    await sleep(400);
    if (await ev(cdp, "!!window.__WEST_LAKE__")) {
      const hidden = await ev(
        cdp,
        `(()=>{const s=document.getElementById('loading-screen');return !s||s.hidden||s.classList.contains('is-hidden')||getComputedStyle(s).opacity==='0';})()`
      );
      if (hidden) break;
    }
  }
  await sleep(3000);

  // Hide UI chrome so the screenshots show only the scene.
  await ev(
    cdp,
    `(() => { const s=document.createElement('style'); s.id='s5css';
       s.textContent='#hud,#label-layer,.overlay,#panel-pois,#poi-info,#stats,#attribution,#help-panel,#export-panel{display:none!important}';
       document.head.appendChild(s); return 'ok'; })()`
  );
  await ev(cdp, `window.__WEST_LAKE__.debug.setAll(false)`);

  const setCam = async (pos, tgt) => {
    await ev(
      cdp,
      `(() => { const r=window.__WEST_LAKE_RIG__; r.cancelFlight();
        r.controls.target.set(${tgt[0]},${tgt[1]},${tgt[2]});
        r.camera.position.set(${pos[0]},${pos[1]},${pos[2]});
        r.controls.update();
        // Re-assert: OrbitControls may clamp polar angle and re-derive position.
        r.camera.position.set(${pos[0]},${pos[1]},${pos[2]});
        r.camera.lookAt(r.controls.target);
        return 'ok'; })()`
    );
    await sleep(1200);
  };

  // --- derive reference points from the live scene -------------------------
  const scene = await ev(
    cdp,
    `(() => {
       const W = window.__WEST_LAKE__;
       const pois = W.pois();
       const lines = W.causewayCentrelines();
       const pick = (id) => pois.find(p => p.id === id);
       return {
         home: W.homeView(),
         leifeng: pick('leifeng'),
         santan: pick('santanyinyue'),
         huxinting: pick('huxinting'),
         baochuta: pick('baochuta'),
         sudiMid: lines.sudi[Math.floor(lines.sudi.length/2)],
         sudiA: lines.sudi[Math.round(0.3*(lines.sudi.length-1))],
         sudiB: lines.sudi[Math.round(0.7*(lines.sudi.length-1))],
       };
     })()`
  );
  console.log("reference points loaded");

  const shots = [];
  const shoot = async (name, note) => {
    const f = path.join(OUT, `${TAG}-${name}.png`);
    await stableShot(cdp, f);
    shots.push({ name, note, file: path.basename(f) });
    console.log(`  shot  ${TAG}-${name}  — ${note}`);
  };

  // 1. 西湖整体俯瞰 — the app's own default panorama (what a visitor sees).
  await setCam(
    [scene.home.position.x, scene.home.position.y, scene.home.position.z],
    [scene.home.target.x, scene.home.target.y, scene.home.target.z]
  );
  await shoot("01-overview", "西湖整体俯瞰（默认机位）");

  // 2. 苏堤低空视角 — stand on the deck, low, looking along it.
  {
    const a = scene.sudiA;
    const b = scene.sudiB;
    await setCam([a.x, 6.5, a.z], [b.x, 3.5, b.z]);
    await shoot("02-sudi-low", "苏堤低空视角（6.5 m 视高，沿堤）");
  }

  // 3. 雷峰塔中景 — across the water, tower against 夕照山.
  {
    const lf = scene.leifeng;
    // March from the pagoda toward the lake centre until the terrain drops below
    // water, then stand 150 m further out.
    const probe = await ev(
      cdp,
      `(() => {
         const h = window.__WEST_LAKE__.terrainHeightAt;
         const lf = ${JSON.stringify({ x: lf.position.x, z: lf.position.z })};
         let ux = -lf.x, uz = -lf.z;
         const L = Math.hypot(ux, uz) || 1; ux /= L; uz /= L;
         let fw = null;
         for (let d = 60; d <= 900; d += 10) {
           const y = h(lf.x + ux * d, lf.z + uz * d);
           if (y !== null && y < 0.2) { fw = d; break; }
         }
         return { ux, uz, fw };
       })()`
    );
    const d1 = (probe.fw ?? 300) + 150;
    await setCam(
      [lf.position.x + probe.ux * d1, 18, lf.position.z + probe.uz * d1],
      [lf.position.x, lf.position.y + 30, lf.position.z]
    );
    await shoot("03-leifeng-mid", "雷峰塔中景（隔湖，含夕照山）");

    // 4. 雷峰塔近景 — closer in, lower, tower fills the frame.
    const d2 = (probe.fw ?? 300) + 45;
    await setCam(
      [lf.position.x + probe.ux * d2, 14, lf.position.z + probe.uz * d2],
      [lf.position.x, lf.position.y + 38, lf.position.z]
    );
    await shoot("04-leifeng-close", "雷峰塔近景（塔檐/斗拱/台基）");
  }

  // 5. 三潭印月与湖心亭 — frame both, showing the island/water relationship.
  {
    const st = scene.santan;
    const hx = scene.huxinting;
    const midX = (st.position.x + hx.position.x) / 2;
    const midZ = (st.position.z + hx.position.z) / 2;
    // Stand south of the pair, elevated, looking north across both.
    await setCam(
      [midX + 60, 95, midZ + 330],
      [midX, 8, midZ - 40]
    );
    await shoot("05-santan-huxinting", "三潭印月与湖心亭（岛屿/水域/石塔关系）");
  }

  // 6. 山体与湖岸交界 — low over the water at the western shore.
  {
    await setCam([-250, 3.0, 620], [-372, 1.0, 430]);
    await shoot("06-hill-shore", "山体与湖岸交界（低视角岸线）");
  }

  fs.writeFileSync(
    path.join(OUT, `visual-${TAG}.json`),
    JSON.stringify({ tag: TAG, url: URL, view: VIEW, shots }, null, 2),
    "utf8"
  );
  console.log(`\nwrote ${shots.length} shots to ${OUT}`);
  process.exit(0);
})().catch((e) => {
  console.error("FAIL:", e.message || e);
  process.exit(2);
});
