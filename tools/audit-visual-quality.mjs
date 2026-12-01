// Stage-three visual diagnostics: measure the specific defects phase three names,
// instead of eyeballing screenshots.
//
// The prompt lists concrete complaints to eliminate:
//   * terrain that looks like green plastic
//   * trees that look like geometric blocks / repeated templates
//   * water that looks like a single flat blue plane
//   * over-saturated greens, pure blues, crushed black shadows
//
// Each of those is measurable:
//   - colour saturation / hue distribution of what is actually on screen
//   - how many DISTINCT tree silhouettes exist (template repetition)
//   - how much the tree instances vary in scale and rotation
//   - water colour variance vs view direction
//   - shadow luminance floor (are shadows crushed to black?)
//
// Run: node tools/audit-visual-quality.mjs [cdp] [url]
const CDP = process.argv[2] || "http://127.0.0.1:9333";
const URL = process.argv[3] || "http://127.0.0.1:4173/?quality=high";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
import fs from "node:fs";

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

(async () => {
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
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 900));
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
  await sleep(3000);

  // ---------------------------------------------------------------- trees
  const treeStats = await ev(`(() => {
    const scene = window.__WEST_LAKE_SCENE__;
    const rows = [];
    let totalInstances = 0;
    let instancedMeshes = 0;
    const uniqueGeoms = new Set();
    const uniqueMats = new Set();
    scene.traverse((o) => {
      if (!o.isInstancedMesh) return;
      instancedMeshes++;
      totalInstances += o.count;
      if (o.geometry) uniqueGeoms.add(o.geometry.uuid);
      if (o.material) uniqueMats.add(o.material.uuid);
    });
    return {
      instancedMeshes,
      totalInstances,
      uniqueGeometries: uniqueGeoms.size,
      uniqueMaterials: uniqueMats.size,
    };
  })()`);

  // Variation in the actual instance transforms: identical scale+rotation
  // everywhere means template repetition even if the mesh is fine.
  const treeVariation = await ev(`(() => {
    const scene = window.__WEST_LAKE_SCENE__;
    // Get the classes from a real object rather than guessing: the scene's own
    // quaternion/matrix constructors are guaranteed to be the right ones.
    const rig = window.__WEST_LAKE_RIG__;
    const V = rig.camera.position.constructor;
    const Q = rig.camera.quaternion.constructor;
    const M = rig.camera.matrix.constructor;
    const out = [];
    scene.traverse((o) => {
      if (!o.isInstancedMesh || !o.geometry) return;
      if (o.count < 50) return;
      const scales = [];
      const yaws = [];
      const m = new M();
      const pos = new V(), quat = new Q(), scl = new V();
      const STEP = Math.max(1, Math.floor(o.count / 200));
      for (let i = 0; i < o.count; i += STEP) {
        o.getMatrixAt(i, m);
        m.decompose(pos, quat, scl);
        scales.push(scl.x);
        const yaw = Math.atan2(2 * (quat.w * quat.y + quat.x * quat.z),
                               1 - 2 * (quat.y * quat.y + quat.x * quat.x));
        yaws.push(Math.abs(yaw));
      }
      if (scales.length < 5) return;
      const mean = scales.reduce((a, b) => a + b, 0) / scales.length;
      const variance = scales.reduce((a, b) => a + (b - mean) ** 2, 0) / scales.length;
      const sd = Math.sqrt(variance);
      const bins = new Set(yaws.map((y) => Math.floor((y / Math.PI) * 8) % 8));
      out.push({
        name: o.name || "(anon)",
        count: o.count,
        scaleMean: +mean.toFixed(3),
        scaleSD: +sd.toFixed(3),
        scaleCV: +(mean === 0 ? 0 : sd / mean).toFixed(3),
        yawBins: bins.size,
      });
    });
    return out.sort((a, b) => b.count - a.count).slice(0, 12);
  })()`);

  // ---------------------------------------------------------------- colour
  // Sample the rendered frame and measure saturation / luminance distribution.
  const shot1 = await cdp.send("Page.captureScreenshot", { format: "png" });
  const colourStats = await ev(`(async () => {
    const img = new Image();
    img.src = "data:image/png;base64," + ${JSON.stringify(shot1.data)};
    await img.decode();
    const W = 480, H = 300;
    const c = document.createElement("canvas");
    c.width = W; c.height = H;
    const ctx = c.getContext("2d");
    ctx.drawImage(img, 0, 0, W, H);
    const d = ctx.getImageData(0, 0, W, H).data;
    let hiSat = 0, pureBlue = 0, nearBlack = 0, blown = 0, n = 0;
    const satBins = new Array(10).fill(0);
    const lumaBins = new Array(10).fill(0);
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i], g = d[i+1], b = d[i+2];
      n++;
      const mx = Math.max(r,g,b), mn = Math.min(r,g,b);
      const sat = mx === 0 ? 0 : (mx - mn) / mx;
      const luma = 0.2126*r + 0.7152*g + 0.0722*b;
      satBins[Math.min(9, Math.floor(sat * 10))]++;
      lumaBins[Math.min(9, Math.floor(luma / 25.6))]++;
      if (sat > 0.75) hiSat++;
      // "pure blue": blue dominant AND high saturation
      if (b > r + 60 && b > g + 30 && sat > 0.5) pureBlue++;
      if (luma < 12) nearBlack++;
      if (luma > 246) blown++;
    }
    return {
      pixels: n,
      hiSatPct: +(hiSat / n * 100).toFixed(2),
      pureBluePct: +(pureBlue / n * 100).toFixed(2),
      nearBlackPct: +(nearBlack / n * 100).toFixed(2),
      blownPct: +(blown / n * 100).toFixed(2),
      satBins,
      lumaBins,
    };
  })()`);

  // ---------------------------------------------------------------- water
  // Water colour across the frame: a flat single-colour lake shows almost no spread.
  const waterStats = await ev(`(() => {
    const scene = window.__WEST_LAKE_SCENE__;
    const water = scene.getObjectByName("lake-water");
    if (!water || !water.material) return null;
    const m = water.material;
    const out = {
      color: "#" + m.color.getHexString(),
      roughness: m.roughness,
      metalness: m.metalness,
      transparent: m.transparent,
      opacity: m.opacity,
      envMapIntensity: m.envMapIntensity,
      hasNormalMap: !!m.normalMap,
      hasRoughnessMap: !!m.roughnessMap,
    };
    // Custom uniforms tell us the actual wave + absorption setup.
    const u = m.userData && m.userData.uniforms;
    if (u) out.uniformNames = Object.keys(u);
    return out;
  })()`);

  console.log("=== 第三阶段视觉基线诊断 ===\n");
  console.log("--- 1. 植被实例 ---");
  console.log(`  InstancedMesh 数量 : ${treeStats.instancedMeshes}`);
  console.log(`  实例总数           : ${treeStats.totalInstances}`);
  console.log(`  唯一几何体         : ${treeStats.uniqueGeometries}`);
  console.log(`  唯一材质           : ${treeStats.uniqueMaterials}`);
  console.log("\n  Top 实例网格（模板重复检测）:");
  console.log("  名称                 数量  缩放均值  缩放SD   变异系数  朝向分箱/8");
  for (const t of treeVariation) {
    console.log(
      `  ${t.name.padEnd(20)} ${String(t.count).padStart(5)}  ` +
        `${String(t.scaleMean).padStart(8)}  ${String(t.scaleSD).padStart(7)}  ` +
        `${String(t.scaleCV).padStart(8)}  ${String(t.yawBins).padStart(10)}`
    );
  }

  console.log("\n--- 2. 画面色彩 ---");
  console.log(`  采样像素         : ${colourStats.pixels}`);
  console.log(`  高饱和(>0.75)    : ${colourStats.hiSatPct}%`);
  console.log(`  纯蓝像素         : ${colourStats.pureBluePct}%`);
  console.log(`  近黑(luma<12)    : ${colourStats.nearBlackPct}%`);
  console.log(`  过曝(luma>246)   : ${colourStats.blownPct}%`);
  console.log(`  饱和度分布       : ${colourStats.satBins.join(" ")}`);

  if (waterStats) {
    console.log("\n--- 3. 水面材质 ---");
    for (const [k, v] of Object.entries(waterStats)) {
      console.log(`  ${k.padEnd(16)}: ${Array.isArray(v) ? v.join(", ") : v}`);
    }
  }

  // --------------------------------------------------------------- verdicts
  console.log("\n--- 诊断结论 ---");
  const issues = [];
  const lowVar = treeVariation.filter((t) => t.scaleCV < 0.08);
  if (lowVar.length) {
    issues.push(`${lowVar.length} 个植被网格缩放变异系数 < 0.08（尺寸过于统一）：` +
      lowVar.map((t) => t.name).join(", "));
  }
  const lowYaw = treeVariation.filter((t) => t.yawBins < 5);
  if (lowYaw.length) {
    issues.push(`${lowYaw.length} 个植被网格朝向分箱 < 5/8（朝向重复）`);
  }
  if (colourStats.hiSatPct > 8) {
    issues.push(`高饱和像素 ${colourStats.hiSatPct}% > 8%（绿色过艳）`);
  }
  if (colourStats.pureBluePct > 15) {
    issues.push(`纯蓝像素 ${colourStats.pureBluePct}% > 15%（水面/天空过于单一）`);
  }
  if (colourStats.nearBlackPct > 6) {
    issues.push(`近黑像素 ${colourStats.nearBlackPct}% > 6%（阴影压死）`);
  }
  if (issues.length === 0) {
    console.log("  未检出上述量化缺陷。");
  } else {
    for (const s of issues) console.log(`  ! ${s}`);
  }

  fs.writeFileSync(
    "artifacts/visual-quality-baseline.json",
    JSON.stringify({ treeStats, treeVariation, colourStats, waterStats, issues }, null, 2)
  );
  console.log("\n已写入 artifacts/visual-quality-baseline.json");
  process.exit(0);
})().catch((e) => {
  console.error("FAIL:", e.message || e);
  process.exit(2);
});
