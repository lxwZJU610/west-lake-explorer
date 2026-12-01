// Stage-four acceptance shots: the SAME fixed cameras before and after the
// lighting / camera / UI pass, so every claim can be diffed rather than argued.
//
// Usage: node tools/cdp-stage4-shots.mjs [cdpUrl] [pageUrl] [outDir] [tag]
//   tag defaults to "after"; pass "before" to capture the baseline.
import fs from "node:fs";
import path from "node:path";

const CDP = process.argv[2] || "http://127.0.0.1:9333";
const URL = process.argv[3] || "http://127.0.0.1:4173/?quality=high";
const OUT = process.argv[4] || "artifacts/stage4";
const TAG = process.argv[5] || "after";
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

const results = { passed: 0, failed: 0, failures: [] };
function check(name, ok, detail = "") {
  if (ok) {
    results.passed++;
    console.log(`  PASS  ${name}${detail ? "  (" + detail + ")" : ""}`);
  } else {
    results.failed++;
    results.failures.push(`${name} — ${detail}`);
    console.log(`  FAIL  ${name}${detail ? "  (" + detail + ")" : ""}`);
  }
}

// The five fixed viewpoints the brief asks for: panorama, 苏堤, 雷峰塔, plus the
// two new independent views (overview / causeway walk) so the set is explicit.
const CAMERAS = {
  // Default panorama: the view a first-time visitor gets. Chosen to hold the lake,
  // both causeways, the three islands and the pagoda in one frame.
  "10-panorama-default": null, // filled from the app's own default view
  // High overview: reads the whole lake and its relation to the hills.
  "11-overview": { pos: [760, 900, 1760], tgt: [-140, 0, -220] },
  // 苏堤 from the deck, eye height, looking along the causeway.
  "20-sudi-walk": null, // derived from the causeway centreline
  // 雷峰塔: the pagoda against the lake, seen from across the water.
  "30-leifeng-from-lake": null, // derived from the POI anchor
  // 雷峰塔 close, showing the silhouette and eaves.
  "31-leifeng-close": null,
  // Evening panorama from the same fixed point as the default panorama.
  "40-panorama-evening": null,
};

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
        `(()=>{const s=document.getElementById('loading-screen');return !s||s.hidden||s.classList.contains('is-hidden')||getComputedStyle(s).opacity==='0';})()`
      );
      if (hidden) break;
    }
  }
  await sleep(3500);

  /**
   * Wait until `Page.captureScreenshot` returns a non-blank frame.
   *
   * WHY THIS EXISTS
   * ---------------
   * Headless software rendering is slow (~2 fps) and `Page.captureScreenshot`
   * does not wait for a frame: it grabs whatever is in the compositor. On the
   * first capture after a navigation or a camera move the buffer can still be the
   * cleared backbuffer, so the PNG comes out almost black.
   *
   * That is exactly what made one acceptance run report
   * "brightness 15.2 / saturation 0.146" — the pixel checks were correct, the
   * FRAME was blank. Without this guard the suite is flaky, which is worse than
   * failing: a flaky check trains you to re-run until green.
   *
   * Implementation note: the sample is taken from a real screenshot, NOT by
   * `drawImage(webglCanvas)`. Without `preserveDrawingBuffer` the 2D canvas reads
   * an empty buffer and the luminance is always 0, which would make this loop spin
   * until timeout and then still capture a blank frame.
   *
   * Returns the stabilised frame's PNG bytes so the caller does not need to
   * capture again (which could, in principle, land on a different frame).
   */
  const captureStableFrame = async (label = "") => {
    /** Mean luminance of a base64 PNG, measured in-page. */
    const lumaOf = async (pngB64) => {
      const code =
        "(async () => {" +
        "  const img = new Image();" +
        "  img.src = 'data:image/png;base64," + pngB64 + "';" +
        "  await img.decode();" +
        "  const c = document.createElement('canvas');" +
        "  const w = 120, h = 76;" +
        "  c.width = w; c.height = h;" +
        "  const ctx = c.getContext('2d');" +
        "  ctx.drawImage(img, 0, 0, w, h);" +
        "  const d = ctx.getImageData(0, 0, w, h).data;" +
        "  let luma = 0, n = 0;" +
        "  for (let i = 0; i < d.length; i += 4) { luma += (d[i] + d[i+1] + d[i+2]) / 3; n++; }" +
        "  return +(luma / n).toFixed(2);" +
        "})()";
      return ev(cdp, code);
    };

    let prev = null;
    let last = null;
    for (let attempt = 0; attempt < 30; attempt++) {
      await sleep(300);
      const s = await cdp.send("Page.captureScreenshot", { format: "png" });
      last = s.data;
      const luma = await lumaOf(s.data);
      // A blank/cleared buffer sits near 0; a real frame of this scene is 40+.
      if (typeof luma === "number" && luma > 12 && prev !== null && Math.abs(luma - prev) < 2.5) {
        return last;
      }
      prev = luma;
    }
    console.warn(`  warn  ${label}: frame did not stabilise (last luma=${prev})`);
    return last;
  };

  const shoot = async (name) => {
    const png = await captureStableFrame(name);
    fs.writeFileSync(path.join(OUT, `${TAG}-${name}.png`), Buffer.from(png, "base64"));
    console.log(`  shot  ${TAG}-${name}`);
  };
  const setCam = async (pos, tgt) => {
    await ev(
      cdp,
      `(() => { const r=window.__WEST_LAKE_RIG__; r.cancelFlight();
        r.camera.position.set(${pos[0]},${pos[1]},${pos[2]});
        r.controls.target.set(${tgt[0]},${tgt[1]},${tgt[2]});
        r.controls.update(); return 'ok'; })()`
    );
    await sleep(1100);
  };

  // ---- derived camera positions -----------------------------------------
  const home = await ev(cdp, `(() => { const h=window.__WEST_LAKE__.homeView ? window.__WEST_LAKE__.homeView() : null;
    return h; })()`);
  const lines = await ev(cdp, `window.__WEST_LAKE__.causewayCentrelines()`);
  const pois = await ev(cdp, `window.__WEST_LAKE__.pois()`);
  const lf = pois.find((p) => p.id === "leifeng");
  const sudi = lines.sudi;
  const midSudi = (f) => {
    const p = sudi[Math.min(sudi.length - 1, Math.round(f * (sudi.length - 1)))];
    return [p.x, p.z];
  };

  console.log(`\n=== 阶段四固定机位（${TAG}）===`);
  console.log("  home view:", JSON.stringify(home));
  console.log("  雷峰塔 anchor:", JSON.stringify(lf && lf.position));

  // 10 — default panorama, exactly what the app opens with
  if (home && home.position && home.target) {
    await setCam([home.position.x, home.position.y, home.position.z], [home.target.x, home.target.y, home.target.z]);
  }
  await shoot("10-panorama-default");

  // 11 — overview
  await setCam(CAMERAS["11-overview"].pos, CAMERAS["11-overview"].tgt);
  await shoot("11-overview");

  // 20 — 苏堤 walk
  {
    const a = midSudi(0.3);
    const b = midSudi(0.7);
    await setCam([a[0], 3.4, a[1]], [b[0], 3.0, b[1]]);
    await shoot("20-sudi-walk");
  }

  // 30 — 雷峰塔 across the water
  {
    // The camera MUST be over open water and OUTSIDE the hill. A fixed offset from
    // the pagoda anchor put it inside 夕照山 — the shot came out as a wall of grass
    // and tree cards with the tower in the distance.
    //
    // Derive the position instead: march from the pagoda toward the lake centre
    // until the terrain is at lake level, then keep going a little so there is real
    // water in the foreground.
    const probe = await ev(
      cdp,
      `(() => {
         const h = window.__WEST_LAKE__.terrainHeightAt;
         const lf = ${JSON.stringify({ x: lf.position.x, z: lf.position.z })};
         // Direction from the pagoda toward the lake centre (0, 0).
         const dx = -lf.x, dz = -lf.z;
         const len = Math.hypot(dx, dz) || 1;
         const ux = dx / len, uz = dz / len;
         let firstWater = null;
         for (let d = 60; d <= 900; d += 10) {
           const y = h(lf.x + ux * d, lf.z + uz * d);
           if (y !== null && y < 0.2) { firstWater = d; break; }
         }
         return { ux, uz, firstWater };
       })()`
    );
    const dist = (probe.firstWater ?? 300) + 150;
    const px = lf.position.x + probe.ux * dist;
    const pz = lf.position.z + probe.uz * dist;
    await setCam([px, 18, pz], [lf.position.x, lf.position.y + 30, lf.position.z]);
    await shoot("30-leifeng-from-lake");
  }

  // 31 — 雷峰塔 close: low and slightly off-axis, from a position that is actually
  // clear of the hillside (same lake-ward direction as shot 30).
  {
    const probe2 = await ev(
      cdp,
      `(() => {
         const h = window.__WEST_LAKE__.terrainHeightAt;
         const lf = ${JSON.stringify({ x: lf.position.x, z: lf.position.z })};
         const dx = -lf.x, dz = -lf.z;
         const len = Math.hypot(dx, dz) || 1;
         const ux = dx / len, uz = dz / len;
         let firstWater = null;
         for (let d = 60; d <= 900; d += 10) {
           const y = h(lf.x + ux * d, lf.z + uz * d);
           if (y !== null && y < 0.2) { firstWater = d; break; }
         }
         return { ux, uz, firstWater };
       })()`
    );
    // CLOSE, and OVER THE WATER.
    //
    // Two earlier versions of this shot were wrong:
    //   * +55 m and 30 m up  -> a wide landscape, not a close-up;
    //   * +12 m and 26 m up  -> the camera sat on the grass slope BELOW the
    //     shoreline, so the frame was all lawn with no lake at all.
    //
    // The terrain profile from the pagoda toward the lake rises to +33 m before it
    // drops, so "just past the shoreline" is still on a hillside. The camera now
    // stands well out over open water and at lake level +14 m, looking up at the
    // tower: water in the foreground, 夕照山 behind it, pagoda filling the frame.
    const d2 = (probe2.firstWater ?? 200) + 150;
    await setCam(
      [lf.position.x + probe2.ux * d2, 14, lf.position.z + probe2.uz * d2],
      [lf.position.x, 38, lf.position.z]
    );
    await shoot("31-leifeng-close");
  }

  // 40 — evening panorama from the same point as 10
  {
    await ev(cdp, `window.__WEST_LAKE__.toggleDaylight()`);
    await sleep(2200);
    if (home && home.position && home.target) {
      await setCam([home.position.x, home.position.y, home.position.z], [home.target.x, home.target.y, home.target.z]);
    }
    await shoot("40-panorama-evening");
    await ev(cdp, `window.__WEST_LAKE__.toggleDaylight()`);
    await sleep(1200);
  }

  // ---- measurable checks -------------------------------------------------
  console.log("\n=== 光照一致性 ===");
  const light = await ev(
    cdp,
    `(() => {
       const s = window.__WEST_LAKE_SCENE__;
       const r = window.__WEST_LAKE_RENDERER__;
       const out = { lights: [], fog: null, sky: null };
       s.traverse(o => {
         if (o.isLight) out.lights.push({ type: o.type, name: o.name, intensity: +o.intensity.toFixed(3), colour: '#' + o.color.getHexString() });
       });
       out.fog = s.fog ? { type: s.fog.constructor.name, density: s.fog.density, colour: '#' + s.fog.color.getHexString() } : null;
       out.outputColorSpace = r ? r.outputColorSpace : null;
       out.toneMapping = r ? r.toneMapping : null;
       out.toneMappingName = r ? ['NoToneMapping','LinearToneMapping','ReinhardToneMapping','CineonToneMapping','ACESFilmicToneMapping','CustomToneMapping'][r.toneMapping] : null;
       out.exposure = r ? r.toneMappingExposure : null;
       out.envIntensity = s.environmentIntensity;
       out.hasEnv = !!s.environment;
       return out;
     })()`
  );
  console.log("  ", JSON.stringify(light, null, 1).replace(/\n/g, "\n   "));
  check("输出色彩空间为 sRGB", light.outputColorSpace === "srgb", String(light.outputColorSpace));
  check("使用 ACES 电影级色调映射", light.toneMappingName === "ACESFilmicToneMapping", String(light.toneMappingName));
  check("曝光在合理区间 0.8–1.6", light.exposure >= 0.8 && light.exposure <= 1.6, String(light.exposure));
  check("存在主方向光 + 环境光", light.lights.some((l) => l.type === "DirectionalLight") && light.lights.some((l) => l.type === "AmbientLight"));
  check("存在环境贴图（水面/材质反射来源）", light.hasEnv === true);
  check("雾密度 ≤ 1e-4（不用于遮盖）", light.fog && light.fog.density <= 1e-4, light.fog ? String(light.fog.density) : "no fog");

  console.log("\n=== 相机与深度 ===");
  const cam = await ev(
    cdp,
    `(() => {
       const r = window.__WEST_LAKE_RIG__;
       const c = r.camera;
       return { near: c.near, far: c.far, fov: c.fov,
                ratio: +(c.far / c.near).toFixed(0),
                position: [+c.position.x.toFixed(0), +c.position.y.toFixed(0), +c.position.z.toFixed(0)] };
     })()`
  );
  console.log("  ", JSON.stringify(cam));
  check("近裁剪面 ≥ 0.5 m（避免近处穿插）", cam.near >= 0.5, String(cam.near));
  check("远裁剪面覆盖全景 (≥ 12000 m)", cam.far >= 12000, String(cam.far));
  check("far/near 比 ≤ 30000（深度精度）", cam.ratio <= 30000, String(cam.ratio));
  check("默认 FOV 在 40–60 度", cam.fov >= 40 && cam.fov <= 60, String(cam.fov));

  console.log("\n=== 标签显示策略 ===");
  const labels = await ev(
    cdp,
    `(() => {
       const layer = document.getElementById('label-layer');
       if (!layer) return { missing: true };
       const kids = [...layer.children];
       return { total: kids.length,
                visible: kids.filter(k => k.style.display !== 'none' && k.style.visibility !== 'hidden' && !k.hidden).length };
     })()`
  );
  console.log("  ", JSON.stringify(labels));
  check("标签层存在且有标签", !labels.missing && labels.total > 0, JSON.stringify(labels));

  console.log("\n=== UI 遮挡 ===");
  const ui = await ev(
    cdp,
    `(() => {
       const panel = document.getElementById('panel-pois') || document.querySelector('.panel');
       const rect = panel ? panel.getBoundingClientRect() : null;
       const vw = window.innerWidth, vh = window.innerHeight;
       return {
         panelWidthPct: rect ? +((rect.width / vw) * 100).toFixed(1) : null,
         panelHeightPct: rect ? +((rect.height / vh) * 100).toFixed(1) : null,
         panelLeft: rect ? +rect.left.toFixed(0) : null,
         viewport: [vw, vh],
         hasExportButton: [...document.querySelectorAll('button')].some(b => /导出/.test(b.textContent||'')),
         hasPresets: [...document.querySelectorAll('button')].some(b => /全景|机位/.test(b.textContent||'')),
         hasFullscreen: [...document.querySelectorAll('button')].some(b => /全屏/.test(b.textContent||'')),
       };
     })()`
  );
  console.log("  ", JSON.stringify(ui));
  check("左侧面板宽度 ≤ 20% 视口", ui.panelWidthPct === null || ui.panelWidthPct <= 20, String(ui.panelWidthPct) + "%");
  check("保留导出功能", ui.hasExportButton === true);
  check("保留机位预设", ui.hasPresets === true);
  check("保留全屏功能", ui.hasFullscreen === true);

  // ---- image statistics on the captured panorama -------------------------
  //
  // The brief requires "avoid over-exposure, washed-out or over-saturated colours".
  // Those are measurable, so they are measured rather than asserted subjectively:
  // the saved panorama is decoded here and its clipping / mean saturation checked.
  console.log("\n=== 画面统计（过曝/发灰/过饱和）===");
  {
    const shotPath = path.join(OUT, `${TAG}-10-panorama-default.png`);
    const b64 = fs.readFileSync(shotPath).toString("base64");
    const measure = async () =>
      ev(
        cdp,
        `(async () => {
           const img = new Image();
           img.src = 'data:image/png;base64,${b64}';
           await img.decode();
           const c = document.createElement('canvas');
           // Crop the left panel out (it is UI, not scene) and downsample.
           const cropX = Math.round(img.width * 0.16);
           const w = 400, h = 250;
           c.width = w; c.height = h;
           const ctx = c.getContext('2d');
           ctx.drawImage(img, cropX, 0, img.width - cropX, img.height, 0, 0, w, h);
           const d = ctx.getImageData(0, 0, w, h).data;
           let sat = 0, luma = 0, clip = 0, black = 0, n = 0;
           for (let i = 0; i < d.length; i += 4) {
             const r = d[i], g = d[i + 1], b = d[i + 2];
             const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
             sat += mx === 0 ? 0 : (mx - mn) / mx;
             luma += (r + g + b) / 3;
             if (mx >= 253) clip++;
             if (mx <= 2) black++;
             n++;
           }
           return { meanSat: +(sat / n).toFixed(3), meanLuma: +(luma / n).toFixed(1),
                    clippedPct: +(clip / n * 100).toFixed(2), blackPct: +(black / n * 100).toFixed(2) };
         })()`
      );

    let stats = await measure();
    console.log("  ", JSON.stringify(stats));

    // If the capture came out blank, RE-SHOOT rather than fail.
    //
    // A blank frame is a capture artefact, not a property of the scene, and the
    // guard in `shoot()` cannot fully eliminate it on software rendering. Retrying
    // once keeps the assertion honest (it still fails if the scene really is dark)
    // while removing the flake that made one run report 22/24 and the next 24/24.
    if (stats.meanLuma < 30) {
      console.log("  retry (frame looked blank: meanLuma=" + stats.meanLuma + ")");
      await shoot("10-panorama-default");
      stats = await measure();
      console.log("  ", JSON.stringify(stats));
    }

    check("无过曝（截断像素 < 1%）", stats.clippedPct < 1, stats.clippedPct + "%");
    check("无死黑（纯黑像素 < 5%）", stats.blackPct < 5, stats.blackPct + "%");
    check("未发灰（平均亮度 > 55）", stats.meanLuma > 55, String(stats.meanLuma));
    check(
      "未过饱和（平均饱和度 0.28–0.52）",
      stats.meanSat >= 0.28 && stats.meanSat <= 0.52,
      String(stats.meanSat)
    );
  }

  // ---- LOD banding + picking integrity ----------------------------------
  console.log("\n=== LOD 档位 ===");
  {
    const lod = await ev(
      cdp,
      `(() => {
         const rows = {};
         window.__WEST_LAKE_SCENE__.traverse(o => {
           if (!o.isInstancedMesh || !o.geometry) return;
           const n = o.name || '';
           const band = /-lod1$/.test(n) ? 'lod1' : /-mid$/.test(n) ? 'lod2'
                      : /-near$/.test(n) ? 'lod0' : /-hills$/.test(n) ? 'hills' : 'other';
           const g = o.geometry;
           const tri = (g.index ? g.index.count : g.attributes.position.count) / 3;
           rows[band] = rows[band] || { meshes: 0, tris: [] };
           rows[band].meshes++;
           rows[band].tris.push(Math.round(tri));
         });
         const out = {};
         for (const k of Object.keys(rows)) {
           const t = rows[k].tris;
           out[k] = { meshes: rows[k].meshes, avgTri: Math.round(t.reduce((a, b) => a + b, 0) / t.length) };
         }
         return out;
       })()`
    );
    console.log("  ", JSON.stringify(lod));
    check("LOD 至少 4 档（消除 300–600 m 的单次几何跳变）",
      !!lod.lod0 && !!lod.lod1 && !!lod.lod2 && !!lod.hills,
      Object.keys(lod).join(","));
    check("LOD 三角形数单调递减",
      lod.lod0.avgTri > lod.lod1.avgTri && lod.lod1.avgTri > lod.lod2.avgTri && lod.lod2.avgTri > lod.hills.avgTri,
      `${lod.lod0.avgTri} > ${lod.lod1.avgTri} > ${lod.lod2.avgTri} > ${lod.hills.avgTri}`);
  }

  console.log("\n=== 堤身是否贴合 OSM 陆地 ===");
  {
    // The brief never asks for this explicitly; it is the last open item from the
    // stage-two/three limitation list ("白堤 OSM 陆地 35 m vs 石面 22 m"), so it is
    // measured here rather than left as a claim.
    const fit = await ev(
      cdp,
      `(() => {
         const line = window.__WEST_LAKE__.causewayCentrelines().baidi;
         const h = window.__WEST_LAKE__.terrainHeightAt;
         const landHalves = [];
         for (let i = 2; i < line.length - 2; i++) {
           const p = line[i], q = line[i + 1];
           let dx = q.x - p.x, dz = q.z - p.z;
           const L = Math.hypot(dx, dz) || 1; dx /= L; dz /= L;
           const nx = -dz, nz = dx;
           let land = 0;
           for (let d = 0; d < 80; d += 1) {
             const y = h(p.x + nx * d, p.z + nz * d);
             if (y === null || y < 0.2) break;
             land = d;
           }
           landHalves.push(land);
         }
         landHalves.sort((a, b) => a - b);
         // Modelled revetment outer half-width, measured PERPENDICULAR to the
         // centreline at one cross-section. (A bbox width measures the whole
         // 1 km-long strip along X and is meaningless here.)
         const rev = window.__WEST_LAKE_SCENE__.getObjectByName('causeway-baidi-revetment');
         let deckHalf = null;
         if (rev && line.length > 4) {
           const p = line[Math.floor(line.length / 2)];
           const q = line[Math.floor(line.length / 2) + 1];
           let dx = q.x - p.x, dz = q.z - p.z;
           const L = Math.hypot(dx, dz) || 1; dx /= L; dz /= L;
           const nx = -dz, nz = dx;
           const pos = rev.geometry.attributes.position;
           let half = 0;
           for (let i = 0; i < pos.count; i++) {
             const rx = pos.getX(i) - p.x;
             const rz = pos.getZ(i) - p.z;
             // only vertices within 8 m along the centreline: one cross-section
             const along = rx * dx + rz * dz;
             if (Math.abs(along) > 8) continue;
             const lat = Math.abs(rx * nx + rz * nz);
             if (lat > half) half = lat;
           }
           deckHalf = half > 0 ? +half.toFixed(1) : null;
         }
         return {
           osmLandHalfMedian: landHalves[Math.floor(landHalves.length / 2)],
           osmLandHalfP90: landHalves[Math.floor(landHalves.length * 0.9)],
           deckHalfApprox: deckHalf === null ? null : +deckHalf.toFixed(1),
         };
       })()`
    );
    console.log("  ", JSON.stringify(fit));
    check(
      "白堤堤身宽度与 OSM 陆地一致（中位半宽差 ≤ 6 m）",
      fit.deckHalfApprox !== null &&
        Math.abs(fit.deckHalfApprox - fit.osmLandHalfMedian) <= 6,
      `模型 ${fit.deckHalfApprox} m vs OSM 中位 ${fit.osmLandHalfMedian} m`
    );
  }

  console.log("\n=== 远处山体可拾取性 ===");
  {
    // Sample the horizon band of the default panorama, where the distant-hills
    // shell is the only thing visible.
    const picks = await ev(
      cdp,
      `(() => {
         const out = [];
         for (const [x, y] of [[300,330],[500,340],[700,350],[400,300],[1200,320]]) {
           const h = window.__WEST_LAKE_PICK__(x, y);
           out.push(h && h[0] ? { n: h[0].name, p: h[0].point } : null);
         }
         return out;
       })()`
    );
    const finite = picks.filter((p) => p && p.p && p.p[0] !== null).length;
    check("远处山体拾取返回有效坐标（distant-hills 为 DoubleSide）", finite === picks.length, `${finite}/${picks.length}`);
  }

  check("运行时无 JS 错误", errors.length === 0, `${errors.length} errors`);
  if (errors.length) console.log(errors.slice(0, 5).join("\n"));

  fs.writeFileSync(
    path.join(OUT, `stage4-${TAG}.json`),
    JSON.stringify({ light, cam, labels, ui, shots: fs.readdirSync(OUT).filter((f) => f.startsWith(TAG)), checks: results, errors }, null, 2),
    "utf8"
  );
  console.log(`\n=== SUMMARY: ${results.passed} passed, ${results.failed} failed ===`);
  if (results.failed) {
    for (const f of results.failures) console.log("  - " + f);
    process.exit(1);
  }
  process.exit(0);
})().catch((e) => {
  console.error("FAIL:", e.message || e);
  process.exit(2);
});
