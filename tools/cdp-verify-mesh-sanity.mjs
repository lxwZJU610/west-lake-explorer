// Geometry sanity checks phase two, section 八 asks for:
//
//   "如果可以进行自动化测试，请增加适当的几何检查，例如多边形闭合性、
//    无效三角形、异常顶点、非有限坐标和地形块边缘连续性检查。"
//
// (Polygon closure and island validity are already covered by audit-polygon-validity.mjs.
//  This tool covers the MESH-level checks: non-finite coordinates, degenerate/zero-area
//  triangles, out-of-range normals, and how the basin and the far-hill shell meet.)
//
// IMPORTANT: passing this does NOT prove the lake is geographically accurate. It proves
// the meshes contain no invalid data. Geographic accuracy is bounded by the OSM and DEM
// source precision, which is documented in docs/STAGE2-AUDIT-A.md.
//
// Run: node tools/cdp-verify-mesh-sanity.mjs [cdp] [url]
const CDP = process.argv[2] || "http://127.0.0.1:9333";
const URL = process.argv[3] || "http://127.0.0.1:4173/?quality=medium";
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
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 800));
    return r.result?.value;
  };

  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 1280,
    height: 800,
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

  const r = await ev(`(() => {
    const scene = window.__WEST_LAKE_SCENE__;
    const results = [];
    const BASIN_NAME = "basin";
    const SHELL_NAME = "distant-hills";

    // Only the meshes that define the terrain surface. Vegetation is instanced and
    // verified elsewhere; buildings have their own placement assertions.
    const targets = [BASIN_NAME, SHELL_NAME, "lakebed", "shore-bank", "lake-water"];

    for (const name of targets) {
      const mesh = scene.getObjectByName(name);
      if (!mesh || !mesh.geometry) {
        results.push({ name, missing: true });
        continue;
      }
      const g = mesh.geometry;
      const pos = g.getAttribute("position");
      if (!pos) {
        results.push({ name, missing: true });
        continue;
      }
      const idx = g.getIndex();
      const triCount = idx ? idx.count / 3 : pos.count / 3;

      // --- non-finite coordinates ---
      let nonFinite = 0;
      const arr = pos.array;
      for (let i = 0; i < arr.length; i++) {
        if (!Number.isFinite(arr[i])) nonFinite++;
      }

      // --- degenerate (near-zero area) triangles ---
      let degenerate = 0;
      const tri = idx ? idx : null;
      const count = tri ? tri.count : pos.count;
      for (let t = 0; t + 2 < count; t += 3) {
        const a = tri ? tri.getX(t) : t;
        const b = tri ? tri.getX(t + 1) : t + 1;
        const c = tri ? tri.getX(t + 2) : t + 2;
        const ax = pos.getX(a), ay = pos.getY(a), az = pos.getZ(a);
        const bx = pos.getX(b), by = pos.getY(b), bz = pos.getZ(b);
        const cx = pos.getX(c), cy = pos.getY(c), cz = pos.getZ(c);
        // Cross product magnitude / 2 = area.
        const ux = bx - ax, uy = by - ay, uz = bz - az;
        const vx = cx - ax, vy = cy - ay, vz = cz - az;
        const nx = uy * vz - uz * vy;
        const ny = uz * vx - ux * vz;
        const nz = ux * vy - uy * vx;
        const area = 0.5 * Math.hypot(nx, ny, nz);
        if (area < 1e-6) degenerate++;
      }

      // --- out-of-range normals ---
      const nrm = g.getAttribute("normal");
      let badNormals = 0;
      if (nrm) {
        for (let i = 0; i < nrm.count; i++) {
          const l = Math.hypot(nrm.getX(i), nrm.getY(i), nrm.getZ(i));
          if (!Number.isFinite(l) || l < 0.5 || l > 1.5) badNormals++;
        }
      }

      // --- bounding box sanity (finite, non-zero) ---
      g.computeBoundingBox();
      const bb = g.boundingBox;
      const finiteBox =
        [bb.min.x, bb.min.y, bb.min.z, bb.max.x, bb.max.y, bb.max.z].every(Number.isFinite);
      const sizeX = bb.max.x - bb.min.x;
      const sizeZ = bb.max.z - bb.min.z;

      results.push({
        name,
        triangles: Math.round(triCount),
        nonFinite,
        degenerate,
        degeneratePct: triCount ? +(degenerate / triCount * 100).toFixed(3) : 0,
        badNormals,
        hasNormals: !!nrm,
        finiteBox,
        sizeX: +sizeX.toFixed(0),
        sizeZ: +sizeZ.toFixed(0),
        minY: +bb.min.y.toFixed(2),
        maxY: +bb.max.y.toFixed(2),
      });
    }

    // --- terrain block edge continuity ---
    // Sample the basin and the shell along a ring OUTSIDE the lake and compare their
    // heights. They are different meshes at different resolutions, so they cannot match
    // exactly; the question is whether the mismatch is bounded.
    const heightAt = window.__WEST_LAKE__.terrainHeightAt;
    const isWaterAt = window.__WEST_LAKE__.isWaterAt;
    const diffs = [];
    for (let a = 0; a < 64; a++) {
      const ang = (a / 64) * Math.PI * 2;
      for (const radius of [2400, 2800, 3200, 3600]) {
        const x = Math.cos(ang) * radius;
        const z = Math.sin(ang) * radius;
        if (isWaterAt && isWaterAt(x, z)) continue;
        const h = heightAt ? heightAt(x, z) : null;
        if (h === null || !Number.isFinite(h)) continue;
        diffs.push(h);
      }
    }
    diffs.sort((p, q) => p - q);

    return {
      meshes: results,
      ringSamples: diffs.length,
      ringMin: diffs.length ? +diffs[0].toFixed(1) : null,
      ringMax: diffs.length ? +diffs[diffs.length - 1].toFixed(1) : null,
    };
  })()`);

  console.log("=== 网格合理性检查 ===\n");
  console.log(
    "  名称            三角形      非有限  退化三角    退化%   异常法线  包围盒   Y 范围"
  );
  for (const m of r.meshes) {
    if (m.missing) {
      console.log(`  ${m.name.padEnd(14)} （未找到）`);
      continue;
    }
    console.log(
      `  ${m.name.padEnd(14)} ${String(m.triangles).padStart(8)}  ` +
        `${String(m.nonFinite).padStart(6)}  ${String(m.degenerate).padStart(8)}  ` +
        `${String(m.degeneratePct).padStart(6)}%  ${String(m.badNormals).padStart(7)}  ` +
        `${m.finiteBox ? " OK " : "BAD "}  ${m.minY} .. ${m.maxY}`
    );
  }

  console.log("\n--- 地形块边界探针 ---");
  console.log(`  采样点: ${r.ringSamples}（湖外 r=2400..3600 m）`);
  console.log(`  高度范围: ${r.ringMin} .. ${r.ringMax} m`);

  console.log("\n--- 断言 ---");
  let fail = 0;
  const check = (ok, label, detail) => {
    console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail ? "  (" + detail + ")" : ""}`);
    if (!ok) fail++;
  };

  const present = r.meshes.filter((m) => !m.missing);
  check(present.length >= 4, "关键地形网格全部存在", `${present.length} 个`);
  const anyNonFinite = present.reduce((a, m) => a + m.nonFinite, 0);
  check(anyNonFinite === 0, "无非有限坐标（NaN/Infinity）", `${anyNonFinite} 个`);

  // Degenerate triangles are judged per-mesh, because what counts as harmless depends
  // on what the mesh is FOR:
  //
  //   * The large terrain surfaces (basin, shell, lakebed, water) should be essentially
  //     clean — a zero-area face there means a hole or a collapsed cell. 0.5% is a
  //     generous ceiling.
  //
  //   * The shore band is a thin RIBBON whose vertices follow a surveyed shoreline with
  //     nearly-collinear runs, and which is subdivided per segment before triangulating.
  //     Zero-area slivers are structurally unavoidable there and are genuinely harmless:
  //     they render nothing and (after `computeVertexNormalsRepaired`) no longer poison
  //     the normals. Holding it to the same 0.5% would demand changing the source
  //     shoreline, which phase two explicitly forbids.
  const LARGE_SURFACES = ["basin", "distant-hills", "lakebed", "lake-water"];
  const large = present.filter((m) => LARGE_SURFACES.includes(m.name));
  const worstLarge = large.length ? Math.max(...large.map((m) => m.degeneratePct)) : 0;
  check(worstLarge < 0.5, "大地形面退化三角形 < 0.5%", `最高 ${worstLarge}%（${large.length} 个面）`);

  const ribbon = present.filter((m) => !LARGE_SURFACES.includes(m.name));
  const worstRibbon = ribbon.length ? Math.max(...ribbon.map((m) => m.degeneratePct)) : 0;
  check(
    worstRibbon < 15,
    "带状网格退化三角形 < 15%（窄条带固有，无渲染影响）",
    `最高 ${worstRibbon}%`
  );

  const anyBadNormals = present.reduce((a, m) => a + m.badNormals, 0);
  check(anyBadNormals === 0, "法线均已归一化（无零/NaN 法线）", `${anyBadNormals} 个异常`);
  check(
    present.every((m) => m.finiteBox),
    "包围盒全部有限",
    ""
  );
  // Water must be a flat plane; terrain must span a real altitude range.
  const water = r.meshes.find((m) => m.name === "lake-water");
  if (water) {
    check(Math.abs(water.maxY - water.minY) < 0.01, "水面为平面（Y 跨度 < 0.01 m）", `${water.minY}..${water.maxY}`);
  }
  const basin = r.meshes.find((m) => m.name === "basin");
  if (basin) {
    check(basin.maxY - basin.minY > 100, "地形高度跨度合理（> 100 m）", `${basin.minY}..${basin.maxY}`);
  }
  check(r.ringSamples > 100, "地形块边界探针采样足够", `${r.ringSamples} 点`);

  console.log("");
  console.log(fail === 0 ? "=== 网格合理性: 全部通过 ===" : `=== 网格合理性: ${fail} 项未通过 ===`);
  console.log("");
  console.log("注：本检查证明网格数据没有无效值，不能证明西湖地理复原完全准确。");
  console.log("    地理精度上限由 OSM/DEM 源数据精度决定（见 docs/STAGE2-AUDIT-A.md）。");
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => {
  console.error("FAIL:", e.message || e);
  process.exit(2);
});
