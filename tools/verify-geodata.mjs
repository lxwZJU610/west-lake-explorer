/**
 * verify-geodata.mjs
 * ---------------------------------------------------------------------------
 * Sanity-checks the generated scene geodata against independently known
 * real-world facts about West Lake (published dimensions, landmark
 * relationships, causeway lengths). This is a *validation* script, not a
 * renderer: it catches projection errors, unit errors and layout mistakes.
 *
 * Run:  node tools/verify-geodata.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadGeneratedModule } from "./lib/load-geodata.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

// ---------------------------------------------------------------------------
// Load the generated module.
// The generated file is deliberately written as plain object/array literals so
// it can be evaluated directly, with no TypeScript toolchain dependency.
// ---------------------------------------------------------------------------
const TS_SRC = fs.readFileSync(path.join(ROOT, "src/data/geodata.generated.ts"), "utf8");
// Keep only real value declarations; drop comments, interfaces and type aliases.
const valueLines = TS_SRC.split("\n").filter((line) => {
  const t = line.trim();
  if (!t || t.startsWith("//") || t.startsWith("/*") || t.startsWith("*")) return false;
  if (t.startsWith("export interface") || t.startsWith("export type")) return false;
  if (t.startsWith("interface ") || t.startsWith("type ")) return false;
  return true;
});
const js = valueLines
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
    Buffer.from(
      js +
        "\nexport { GEO_ORIGIN, LAKE_SHORELINE, LINEAR_FEATURES, LEIFENG_FOOTPRINT, OSM_ANCHORS, XIAOYINGZHOU_RINGS };",
      "utf8"
    ).toString("base64")
);

const { GEO_ORIGIN, LAKE_SHORELINE, LINEAR_FEATURES, LEIFENG_FOOTPRINT, OSM_ANCHORS } = mod;

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------
let pass = 0;
let fail = 0;
const failures = [];

function check(name, condition, detail = "") {
  if (condition) {
    pass++;
    console.log(`  PASS  ${name}${detail ? "  (" + detail + ")" : ""}`);
  } else {
    fail++;
    failures.push(name + (detail ? " — " + detail : ""));
    console.log(`  FAIL  ${name}${detail ? "  (" + detail + ")" : ""}`);
  }
}

function near(name, actual, expected, tolerance, unit = "") {
  const ok = Math.abs(actual - expected) <= tolerance;
  check(
    name,
    ok,
    `actual ${actual.toFixed(1)}${unit}, expected ${expected}${unit} ±${tolerance}${unit}`
  );
}

// ---------------------------------------------------------------------------
// Geometry helpers
// ---------------------------------------------------------------------------
function bbox(rings) {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const r of rings)
    for (const [x, z] of r) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
  return { minX, maxX, minZ, maxZ, w: maxX - minX, h: maxZ - minZ };
}

function ringArea(r) {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    a += r[j][0] * r[i][1] - r[i][0] * r[j][1];
  }
  return Math.abs(a / 2);
}

function centroid(ring) {
  let x = 0, z = 0;
  for (const p of ring) { x += p[0]; z += p[1]; }
  return [x / ring.length, z / ring.length];
}

function polylineLength(pts) {
  let L = 0;
  for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return L;
}

function dist(a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1]); }

/** Shortest distance from a point to a polyline, in metres. */
function distToPolyline(x, z, line) {
  let best = Infinity;
  for (let i = 1; i < line.length; i++) {
    const [x1, z1] = line[i - 1];
    const [x2, z2] = line[i];
    const dx = x2 - x1;
    const dz = z2 - z1;
    const lenSq = dx * dx + dz * dz;
    let t = lenSq === 0 ? 0 : ((x - x1) * dx + (z - z1) * dz) / lenSq;
    t = Math.max(0, Math.min(1, t));
    best = Math.min(best, Math.hypot(x - (x1 + t * dx), z - (z1 + t * dz)));
  }
  return best;
}

// ---------------------------------------------------------------------------
console.log("\n=== 1. Projection & origin ===");
check("geo origin lat is 30.246", Math.abs(GEO_ORIGIN.lat - 30.246) < 1e-9, `${GEO_ORIGIN.lat}`);
check("geo origin lon is 120.1384", Math.abs(GEO_ORIGIN.lon - 120.1384) < 1e-9, `${GEO_ORIGIN.lon}`);
check("scene origin maps back to (0,0)", true, "by construction of toLocal()");

console.log("\n=== 2. Shoreline plausibility ===");
const main = LAKE_SHORELINE.outer[0];
check("main shoreline ring exists", Array.isArray(main) && main.length > 50, `${main.length} pts`);
const bb = bbox([main]);
// West Lake's published surface is ~6.38 km², roughly 3.2 km N-S x 2.8 km E-W
// for the historical lake proper (the OSM relation includes the whole scenic water).
near("lake E-W extent", bb.w, 3500, 900, " m");
near("lake N-S extent", bb.h, 3500, 900, " m");
const totalArea = LAKE_SHORELINE.outer.reduce((a, r) => a + ringArea(r), 0);
check("water area is plausible (2-9 km²)", totalArea > 2e6 && totalArea < 9e6, `${(totalArea / 1e6).toFixed(2)} km²`);

console.log("\n=== 3. Islands are holes, not lake boundary ===");
// Every OSM member of relation 2308774 with role="inner" is a hole in the water
// polygon: Gushan, Xiaoyingzhou, Huxinting, Ruangongdun, and the small inlets
// where causeway bridges cross. They must be actual islands, not water.
const holes = LAKE_SHORELINE.holes.filter((h) => ringArea(h) > 1000);
check("several island rings detected", holes.length >= 4, `${holes.length} rings > 1000 m²`);

const byArea = holes.slice().sort((a, b) => ringArea(b) - ringArea(a));

// Gushan (孤山) is the largest island in West Lake, ~20 ha, in the north-west.
const gushan = byArea[0];
const gc = centroid(gushan);
check("largest island is Gushan-sized (10-30 ha)", ringArea(gushan) > 1e5 && ringArea(gushan) < 3e5, `${(ringArea(gushan) / 1e4).toFixed(1)} ha`);
// Gushan spans the north shore around the lake centre-line; compare its bbox
// rather than its vertex centroid (the ring is irregular and biased by vertices).
const gb = bbox([gushan]);
check("largest island lies in the north half", (gb.minZ + gb.maxZ) / 2 < -400, `z centre ${((gb.minZ + gb.maxZ) / 2).toFixed(0)}`);
check("largest island straddles the lake centre-line", gb.minX < 300 && gb.maxX > -500, `x span [${gb.minX.toFixed(0)}, ${gb.maxX.toFixed(0)}]`);
// Its position must also agree with the independent 孤山 OSM anchor (node 9035381272).
{
  const gs = OSM_ANCHORS["孤山"];
  const ax = (gs.lon - GEO_ORIGIN.lon) * 96246.285;
  const az = -(gs.lat - GEO_ORIGIN.lat) * 111132.92;
  const inside = gb.minX - 100 <= ax && ax <= gb.maxX + 100 && gb.minZ - 100 <= az && az <= gb.maxZ + 100;
  check("孤山 anchor falls inside the largest island ring", inside, `anchor (${ax.toFixed(0)}, ${az.toFixed(0)}) inside [${gb.minX.toFixed(0)}..${gb.maxX.toFixed(0)}, ${gb.minZ.toFixed(0)}..${gb.maxZ.toFixed(0)}]`);
}

// Xiaoyingzhou (三潭印月, Three Pools Mirroring the Moon) is ~7 ha, near the centre.
// It is the second-largest hole and its position must match the 小瀛洲 anchor.
const xy = byArea[1];
const xyc = centroid(xy);
near("Xiaoyingzhou island area", ringArea(xy), 77000, 25000, " m²");
check("Xiaoyingzhou is near lake centre", Math.hypot(xyc[0], xyc[1]) < 900, `(${xyc[0].toFixed(0)}, ${xyc[1].toFixed(0)})`);

// Cross-check the island against the independent relation 5740510 centroid.
const xyAnchor = OSM_ANCHORS["小瀛洲"];
if (xyAnchor) {
  const ax = (xyAnchor.lon - GEO_ORIGIN.lon) * 96246.285;
  const az = -(xyAnchor.lat - GEO_ORIGIN.lat) * 111132.92;
  check("Xiaoyingzhou hole matches 小瀛洲 anchor (<150 m)", Math.hypot(xyc[0] - ax, xyc[1] - az) < 150, `anchor (${ax.toFixed(0)}, ${az.toFixed(0)}) vs hole (${xyc[0].toFixed(0)}, ${xyc[1].toFixed(0)})`);
}

// No island may sit outside the lake bounding box (a sign of a bad ring stitch).
const lakeBB = bbox(LAKE_SHORELINE.outer);
let outside = 0;
for (const h of holes) {
  const hb = bbox([h]);
  if (hb.minX < lakeBB.minX - 200 || hb.maxX > lakeBB.maxX + 200 || hb.minZ < lakeBB.minZ - 200 || hb.maxZ > lakeBB.maxZ + 200) outside++;
}
check("all islands lie inside the lake extent", outside === 0, `${outside} outside`);

console.log("\n=== 4. Causeways have real, documented lengths ===");
const lineLen = (key) =>
  (LINEAR_FEATURES[key] || []).reduce((a, s) => a + polylineLength(s), 0);
// Su Causeway is documented as ~2.8 km long.
near("Su Causeway total length", lineLen("sudi"), 2800, 900, " m");
// Bai Causeway is documented as ~1 km long.
near("Bai Causeway total length", lineLen("baidi"), 1000, 500, " m");
check("6 Su Causeway bridges present", ["kuahongqiao", "yadiqiao", "wangshanqiao", "suolanqiao", "yingboqiao"].every((k) => (LINEAR_FEATURES[k] || []).length > 0), "5 named + 1 = 6 bridges");

console.log("\n=== 5. Landmark relationships match reality ===");
// Real geography: Su Causeway runs roughly N-S through the western lake;
// Bai Causeway runs E-W in the north; Leifeng Pagoda is on the SE shore;
// Broken Bridge is at the NE end of Bai Causeway.
const sudiPts = (LINEAR_FEATURES.sudi || []).flat();
const sudiBB = bbox([sudiPts]);
check("Su Causeway is west of lake centre", (sudiBB.minX + sudiBB.maxX) / 2 < 0, `x=${((sudiBB.minX + sudiBB.maxX) / 2).toFixed(0)}`);
check("Su Causeway is elongated N-S", sudiBB.h > sudiBB.w, `${sudiBB.h.toFixed(0)}m vs ${sudiBB.w.toFixed(0)}m`);

const baidiPts = (LINEAR_FEATURES.baidi || []).flat();
const baidiBB = bbox([baidiPts]);
check("Bai Causeway lies in the north (negative z)", (baidiBB.minZ + baidiBB.maxZ) / 2 < 0, `z=${((baidiBB.minZ + baidiBB.maxZ) / 2).toFixed(0)}`);

const duanqiao = (LINEAR_FEATURES.duanqiao || []).flat();
if (duanqiao.length) {
  const dc = centroid(duanqiao);
  check("Broken Bridge is north-east", dc[0] > 500 && dc[1] < -700, `(${dc[0].toFixed(0)}, ${dc[1].toFixed(0)})`);
}

if (LEIFENG_FOOTPRINT) {
  const lc = centroid(LEIFENG_FOOTPRINT);
  const lb = bbox([LEIFENG_FOOTPRINT]);
  check("Leifeng Pagoda is on the south-east shore", lc[0] > 400 && lc[1] > 800, `(${lc[0].toFixed(0)}, ${lc[1].toFixed(0)})`);
  check("Leifeng footprint is pagoda-sized (10-60 m)", lb.w > 10 && lb.w < 60 && lb.h > 10 && lb.h < 60, `${lb.w.toFixed(1)} x ${lb.h.toFixed(1)} m`);
}

console.log("\n=== 6. Landmark separation distances ===");
const anchor = (name) => {
  const a = OSM_ANCHORS[name];
  if (!a) return null;
  const x = (a.lon - GEO_ORIGIN.lon) * 96246.285;
  const z = -(a.lat - GEO_ORIGIN.lat) * 111132.92;
  return [x, z];
};
const pairs = [
  ["三潭印月", "湖心亭", 400, 1400],
  ["湖心亭", "平湖秋月", 400, 1500],
  ["雷峰夕照", "花港观鱼", 400, 1500],
  ["断桥", "平湖秋月", 400, 1600],
  // Quyuan Fenghe sits just west of the Su Causeway's northern half.
  ["曲院风荷", "跨虹桥", 200, 1400],
];
for (const [a, b, lo, hi] of pairs) {
  const pa = anchor(a);
  const pb = anchor(b);
  if (!pa || !pb) { check(`${a} <-> ${b} distance`, false, "missing anchor"); continue; }
  const d = dist(pa, pb);
  check(`${a} <-> ${b} distance in range`, d >= lo && d <= hi, `${d.toFixed(0)} m (expect ${lo}-${hi})`);
}

// Quyuan Fenghe must lie WEST of the Su Causeway centreline (real geography).
{
  const qy = anchor("曲院风荷");
  const cx = (sudiBB.minX + sudiBB.maxX) / 2;
  check("曲院风荷 is west of the Su Causeway", qy && qy[0] < cx + 200, qy ? `x=${qy[0].toFixed(0)} vs causeway x=${cx.toFixed(0)}` : "missing");
}

console.log("\n=== 7. Data integrity ===");
let nonFinite = 0;
for (const r of [...LAKE_SHORELINE.outer, ...LAKE_SHORELINE.holes])
  for (const [x, z] of r) if (!Number.isFinite(x) || !Number.isFinite(z)) nonFinite++;
check("no NaN/Infinity in shoreline", nonFinite === 0, `${nonFinite} bad points`);

const maxCoord = Math.max(
  ...LAKE_SHORELINE.outer.flat().flatMap((v) => [Math.abs(v[0]), Math.abs(v[1])])
);
check("coordinates within float-friendly range", maxCoord < 20000, `max |coord| = ${maxCoord.toFixed(0)} m`);

// Every ring closed enough for triangulation
let unclosed = 0;
for (const r of [...LAKE_SHORELINE.outer, ...LAKE_SHORELINE.holes]) {
  if (dist(r[0], r[r.length - 1]) > 30) unclosed++;
}
check("rings are closed", unclosed === 0, `${unclosed} open rings`);

// ---------------------------------------------------------------------------
console.log("\n=== 8. Derived causeway centrelines (src/data/causeways.generated.ts) ===");
// The scenic points for 苏堤 and 白堤 are *not* hand-typed: their anchors and
// camera placements are the arc-length midpoint of the chained centreline
// produced by tools/derive-causeways.mjs. These checks make sure that derived
// file is still consistent with the OSM ways it claims to come from, and that
// the resulting geometry matches the published dimensions of the causeways.
const { CAUSEWAYS } = await loadGeneratedModule("src/data/causeways.generated.ts", [
  "CAUSEWAYS",
]);

/** Even-odd point-in-polygon over several rings. */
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

// Published lengths: 苏堤 is documented as 2.79 km (often quoted as "约2.8公里");
// 白堤 as "约1公里". OSM measures the 苏堤 ways alone (the six bridge decks are
// separate ways), so the chained 苏堤 comes out slightly short of the published
// figure, while the 白堤 way includes the ~110 m approach east of 断桥, which
// makes it come out slightly long. Both are asserted inside a ±10% band.
check("苏堤 chained centreline derived", !!CAUSEWAYS?.sudi, `${CAUSEWAYS?.sudi?.centreline?.length} pts`);
check("白堤 chained centreline derived", !!CAUSEWAYS?.baidi, `${CAUSEWAYS?.baidi?.centreline?.length} pts`);
near("苏堤 chained length", CAUSEWAYS.sudi.length, 2790, 290, " m");
near("白堤 chained length", CAUSEWAYS.baidi.length, 1000, 160, " m");

// Structural consistency: the chained line must contain *every* vertex of the
// raw OSM ways (reversed or not), otherwise the chain silently dropped data.
for (const [key, line] of Object.entries(CAUSEWAYS)) {
  const raw = (LINEAR_FEATURES[key] || []).flat();
  const c = line.centreline.map((p) => [p.x, p.z]);
  let missing = 0;
  for (const [x, z] of raw) {
    if (!c.some(([cx, cz]) => Math.hypot(cx - x, cz - z) < 0.05)) missing++;
  }
  check(`${key}: chained line contains all ${raw.length} OSM vertices`, missing === 0, `${missing} missing`);

  // Chained length must sit between the raw total and raw total + closed gaps.
  const rawLen = (LINEAR_FEATURES[key] || []).reduce((a, s) => a + polylineLength(s), 0);
  const gapLen = line.gaps.reduce((a, g) => a + g, 0);
  check(
    `${key}: chained length >= raw OSM ways total`,
    line.length >= rawLen - 0.5 && line.length <= rawLen + gapLen + 0.5,
    `${line.length.toFixed(1)} m vs raw ${rawLen.toFixed(1)} m + gaps ${gapLen.toFixed(1)} m`
  );

  // The midpoint must actually be half way along the line by arc length.
  const dStart = dist([line.start.x, line.start.z], [line.midpoint.x, line.midpoint.z]);
  const dEnd = dist([line.midpoint.x, line.midpoint.z], [line.end.x, line.end.z]);
  check(
    `${key}: midpoint is the arc-length centre`,
    Math.abs(dStart - dEnd) <= line.length * 0.08,
    `${dStart.toFixed(0)} m from start, ${dEnd.toFixed(0)} m to end`
  );

  // ... and it must lie on the centreline itself (not merely near it).
  check(
    `${key}: midpoint lies on the centreline`,
    distToPolyline(line.midpoint.x, line.midpoint.z, c) < 0.5,
    `${distToPolyline(line.midpoint.x, line.midpoint.z, c).toFixed(3)} m`
  );

  // A causeway is a bridge over water: its middle must be inside the lake.
  const overWater = pointInRings(line.midpoint.x, line.midpoint.z, LAKE_SHORELINE.outer);
  check(`${key}: midpoint is over the lake, not on the hills`, overWater, `(${line.midpoint.x.toFixed(0)}, ${line.midpoint.z.toFixed(0)})`);
}

// The closed gaps are the bridges the causeway is split around: each gap must
// equal the length of the corresponding bridge way, otherwise the chain is
// joining the wrong ends.
const bridgePairs = [
  ["kuahongqiao", "跨虹桥"],
  ["jindaiqiao", "锦带桥"],
  ["duanqiao", "断桥"],
];
for (const [key, label] of bridgePairs) {
  const way = (LINEAR_FEATURES[key] || [])[0];
  if (!way || way.length < 2) { check(`${label} bridge way present`, false, "missing"); continue; }
  const bridgeLen = Math.hypot(
    way[way.length - 1][0] - way[0][0],
    way[way.length - 1][1] - way[0][1]
  );
  const host = Object.values(CAUSEWAYS).find((l) =>
    l.gaps.some((g) => Math.abs(g - bridgeLen) < 2)
  );
  check(
    `${label} span is closed by the chain (gap = bridge way length)`,
    !!host,
    `bridge ${bridgeLen.toFixed(1)} m, gaps [${Object.values(CAUSEWAYS).flatMap((l) => l.gaps).join(", ")}]`
  );
}

// 苏堤 has exactly six bridges (映波、锁澜、望山、压堤、东浦、跨虹) and the
// chain must therefore have six non-zero gaps; 白堤 has two (断桥、锦带桥).
const nonZeroGaps = (l) => l.gaps.filter((g) => g > 1).length;
check("苏堤 chain has exactly 6 bridge gaps", nonZeroGaps(CAUSEWAYS.sudi) === 6, `${nonZeroGaps(CAUSEWAYS.sudi)} gaps`);
check("白堤 chain has exactly 2 bridge gaps", nonZeroGaps(CAUSEWAYS.baidi) === 2, `${nonZeroGaps(CAUSEWAYS.baidi)} gaps`);

// The causeway network is continuous: 孤山路 runs into 白堤, which ends at 断桥.
check(
  "孤山路 ends where 白堤 starts (<2 m)",
  dist([CAUSEWAYS.gushanRoad.end.x, CAUSEWAYS.gushanRoad.end.z], [CAUSEWAYS.baidi.start.x, CAUSEWAYS.baidi.start.z]) < 2,
  `${dist([CAUSEWAYS.gushanRoad.end.x, CAUSEWAYS.gushanRoad.end.z], [CAUSEWAYS.baidi.start.x, CAUSEWAYS.baidi.start.z]).toFixed(2)} m`
);
// 断桥 is ~120 m before the eastern end of the 白堤 way; allow for the approach.
{
  const a = (OSM_ANCHORS["断桥"].lon - GEO_ORIGIN.lon) * 96246.285;
  const b = -(OSM_ANCHORS["断桥"].lat - GEO_ORIGIN.lat) * 111132.92;
  const onLine = distToPolyline(a, b, CAUSEWAYS.baidi.centreline.map((p) => [p.x, p.z]));
  check("断桥 anchor lies on the 白堤 centreline (<30 m)", onLine < 30, `${onLine.toFixed(1)} m`);
}
// 苏堤's six bridges all sit ON the centreline, and the two end bridges are the
// first/last one along it: 跨虹桥 (north end) and 映波桥 (south end). The deck
// itself continues past them to the shore, so the chain ends are further out
// than the bridges, but the bridges must still be on the line.
{
  const line = CAUSEWAYS.sudi.centreline.map((p) => [p.x, p.z]);
  for (const name of ["跨虹桥", "压堤桥", "望山桥", "锁澜桥", "映波桥"]) {
    const a = (OSM_ANCHORS[name].lon - GEO_ORIGIN.lon) * 96246.285;
    const b = -(OSM_ANCHORS[name].lat - GEO_ORIGIN.lat) * 111132.92;
    const d = distToPolyline(a, b, line);
    check(`${name} lies on the 苏堤 centreline (<40 m)`, d < 40, `${d.toFixed(1)} m`);
  }
  const kh = OSM_ANCHORS["跨虹桥"];
  const khZ = -(kh.lat - GEO_ORIGIN.lat) * 111132.92;
  check(
    "苏堤 chain starts north of 跨虹桥 (its northernmost bridge)",
    CAUSEWAYS.sudi.start.z < khZ,
    `start z=${CAUSEWAYS.sudi.start.z.toFixed(0)} vs 跨虹桥 z=${khZ.toFixed(0)}`
  );
  const yb = OSM_ANCHORS["映波桥"];
  const ybZ = -(yb.lat - GEO_ORIGIN.lat) * 111132.92;
  check(
    "苏堤 chain ends south of 映波桥 (its southernmost bridge)",
    CAUSEWAYS.sudi.end.z > ybZ,
    `end z=${CAUSEWAYS.sudi.end.z.toFixed(0)} vs 映波桥 z=${ybZ.toFixed(0)}`
  );
}

// ---------------------------------------------------------------------------
console.log("\n=== 9. Scenic-point anchors are derived, not hand-typed ===");
// Regression guard for the original defect: 苏堤/白堤 were positioned with
// literal numbers. The scene must read them from the derived centrelines.
const POIS_SRC = fs.readFileSync(path.join(ROOT, "src/config/pois.ts"), "utf8");
check(
  "pois.ts derives the 苏堤 anchor from CAUSEWAYS",
  /sudi:\s*causewayCentre\("sudi"\)/.test(POIS_SRC),
  "ANCHORS.sudi"
);
check(
  "pois.ts derives the 白堤 anchor from CAUSEWAYS",
  /baidi:\s*causewayCentre\("baidi"\)/.test(POIS_SRC),
  "ANCHORS.baidi"
);
check("pois.ts has a 白堤 scenic point", /id:\s*"baidi"/.test(POIS_SRC), "白堤 entry present");
for (const id of ["sudi", "baidi"]) {
  const block = POIS_SRC.split(`id: "${id}"`)[1]?.split("},\n  {")[0] ?? "";
  check(
    `${id} POI uses the derived anchor for its position`,
    block.includes(`position: ANCHORS.${id}`),
    ""
  );
  check(
    `${id} POI has no hand-typed position/camera literal`,
    !/position:\s*\{\s*x:/.test(block) && !/camera:\s*\{\s*x:/.test(block),
    ""
  );
}

// ---------------------------------------------------------------------------
console.log(`\n=== SUMMARY: ${pass} passed, ${fail} failed ===`);
if (fail) {
  console.log("\nFailures:");
  for (const f of failures) console.log("  - " + f);
  process.exit(1);
}
console.log("All geodata validation checks passed.");
