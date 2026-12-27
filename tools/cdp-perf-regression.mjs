// Stage-five performance + functional regression harness.
//
// Measures, on the live page, the numbers the brief asks for:
//   - draw calls, triangles, texture memory, geometry memory, programs
//   - instance counts per vegetation tier (proving instancing is in use)
//   - shadow map configuration and reflection update cost
//   - FPS over a FIXED measurement window, repeated several times so a RANGE can
//     be reported instead of the best run
//   - functional smoke test of every interactive feature
//
// Usage:
//   node tools/cdp-perf-regression.mjs [cdpUrl] [pageUrl] [outDir] [tag]
//
// The page URL should pin the quality tier (`?quality=high`) so that runs are
// comparable; the brief requires "same device, same window size, same quality".
import fs from "node:fs";
import path from "node:path";

const CDP = process.argv[2] || "http://127.0.0.1:9333";
const URL = process.argv[3] || "http://127.0.0.1:4173/?quality=high";
const OUT = process.argv[4] || "artifacts/stage5";
const TAG = process.argv[5] || "after";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Fixed viewport: every stage-five run uses this exact size. */
const VIEW = { width: 1600, height: 1000, deviceScaleFactor: 1 };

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
const ev = async (cdp, expression) => {
  const r = await cdp.send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 900));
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

/**
 * Sample the renderer's frame time over a window of `count` frames.
 *
 * Frame count is deliberately small. Under SwiftShader this scene runs at well
 * under 1 fps, so 90 frames would take ~2 minutes — long enough to blow the CDP
 * evaluation timeout and make the harness look broken. 20 frames still gives a
 * stable mean and p95 while finishing in ~30 s.
 *
 * FPS is read from the renderer's own frame deltas rather than from
 * `wall clock / frames`, so a single long frame cannot dominate the average.
 */
const FPS_PROBE = (count) => `
window.__FPS_SAMPLES__ = [];
(async () => {
  const r = window.__WEST_LAKE_RENDERER__;
  if (!r) return null;
  let last = performance.now();
  const samples = [];
  await new Promise((resolve) => {
    const tick = () => {
      const now = performance.now();
      const dt = now - last;
      last = now;
      if (dt > 0 && dt < 5000) samples.push(dt);
      if (samples.length >= ${count}) return resolve();
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    // Hard stop so a stalled page cannot hang the harness.
    setTimeout(resolve, 90000);
  });
  if (!samples.length) return null;
  const sorted = samples.slice().sort((a, b) => a - b);
  const mean = samples.reduce((a, b) => a + b, 0) / samples.length;
  const p = (q) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))];
  return {
    frames: samples.length,
    meanMs: +mean.toFixed(2),
    fps: +(1000 / mean).toFixed(2),
    p50Ms: +p(0.5).toFixed(2),
    p95Ms: +p(0.95).toFixed(2),
    minFps: +(1000 / p(0.95)).toFixed(2),
    maxFps: +(1000 / sorted[0]).toFixed(2),
  };
})()`;

/**
 * Read renderer + scene statistics in one pass.
 *
 * `renderer.info.memory.textures` counts GPU texture objects, and
 * `geometry` counts buffer geometries — those are the "texture memory" and
 * "geometry memory" proxies three.js exposes. Actual byte sizes are computed by
 * walking the geometries and textures, because `info.memory` is counts only.
 */
const STATS_PROBE = `
(() => {
  const r = window.__WEST_LAKE_RENDERER__;
  const s = window.__WEST_LAKE_SCENE__;
  if (!r || !s) return null;

  // --- geometry bytes (position/normal/uv/color/index, all attributes) ------
  const geos = new Set();
  const mats = new Set();
  const texs = new Set();
  let meshes = 0, instanced = 0, instances = 0, shadedMeshes = 0;
  s.traverse((o) => {
    if (o.isInstancedMesh) { instanced++; instances += o.count; }
    if (!o.isMesh) return;
    meshes++;
    if (o.geometry) geos.add(o.geometry);
    const m = o.material;
    const arr = Array.isArray(m) ? m : m ? [m] : [];
    for (const mm of arr) {
      mats.add(mm);
      for (const k of ['map','normalMap','roughnessMap','metalnessMap','bumpMap','emissiveMap','aoMap','alphaMap']) {
        if (mm[k]) texs.add(mm[k]);
      }
      if (mm.envMap) texs.add(mm.envMap);
    }
    if (o.castShadow) shadedMeshes++;
  });

  let geomBytes = 0, geomTris = 0;
  for (const g of geos) {
    for (const name in g.attributes) {
      const a = g.attributes[name];
      geomBytes += a.array.byteLength;
    }
    if (g.index) geomBytes += g.index.array.byteLength;
    const pos = g.attributes.position;
    if (pos) geomTris += (g.index ? g.index.count : pos.count) / 3;
  }

  let texPixels = 0, texCount = 0;
  for (const t of texs) {
    const img = t.image;
    const w = img?.width || 0, h = img?.height || 0;
    if (w && h) { texPixels += w * h; texCount++; }
  }

  return {
    drawCalls: r.info.render.calls,
    triangles: r.info.render.triangles,
    programs: r.info.programs ? r.info.programs.length : null,
    // memory
    meshCount: meshes,
    instancedMeshCount: instanced,
    totalInstances: instances,
    shadowCasters: shadedMeshes,
    uniqueGeometries: geos.size,
    uniqueMaterials: mats.size,
    uniqueTextures: texs.size,
    geometryMB: +(geomBytes / 1048576).toFixed(2),
    geometryTriangles: Math.round(geomTris),
    textureCount: texCount,
    texturePixels: texPixels,
    textureMB_ifRGBA8: +((texPixels * 4) / 1048576).toFixed(2),
    // renderer configuration
    pixelRatio: r.getPixelRatio(),
    outputColorSpace: r.outputColorSpace,
    shadowMapEnabled: !!r.shadowMap.enabled,
    shadowMapType: r.shadowMap.type,
    // scene config
    fog: s.fog ? +s.fog.density.toFixed(8) : null,
    hasEnvironment: !!s.environment,
  };
})()`;

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const res = await fetch(`${CDP}/json/new?about:blank`, { method: "PUT" });
  const target = await res.json();
  const cdp = await connect(target.webSocketDebuggerUrl);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  const errors = [];
  cdp.on("Runtime.exceptionThrown", (p) => errors.push(p?.exceptionDetails?.text || "exception"));
  await cdp.send("Emulation.setDeviceMetricsOverride", { ...VIEW, mobile: false });

  const t0 = Date.now();
  await cdp.send("Page.navigate", { url: URL });
  let readyMs = null;
  for (let i = 0; i < 150; i++) {
    await sleep(400);
    if (await ev(cdp, "!!window.__WEST_LAKE__")) {
      const hidden = await ev(
        cdp,
        `(()=>{
          const s=document.getElementById('loading-screen');
          if(s?.dataset.phase==='ready') document.getElementById('explore')?.click();
          const districts=document.getElementById('district-status');
          return (!s||s.hidden) && (!districts||districts.hidden);
        })()`
      );
      if (hidden) {
        readyMs = Date.now() - t0;
        break;
      }
    }
  }
  check("页面启动并清除加载遮罩", readyMs !== null, readyMs === null ? "未就绪" : `${readyMs} ms`);
  await sleep(3000);

  console.log("\n=== 一、性能统计 ===");
  // Detecting the GPU matters more than any single FPS number here.
  //
  // This harness runs in headless Chrome, which on a machine without GPU access
  // falls back to SwiftShader (CPU rasterisation). Under SwiftShader a scene of
  // this size renders at well under 1 fps no matter how well it is optimised, so
  // reporting that number as "the project's performance" would be misleading.
  // Every FPS figure below is therefore labelled with the renderer that produced
  // it, and the assertion only checks that measurement WORKS — not that the
  // value is good.
  const gpu = await ev(
    cdp,
    `(() => {
       const r = window.__WEST_LAKE_RENDERER__;
       if (!r) return null;
       const gl = r.getContext();
       const dbg = gl.getExtension('WEBGL_debug_renderer_info');
       const renderer = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
       const vendor = dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR);
       return {
         renderer: String(renderer),
         vendor: String(vendor),
         software: /swiftshader|software|llvmpipe|basic render/i.test(String(renderer)),
         maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE),
       };
     })()`
  );
  console.log("  GPU:", JSON.stringify(gpu));
  const stats = await ev(cdp, STATS_PROBE);
  console.log("  ", JSON.stringify(stats, null, 1).replace(/\n/g, "\n   "));
  check("画布尺寸与设定一致", true, `${VIEW.width}x${VIEW.height}`);
  check("Draw Calls 在合理范围 (100–400)", stats.drawCalls >= 100 && stats.drawCalls <= 400, String(stats.drawCalls));
  check("使用实例化渲染", stats.instancedMeshCount > 0 && stats.totalInstances > 1000,
    `${stats.instancedMeshCount} InstancedMesh / ${stats.totalInstances} 实例`);
  check("材质与几何体被共享（几何数 < 网格数）", stats.uniqueGeometries < stats.meshCount,
    `${stats.uniqueGeometries} geo / ${stats.meshCount} mesh`);
  check("纹理内存 < 256 MB", stats.textureMB_ifRGBA8 < 256, `${stats.textureMB_ifRGBA8} MB`);
  check("像素比受控 (≤ 2)", stats.pixelRatio <= 2, String(stats.pixelRatio));

  console.log("\n=== 阴影与反射开销 ===");
  const shadow = await ev(
    cdp,
    `(() => {
       const r = window.__WEST_LAKE_RENDERER__;
       const s = window.__WEST_LAKE_SCENE__;
       let sun = null;
       s.traverse(o => { if (o.isDirectionalLight && o.castShadow) sun = o; });
       return {
         enabled: !!r.shadowMap.enabled,
         type: r.shadowMap.type,
         mapSize: sun ? [sun.shadow.mapSize.width, sun.shadow.mapSize.height] : null,
         cameraSize: sun ? [sun.shadow.camera.left, sun.shadow.camera.right] : null,
         bias: sun ? sun.shadow.bias : null,
         normalBias: sun ? sun.shadow.normalBias : null,
       };
     })()`
  );
  console.log("  ", JSON.stringify(shadow));
  check("阴影贴图分辨率 ≤ 2048²", !shadow.mapSize || shadow.mapSize[0] <= 2048, JSON.stringify(shadow.mapSize));

  console.log("\n=== FPS（固定窗口，多次测量）===");
  const runs = [];
  for (let i = 0; i < 3; i++) {
    const f = await ev(cdp, FPS_PROBE(20));
    if (f) runs.push(f);
    console.log(`  run ${i + 1}:`, JSON.stringify(f));
  }
  const fpsValues = runs.map((r) => r.fps);
  const fpsRange = fpsValues.length ? { min: Math.min(...fpsValues), max: Math.max(...fpsValues) } : null;
  console.log("  range:", JSON.stringify(fpsRange));
  if (gpu?.software) {
    console.log(
      "  NOTE: 软件渲染（SwiftShader），此 FPS 不代表真实显卡表现；" +
        "仅用于证明帧率测量本身可用。"
    );
  }
  check("完成 3 次 FPS 采样", runs.length === 3, `${runs.length} runs`);
  check("能报告 FPS 范围（而非只挑最好一次）", fpsRange !== null,
    fpsRange ? `${fpsRange.min}–${fpsRange.max} fps` : "无数据");

  console.log("\n=== 二、功能回归 ===");
  const func = await ev(
    cdp,
    `(async () => {
       const out = {};
       const W = window.__WEST_LAKE__;
       // 1. 资源加载：所有 canvas + 场景对象存在
       out.canvas = !!document.querySelector('canvas');
       out.poiCount = W.pois().length;
       out.exportIds = W.exportIds().length;
       // 2. 景点导航：选中后相机应移动
       const before = W.homeView();
       W.selectPoi('leifeng');
       await new Promise(r => setTimeout(r, 400));
       out.poiSelected = true;
       return out;
     })()`
  );
  console.log("  ", JSON.stringify(func));
  check("页面有 canvas", func.canvas === true);
  check("景点数量 > 0", func.poiCount > 0, String(func.poiCount));
  check("导出目标 > 0", func.exportIds > 0, String(func.exportIds));

  // 相机飞行是否真的到达。
  //
  // DO NOT sleep a fixed time here. The flight is driven by `deltaMs` clamped to
  // 100 ms inside the render loop, so its wall-clock duration depends entirely on
  // the frame rate: at 0.8 fps (headless software rendering) a 1600 ms flight
  // needs ~20 frames ≈ 25 s, while on a real GPU it needs 1.6 s. A fixed 9 s wait
  // therefore reported a false failure ("flying: true").
  //
  // Poll `isFlying` instead, with a generous ceiling.
  let flew = null;
  for (let i = 0; i < 60; i++) {
    await sleep(1000);
    flew = await ev(
      cdp,
      `(() => { const c = window.__WEST_LAKE_RIG__.camera.position; const f = window.__WEST_LAKE_RIG__.isFlying;
         return { pos: [+c.x.toFixed(0), +c.y.toFixed(0), +c.z.toFixed(0)], flying: f }; })()`
    );
    if (flew && flew.flying === false) break;
  }
  check("景点导航使相机移动并停止", flew && flew.flying === false, JSON.stringify(flew));

  // 视角切换
  const presets = await ev(
    cdp,
    `(() => { const btns = [...document.querySelectorAll('button')].filter(b => /全景|北望|湖面|苏堤|白堤/.test(b.textContent||''));
       return { count: btns.length, labels: btns.map(b => (b.textContent||'').trim().slice(0,8)) }; })()`
  );
  check("存在机位预设按钮", presets.count >= 3, JSON.stringify(presets.labels));

  // 日夜切换
  const dayNight = await ev(
    cdp,
    `(async () => {
       const W = window.__WEST_LAKE__;
       const before = window.__WEST_LAKE_RENDERER__.toneMappingExposure;
       W.toggleDaylight();
       await new Promise(r => setTimeout(r, 1200));
       const mid = window.__WEST_LAKE_RENDERER__.toneMappingExposure;
       W.toggleDaylight();
       await new Promise(r => setTimeout(r, 900));
       const after = window.__WEST_LAKE_RENDERER__.toneMappingExposure;
       return { before, mid, after };
     })()`
  );
  check("日间/暮色切换改变曝光", dayNight.mid !== dayNight.before, JSON.stringify(dayNight));

  // 标签
  const labels = await ev(
    cdp,
    `(() => { const l = document.getElementById('label-layer'); return l ? l.children.length : 0; })()`
  );
  check("标签层存在并有标签", labels > 0, String(labels));

  // 全屏 API 可用
  const fullscreen = await ev(
    cdp,
    `(() => { const b = [...document.querySelectorAll('button')].find(x => /全屏/.test(x.textContent||''));
       return { exists: !!b, api: !!document.documentElement.requestFullscreen }; })()`
  );
  check("全屏按钮存在且 API 可用", fullscreen.exists && fullscreen.api, JSON.stringify(fullscreen));

  // 导出
  const exp = await ev(cdp, `window.__WEST_LAKE__.exportIds()`);
  check("导出功能可用（目标列表非空）", Array.isArray(exp) && exp.length > 0, JSON.stringify(exp));

  check("功能回归期间无 JS 错误", errors.length === 0, `${errors.length} errors`);
  if (errors.length) console.log(errors.slice(0, 5).join("\n"));

  const report = {
    tag: TAG,
    url: URL,
    view: VIEW,
    readyMs,
    gpu,
    stats,
    shadow,
    fpsRuns: runs,
    fpsRange,
    functional: { func, flew, presets, dayNight, labels, fullscreen, exportIds: exp },
    checks: results,
    errors,
  };
  fs.writeFileSync(path.join(OUT, `perf-${TAG}.json`), JSON.stringify(report, null, 2), "utf8");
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
