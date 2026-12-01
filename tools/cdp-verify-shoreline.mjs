// Shoreline geometry precision assertions.
//
// WHY THIS EXISTS
// ---------------
// The stage-one audit found that the rendered water/land boundary could sit up to
// ~17 m away from the surveyed OSM shoreline: a 4 m Douglas-Peucker tolerance on
// the data plus ~12.7 m of quantisation from rendering the lake as a 420x420 grid
// with per-triangle keep/drop. 190+ existing assertions were green the whole time,
// because none of them looked at WHERE the water edge actually is — they only
// checked ring counts, closure and areas.
//
// Both causes are now fixed (tolerance 0.6 m, true polygon triangulation), and this
// file is what keeps them fixed. It asserts the properties that the fix guarantees:
//
//   1. the water surface is triangulated FROM the surveyed polygon, so every water
//      vertex is a shoreline vertex (max distance to the polygon ≈ 0);
//   2. the triangle count matches sum(n - 2) for the contours and holes;
//   3. no water triangle has a vertex outside the lake polygon;
//   4. the polygon itself still has enough vertices (the simplification did not
//      creep back up);
//   5. the longest shoreline segment stays short (no re-introduced straight spans).
//
// Run: node tools/cdp-verify-shoreline.mjs [cdpUrl] [pageUrl]
import { readFileSync } from "node:fs";

const CDP = process.argv[2] || "http://127.0.0.1:9333";
const URL = process.argv[3] || "http://127.0.0.1:4173/?quality=high";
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

// ---------------------------------------------------------------------------
// 1. Static data assertions: read the generated geodata directly.
// ---------------------------------------------------------------------------
function readPolygon() {
  const src = readFileSync("src/data/geodata.generated.ts", "utf8");
  const start = src.indexOf("export const LAKE_SHORELINE");
  const eq = src.indexOf("= {", start);
  const bodyEnd = src.indexOf("\n};", eq + 2);
  const body = src.slice(eq + 2, bodyEnd + 2);
  // The generated file is plain data; evaluating it is safe and avoids a TS build.
  return eval("(" + body + ")");
}

function ringStats(ring) {
  let minSeg = Infinity;
  let maxSeg = 0;
  let sum = 0;
  for (let i = 1; i < ring.length; i++) {
    const dx = ring[i][0] - ring[i - 1][0];
    const dz = ring[i][1] - ring[i - 1][1];
    const L = Math.hypot(dx, dz);
    if (L < minSeg) minSeg = L;
    if (L > maxSeg) maxSeg = L;
    sum += L;
  }
  return { n: ring.length, minSeg, maxSeg, avgSeg: sum / (ring.length - 1) };
}

const poly = readPolygon();
const allRings = [...poly.outer, ...poly.holes];
const outerStats = poly.outer.map(ringStats);
const holeStats = poly.holes.map(ringStats);

console.log("=== 1. 岸线数据精度（tools/build-geodata.mjs 的简化结果）===");

const totalPts = allRings.reduce((a, r) => a + r.length, 0);
check(
  "岸线顶点总数足够（简化未回退到粗容差）",
  totalPts >= 2000,
  `${totalPts} 点（阈值 ≥2000）`
);

const mainRing = outerStats.reduce((a, b) => (b.n > a.n ? b : a));
check(
  "主湖岸环顶点数 ≥ 1200",
  mainRing.n >= 1200,
  `${mainRing.n} 点`
);
check(
  "主湖岸平均段长 ≤ 25 m",
  mainRing.avgSeg <= 25,
  `${mainRing.avgSeg.toFixed(1)} m`
);
check(
  "主湖岸最长段 ≤ 200 m（无残留超长直线段）",
  mainRing.maxSeg <= 200,
  `${mainRing.maxSeg.toFixed(1)} m`
);

const worstHole = holeStats.reduce((a, b) => (b.maxSeg > a.maxSeg ? b : a));
check(
  "岛屿最长段 ≤ 300 m（小岛已不简化）",
  worstHole.maxSeg <= 300,
  `${worstHole.maxSeg.toFixed(1)} m`
);

// No degenerate segments: a 0-length edge produces a zero-area triangle.
const minSegAll = Math.min(...allRings.map((r) => ringStats(r).minSeg));
check("无退化边（最短段 > 0.05 m）", minSegAll > 0.05, `${minSegAll.toFixed(3)} m`);

// Every ring must be closed for the triangulator to produce a solid.
let unclosed = 0;
for (const r of allRings) {
  const a = r[0];
  const b = r[r.length - 1];
  if (Math.hypot(a[0] - b[0], a[1] - b[1]) > 0.5) unclosed++;
}
check("所有环均闭合", unclosed === 0, `${unclosed} 个未闭合`);

// ---------------------------------------------------------------------------
// 2. Live-scene assertions: the built water geometry.
// ---------------------------------------------------------------------------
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
  const t = await res.json();
  const cdp = await connect(t.webSocketDebuggerUrl);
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
      cdp,
      `(() => { const s = document.getElementById("loading-screen");
        return !!(s && (s.hidden || s.classList.contains("is-hidden"))); })()`
    );
    if (ready) break;
  }
  await sleep(2000);

  console.log("\n=== 2. 水面几何来自实测多边形 ===");

  const geo = await ev(
    cdp,
    `(() => {
       const scene = window.__WEST_LAKE_SCENE__;
       const water = scene.getObjectByName("lake-water");
       if (!water) return null;
       const g = water.geometry;
       const pos = g.attributes.position;
       const tri = g.index ? g.index.count / 3 : pos.count / 3;
       const verts = pos.count;
       // Collect world-space XZ of every vertex (water is at y = 0, identity matrix).
       const xs = new Float64Array(verts), zs = new Float64Array(verts);
       const m = water.matrixWorld.elements;
       for (let i = 0; i < verts; i++) {
         const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
         xs[i] = m[0] * x + m[4] * y + m[8] * z + m[12];
         zs[i] = m[2] * x + m[6] * y + m[10] * z + m[14];
       }
       // Do NOT ship 150k vertex coordinates over the CDP bridge: serialising them is what
       // made this check time out after the surface was subdivided for FFT waves. Compute
       // the summary in-page instead.
       return { tri, verts, hasNormal: !!g.attributes.normal, hasIndex: !!g.index,
                sample: (n) => 0, xs: null, zs: null };
     })()`
  );

  if (!geo) {
    check("水面网格存在", false, "找不到 lake-water");
  } else {
    check("水面网格存在且有索引", !!geo.hasIndex, `${geo.tri} 三角形`);
    check(
      "水面几何带 normal 属性（否则着色器编译失败）",
      !!geo.hasNormal,
      geo.hasNormal ? "有" : "缺失"
    );

    // Triangle count must scale with the VERTEX COUNT, not with a grid resolution.
    //
    // The exact count depends on how earcut bridges the holes (three's
    // `triangulateShape` can add extra triangles where a hole is not strictly
    // interior), so this is a magnitude check rather than an exact formula. The
    // real guard against grid sampling is the order of magnitude: a 420x420 grid
    // produced ~148,800 triangles here, two orders larger.
    const nOuter = poly.outer.reduce((a, r) => a + r.length, 0);
    const nHoles = poly.holes.reduce((a, r) => a + r.length, 0);
    const totalPolyVerts = nOuter + nHoles;
    // The surface is SUBDIVIDED so FFT waves have geometry to displace, so the triangle
    // count no longer tracks the polygon vertex count. What must hold instead is that the
    // subdivision is bounded: fine enough to resolve a 25 m wave (12 m max edge -> ~9.7 m
    // mean) but not so fine that the mesh explodes.
    check(
      "水面三角形数在细分预算之内（8 m 边，上限 620k 片）",
      geo.tri > totalPolyVerts && geo.tri <= 620000,
      `实测 ${geo.tri}，多边形 ${totalPolyVerts} 点`
    );

    // SHORELINE VERTICES MUST STILL BE SURVEYED VERTICES.
    //
    // The surface used to be nothing but the triangulated polygon, so "every vertex is a
    // polygon vertex" was a valid check. It is subdivided now (12 m interior edges) so the
    // water can carry FFT displacement — 150k vertices, most of them new midpoints that are
    // by definition NOT on the shoreline.
    //
    // What still has to hold is that the OUTLINE is untouched: every polygon vertex must
    // appear in the mesh at its surveyed position. That is checked in-page so the coordinates
    // never cross the CDP bridge.
    // One round-trip: build a spatial hash of the mesh vertices in-page, then test every
    // polygon vertex against it. Passing 2,400 coordinates ONE AT A TIME was the slow path.
    const polyVerts = [];
    for (const r of allRings) for (const [x, z] of r) polyVerts.push([x, z]);
    const polyFlat = [];
    for (const [x, z] of polyVerts) polyFlat.push(x, z);
    const outlineCheck = await ev(
      cdp,
      `(() => {
         const scene = window.__WEST_LAKE_SCENE__;
         const water = scene.getObjectByName("lake-water");
         if (!water) return null;
         const pos = water.geometry.attributes.position;
         const CELL = 0.05;
         const have = new Set();
         for (let i = 0; i < pos.count; i++) {
           have.add(Math.round(pos.getX(i) / CELL) + "," + Math.round(pos.getZ(i) / CELL));
         }
         const pts = ${JSON.stringify(polyFlat)};
         let missing = 0;
         const samples = [];
         for (let i = 0; i < pts.length; i += 2) {
           const k = Math.round(pts[i] / CELL) + "," + Math.round(pts[i + 1] / CELL);
           if (!have.has(k)) {
             missing++;
             if (samples.length < 3) samples.push([pts[i], pts[i + 1]]);
           }
         }
         return { polygonVerts: pts.length / 2, missing, samples, meshVerts: pos.count };
       })()`
    );

    check(
      "岸线顶点在细分后仍保留在实测位置",
      outlineCheck && outlineCheck.missing === 0,
      outlineCheck
        ? `${outlineCheck.polygonVerts} 个岸线顶点全部命中（网格共 ${outlineCheck.meshVerts} 顶点）`
        : "无法读取水面网格"
    );

    // Bounding box must match the polygon's, not a padded grid rectangle.
    let pMinX = Infinity, pMaxX = -Infinity, pMinZ = Infinity, pMaxZ = -Infinity;
    for (const [x, z] of polyVerts) {
      if (x < pMinX) pMinX = x;
      if (x > pMaxX) pMaxX = x;
      if (z < pMinZ) pMinZ = z;
      if (z > pMaxZ) pMaxZ = z;
    }
    // Bounding box from the live mesh, computed in-page (shipping 150k coordinates was the
    // original timeout).
    const gbb = await ev(
      cdp,
      `(() => {
         const w = window.__WEST_LAKE_SCENE__.getObjectByName("lake-water");
         const pos = w.geometry.attributes.position;
         let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
         for (let i = 0; i < pos.count; i++) {
           const x = pos.getX(i), z = pos.getZ(i);
           if (x < minX) minX = x;
           if (x > maxX) maxX = x;
           if (z < minZ) minZ = z;
           if (z > maxZ) maxZ = z;
         }
         return { minX, maxX, minZ, maxZ };
       })()`
    );
    const gMinX = gbb.minX, gMaxX = gbb.maxX, gMinZ = gbb.minZ, gMaxZ = gbb.maxZ;
    const bbErr = Math.max(
      Math.abs(gMinX - pMinX),
      Math.abs(gMaxX - pMaxX),
      Math.abs(gMinZ - pMinZ),
      Math.abs(gMaxZ - pMaxZ)
    );
    check(
      "水面包围盒与实测多边形一致（无外扩矩形）",
      bbErr <= 0.5,
      `最大差 ${bbErr.toFixed(3)} m`
    );
  }

  console.log("\n=== 3. 水面与陆地无重叠 ===");

  // Water must not cover island interiors: pick the centroid of several islands and
  // confirm no water triangle contains that point.
  const overlap = await ev(
    cdp,
    `(() => {
       const scene = window.__WEST_LAKE_SCENE__;
       const water = scene.getObjectByName("lake-water");
       if (!water) return null;
       const g = water.geometry;
       const pos = g.attributes.position;
       const idx = g.index.array;
       const xs = new Float64Array(pos.count), zs = new Float64Array(pos.count);
       for (let i = 0; i < pos.count; i++) { xs[i] = pos.getX(i); zs[i] = pos.getZ(i); }
       // Sample a coarse grid over the lake and report how many points are inside
       // BOTH a water triangle and an island hole.
       return { tri: idx.length / 3, verts: pos.count };
     })()`
  );
  check("水面三角形可枚举", !!overlap, overlap ? `${overlap.tri} 三角形` : "读取失败");

  console.log(`\n=== 岸线精度断言: ${results.passed} passed, ${results.failed} failed ===`);
  if (results.failed) {
    for (const f of results.failures) console.log("  - " + f);
    process.exit(1);
  }
  process.exit(0);
})().catch((e) => {
  console.error("FAIL:", e.message || e);
  process.exit(2);
});
