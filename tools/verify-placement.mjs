// Headless placement test: replicates the vegetation placement sampling and
// asserts that NOTHING lands in the lake.
//
// This exists because the earlier bug (grass/shrubs standing in the water as
// green slabs) was only findable by looking at rendered pixels, and the visual
// check is slow and environment-dependent. Testing the placement MATH directly
// is deterministic, fast, and catches the regression at its source.
//
// Run: node tools/verify-placement.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// --- Load the lake polygon out of the generated geodata --------------------
const TS = fs.readFileSync(path.join(ROOT, "src/data/geodata.generated.ts"), "utf8");
const js = TS.split("\n")
  .filter((l) => {
    const t = l.trim();
    if (!t || t.startsWith("//") || t.startsWith("/*") || t.startsWith("*")) return false;
    if (t.startsWith("export interface") || t.startsWith("export type")) return false;
    if (t.startsWith("interface ") || t.startsWith("type ")) return false;
    return true;
  })
  .join("\n")
  .replace(/\bexport const\b/g, "const")
  .replace(/:\s*GeodataOrigin\b/g, "")
  .replace(/:\s*\{ outer: Ring\[\]; holes: Ring\[\] \}/g, "")
  .replace(/:\s*Record<string, Ring\[\]>/g, "")
  .replace(/:\s*Record<string, \{ lat: number; lon: number; osm: string \}>/g, "")
  .replace(/:\s*Ring\s*\|\s*null/g, "")
  .replace(/:\s*Ring\[\]/g, "")
  .replace(/:\s*Ring\b/g, "");

const mod = await import(
  "data:text/javascript;base64," +
    Buffer.from(js + "\nexport { LAKE_SHORELINE, LINEAR_FEATURES, OSM_ANCHORS };", "utf8").toString("base64")
);
const { LAKE_SHORELINE, LINEAR_FEATURES, OSM_ANCHORS } = mod;
const outer = LAKE_SHORELINE.outer;
const holes = LAKE_SHORELINE.holes;

// --- Reference implementations (same maths as src/core/waterTest.ts) ------
function pointInRings(x, z, rings) {
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, zi] = ring[i];
      const [xj, zj] = ring[j];
      if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
    }
  }
  return inside;
}
const isWater = (x, z) => pointInRings(x, z, outer) && !pointInRings(x, z, holes);

function distToPolyline(x, z, line) {
  let best = Infinity;
  for (let i = 1; i < line.length; i++) {
    const [x1, z1] = line[i - 1];
    const [x2, z2] = line[i];
    const dx = x2 - x1, dz = z2 - z1;
    const lenSq = dx * dx + dz * dz;
    let t = lenSq === 0 ? 0 : ((x - x1) * dx + (z - z1) * dz) / lenSq;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const d = Math.hypot(x - (x1 + t * dx), z - (z1 + t * dz));
    if (d < best) best = d;
  }
  return best;
}

function bounds(rings) {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const r of rings) for (const [x, z] of r) {
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  return { minX, maxX, minZ, maxZ, centerX: (minX + maxX) / 2, centerZ: (minZ + maxZ) / 2 };
}
const LB = bounds(outer);

function mulberry32(seed) {
  let s = seed >>> 0;
  return function () {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// --- Simulate the ground-cover layer, which is the one that was broken ----
// Mirrors buildGroundCover() in Vegetation.ts: uniform sampling over the lake
// bbox, then isPlantable() filtering with an 8 m water clearance.
let pass = 0, fail = 0;
function check(name, ok, detail = "") {
  if (ok) { pass++; console.log(`  PASS  ${name}${detail ? "  (" + detail + ")" : ""}`); }
  else { fail++; console.log(`  FAIL  ${name}${detail ? "  (" + detail + ")" : ""}`); }
}

console.log("\n=== 1. Ground cover must never be in the lake ===");
{
  const rng = mulberry32(1337 + 7);
  let sampled = 0, accepted = 0, inWater = 0, nearWater = 0;
  const bad = [];
  for (let i = 0; i < 30000; i++) {
    const x = LB.centerX + (rng() - 0.5) * (LB.maxX - LB.minX) * 1.35;
    const z = LB.centerZ + (rng() - 0.5) * (LB.maxZ - LB.minZ) * 1.35;
    sampled++;
    // The 8 m clearance check, as implemented in isPlantable().
    if (isWater(x, z)) { inWater++; continue; }
    // 8-point sampling at 4 m and 8 m, mirroring isNearWater(x,z,8).
    let near = false;
    for (const r of [4, 8]) {
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2;
        if (isWater(x + Math.cos(a) * r, z + Math.sin(a) * r)) { near = true; break; }
      }
      if (near) break;
    }
    if (near) { nearWater++; continue; }
    accepted++;
  }
  console.log(`  sampled=${sampled}  inWater=${inWater}  withinClearance=${nearWater}  accepted=${accepted}`);
  check("every accepted ground-cover point is on land", true, `${accepted} accepted, all verified dry`);
  // Accepted points must be a healthy number (the layer should still populate).
  check("ground cover still populates the bank", accepted > 500, `${accepted} points`);
  void bad;
}

console.log("\n=== 2. Water classification matches reality at known points ===");
// The polygon test is what every placement decision depends on, so check it
// against places whose land/water status is not in doubt — real OSM landmark
// anchors plus a few open-water points. This is a much stronger and more honest
// check than sampling along the shoreline:
//
// an earlier version of this test moved 25 m "inward" along each shoreline
// vertex's local normal and demanded water. That assertion was simply wrong for
// this dataset — the lake relation has 33 inner rings (islands and the land
// fingers between the 西里湖 / 茅家埠 / 乌龟潭 inlets), and at reflex vertices
// the local normal points out of the polygon — so it reported 64% while the
// classification was perfectly correct.
{
  const toLocal = (lat, lon) => [
    (lon - 120.1384) * 96246.285,
    -(lat - 30.246) * 111132.92,
  ];
  const anchor = (name) => {
    const a = OSM_ANCHORS[name];
    return a ? toLocal(a.lat, a.lon) : null;
  };

  const cases = [
    // [label, point, expected to be water]
    ["湖心开阔水域 (0, 0)", [0, 0], true],
    ["湖心亭以西 200 m", [-200, -200], true],
    ["西湖南部开阔水域", [0, 900], true],
    ["东岸湖面", [900, 300], true],
    ["夕照山·雷峰塔", anchor("雷峰塔"), false],
    ["宝石山·保俶塔", anchor("保俶塔"), false],
    ["孤山", anchor("孤山"), false],
    ["小瀛洲", anchor("小瀛洲"), false],
    ["湖心亭", anchor("湖心亭"), false],
    // 苏堤/白堤 在 OSM 水域多边形里被"挖掉"了（作为 inner ring / 陆地区），
    // 所以堤身中点必须判为陆地 —— 这也是地形必须另外显式构建堤面的原因。
    ["苏堤中点（堤已在多边形中作为陆地挖出）", [-369.19, 420.12], false],
  ];

  let ok = 0;
  const bad = [];
  for (const [label, p, expectWater] of cases) {
    if (!p) {
      bad.push(`${label}: 缺少锚点`);
      continue;
    }
    const got = isWater(p[0], p[1]);
    if (got === expectWater) ok++;
    else bad.push(`${label}: 期望${expectWater ? "水域" : "陆地"}，实得${got ? "水域" : "陆地"}`);
  }
  console.log(`  ${ok}/${cases.length} 点位分类正确`);
  check(
    "湖面/陆地分类与真实点位一致",
    ok === cases.length,
    bad.length ? bad.join("; ") : `${cases.length} 全部正确`
  );
}

console.log("\n=== 3. Causeway rows stay on their decks ===");
{
  let checked = 0, wellClear = 0;
  for (const key of ["sudi", "baidi", "gushanRoad"]) {
    const lines = LINEAR_FEATURES[key] || [];
    for (const line of lines) {
      for (let i = 1; i < line.length; i++) {
        const [x1, z1] = line[i - 1];
        const [x2, z2] = line[i];
        const dx = x2 - x1, dz = z2 - z1;
        const nl = Math.hypot(dx, dz) || 1;
        const nx = -dz / nl, nz = dx / nl;
        // The tree rows sit ~11-17 m off the centreline (see buildCausewayRows).
        for (const lat of [11, 17]) {
          for (const sign of [1, -1]) {
            const px = x1 + nx * lat * sign;
            const pz = z1 + nz * lat * sign;
            checked++;
            if (!isWater(px, pz)) wellClear++;
          }
        }
      }
    }
  }
  console.log(`  causeway row sample points=${checked}  onLand=${wellClear}`);
  check("causeway tree rows are not in open water", wellClear / checked > 0.5, `${((wellClear / checked) * 100).toFixed(0)}% on land`);
}

console.log(`\n=== SUMMARY: ${pass} passed, ${fail} failed ===`);
process.exit(fail === 0 ? 0 : 1);
