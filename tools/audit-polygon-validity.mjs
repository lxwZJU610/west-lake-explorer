// Check the shoreline polygons for self-intersection and validity.
//
// WHY THIS IS SEPARATE FROM THE QUALITY AUDIT
// -------------------------------------------
// `THREE.ShapeUtils.triangulateShape` (earcut) gives up silently on a self-intersecting
// ring: it produces a partial triangulation with no error. The existing shoreline
// assertions check that the resulting water mesh covers the lake, but they cannot tell
// whether a MISSING patch is due to clipping or to an invalid input polygon.
//
// Task A explicitly asks to verify that the polygon is closed and that triangulation is
// valid, so this checks the input directly:
//   * segment-segment intersections between non-adjacent edges
//   * ring orientation (outer CCW, holes CW is not required here, but it is reported)
//   * that every hole is inside the outer ring
//   * that holes do not overlap each other
//
// Run: node tools/audit-polygon-validity.mjs
import { readFileSync } from "node:fs";

const geo = readFileSync("src/data/geodata.generated.ts", "utf8");

function ringsFromSource() {
  const out = { outer: [], holes: [] };
  const start = geo.indexOf("export const LAKE_SHORELINE");
  if (start < 0) return out;
  const eq = geo.indexOf("= ", start);
  let depth = 0;
  let end = -1;
  for (let i = eq; i < geo.length; i++) {
    const c = geo[i];
    if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") {
      depth--;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  const value = new Function("return (" + geo.slice(eq + 1, end + 1) + ");")();
  out.outer = value.outer ?? [];
  out.holes = value.holes ?? [];
  return out;
}

const { outer, holes } = ringsFromSource();
let fail = 0;
const report = (ok, label, detail) => {
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail ? "  (" + detail + ")" : ""}`);
  if (!ok) fail++;
};

/** Proper segment intersection test (excludes shared endpoints). */
function segmentsIntersect(p1, p2, p3, p4) {
  const d1x = p4[0] - p3[0];
  const d1z = p4[1] - p3[1];
  const d2x = p2[0] - p1[0];
  const d2z = p2[1] - p1[1];
  const den = d1x * d2z - d1z * d2x;
  if (Math.abs(den) < 1e-12) return false; // parallel
  const t = ((p1[0] - p3[0]) * d2z - (p1[1] - p3[1]) * d2x) / den;
  const u = ((p1[0] - p3[0]) * d1z - (p1[1] - p3[1]) * d1x) / den;
  const EPS = 1e-9;
  return t > EPS && t < 1 - EPS && u > EPS && u < 1 - EPS;
}

/** Signed area (shoelace). Positive = counter-clockwise in a y-up (x,z) frame. */
function signedArea(ring) {
  let a = 0;
  for (let i = 0, n = ring.length; i < n; i++) {
    const p = ring[i];
    const q = ring[(i + 1) % n];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

/** Even-odd point-in-polygon. */
function inside(x, z, ring) {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const zi = ring[i][1];
    const xj = ring[j][0];
    const zj = ring[j][1];
    if (zi > z !== zj > z) {
      const xc = ((xj - xi) * (z - zi)) / (zj - zi) + xi;
      if (x < xc) c = !c;
    }
  }
  return c;
}

console.log("=== 多边形有效性检查 ===\n");

/** Self-intersection across all rings. */
function checkSelfIntersect(ring, label) {
  const n = ring.length;
  const hits = [];
  // n is up to 1313, so the O(n^2) test is ~860k segment pairs — acceptable for a
  // one-off audit. Adjacent edges share an endpoint and are skipped.
  for (let i = 0; i < n; i++) {
    const a1 = ring[i];
    const a2 = ring[(i + 1) % n];
    if (Math.hypot(a2[0] - a1[0], a2[1] - a1[1]) < 1e-9) continue;
    for (let j = i + 1; j < n; j++) {
      if (j === i) continue;
      // Skip edges that share a vertex with edge i.
      if (j === i + 1 || (i === 0 && j === n - 1)) continue;
      const b1 = ring[j];
      const b2 = ring[(j + 1) % n];
      if (Math.hypot(b2[0] - b1[0], b2[1] - b1[1]) < 1e-9) continue;
      if (segmentsIntersect(a1, a2, b1, b2)) {
        hits.push([i, j]);
        if (hits.length > 8) break;
      }
    }
    if (hits.length > 8) break;
  }
  report(hits.length === 0, `${label} 无自相交`, hits.length ? `${hits.length}+ 处，首处边 ${hits[0][0]}×${hits[0][1]}` : "已检全部边对");
}

outer.forEach((ring, i) => {
  checkSelfIntersect(ring, `外环 ${i}`);
  const a = signedArea(ring);
  console.log(`        外环 ${i} 有向面积 ${(Math.abs(a) / 1e6).toFixed(3)} km² 方向 ${a > 0 ? "CCW" : "CW"}`);
});

// Holes: self-intersection + containment + mutual overlap.
holes.forEach((ring, i) => checkSelfIntersect(ring, `岛屿环 ${i}`));

console.log("");
let notInside = 0;
holes.forEach((ring, i) => {
  const c = ring[0];
  const inAny = outer.some((o) => inside(c[0], c[1], o));
  if (!inAny) {
    notInside++;
    console.log(`        岛屿环 ${i} 首点不在任何外环内！`);
  }
});
report(notInside === 0, "所有岛屿环都落在外环内部", `${holes.length} 个岛屿环`);

// Mutual overlap between islands.
//
// IMPORTANT: full nesting is LEGAL and real here. 小瀛洲 is the classic
// "湖中有岛、岛中有湖、湖中又有岛" layout: its outer island ring contains a pond, and
// the pond contains small islets. Ring 31 (223 m², 9 vertices) lies entirely inside
// ring 1 (77,360 m²) — all 9 of its vertices test inside — so that pair is a genuine
// nested feature, not a data error.
//
// What would be a real problem is a PARTIAL overlap: two rings crossing each other,
// which makes the hole set ambiguous for earcut. That is what this checks.
console.log("");
function ringCrosses(r1, r2) {
  // Partial overlap = some vertices of each inside the other, but not all.
  let inA = 0;
  for (const p of r1) if (inside(p[0], p[1], r2)) inA++;
  let inB = 0;
  for (const p of r2) if (inside(p[0], p[1], r1)) inB++;
  const fullyA = inA === r1.length;
  const fullyB = inB === r2.length;
  const noneA = inA === 0;
  const noneB = inB === 0;
  // Disjoint (none/none) or fully nested (all/all) are fine.
  if (noneA && noneB) return false;
  if (fullyA || fullyB) return false;
  return true;
}

let partial = 0;
let nested = 0;
for (let i = 0; i < holes.length; i++) {
  for (let j = i + 1; j < holes.length; j++) {
    if (ringCrosses(holes[i], holes[j])) {
      partial++;
      if (partial <= 5) console.log(`        岛屿环 ${i} 与 ${j} 部分重叠（交叉）`);
    } else {
      const inI = holes[i].every((p) => inside(p[0], p[1], holes[j]));
      const inJ = holes[j].every((p) => inside(p[0], p[1], holes[i]));
      if (inI || inJ) {
        nested++;
        if (nested <= 5) console.log(`        岛屿环 ${i} / ${j} 完全嵌套（合法，岛中有湖）`);
      }
    }
  }
}
report(partial === 0, "岛屿之间无部分重叠（完全嵌套是合法的）", `${partial} 处交叉，${nested} 处嵌套`);

console.log("");
console.log(fail === 0 ? "=== 多边形有效性: 全部通过 ===" : `=== 多边形有效性: ${fail} 项未通过 ===`);
process.exit(fail === 0 ? 0 : 1);
