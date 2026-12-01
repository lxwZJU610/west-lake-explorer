/**
 * build-geodata.mjs
 * ---------------------------------------------------------------------------
 * Converts raw OpenStreetMap / Overpass API responses (in ./data) into the
 * compact, engine-ready geometry module used by the Three.js scene
 * (src/data/geodata.generated.ts).
 *
 * Data source : OpenStreetMap contributors, via the Overpass API.
 * License     : ODbL 1.0 — attribution required, share-alike for derived DBs.
 *
 * Run:  npm run geo:build
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DATA = path.join(ROOT, "data");
const OUT = path.join(ROOT, "src", "data", "geodata.generated.ts");

/**
 * World origin: the visual centre of West Lake, in WGS84 degrees.
 * Chosen as the average of the lake bounding box so that the scene stays
 * numerically close to the origin (good for float precision in the GPU).
 */
export const ORIGIN = { lat: 30.246, lon: 120.1384 };

const M_PER_DEG_LAT = 111132.92;
const M_PER_DEG_LON_AT = (lat) => 111412.84 * Math.cos((lat * Math.PI) / 180);

/** WGS84 -> local ENU metres (x = east, z = south), y is up. */
export function toLocal(lat, lon, origin = ORIGIN) {
  const x = (lon - origin.lon) * M_PER_DEG_LON_AT(origin.lat);
  const z = -(lat - origin.lat) * M_PER_DEG_LAT;
  return [x, z];
}

function readJson(file) {
  const p = path.join(DATA, file);
  if (!fs.existsSync(p)) return null;
  return JSON.parse(fs.readFileSync(p, "utf8"));
}

/** Douglas–Peucker simplification in local metres. */
function simplify(points, tolerance) {
  if (points.length < 3) return points.slice();
  const sqTol = tolerance * tolerance;
  const keep = new Array(points.length).fill(false);
  keep[0] = true;
  keep[points.length - 1] = true;

  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [first, last] = stack.pop();
    let maxDist = -1;
    let index = -1;
    const [x1, z1] = points[first];
    const [x2, z2] = points[last];
    const dx = x2 - x1;
    const dz = z2 - z1;
    const lenSq = dx * dx + dz * dz;

    for (let i = first + 1; i < last; i++) {
      const [px, pz] = points[i];
      let d;
      if (lenSq === 0) {
        d = (px - x1) ** 2 + (pz - z1) ** 2;
      } else {
        let t = ((px - x1) * dx + (pz - z1) * dz) / lenSq;
        t = Math.max(0, Math.min(1, t));
        d = (px - (x1 + t * dx)) ** 2 + (pz - (z1 + t * dz)) ** 2;
      }
      if (d > maxDist) {
        maxDist = d;
        index = i;
      }
    }
    if (maxDist > sqTol && index > 0) {
      keep[index] = true;
      stack.push([first, index], [index, last]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

/** Signed area (shoelace) in local metres; positive = counter-clockwise. */
function signedArea(ring) {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    a += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  }
  return a / 2;
}

/** Closed-ring perimeter in metres (includes the closing segment). */
function ringPerimeter(ring) {
  let p = 0;
  for (let i = 1; i < ring.length; i++) {
    p += Math.hypot(ring[i][0] - ring[i - 1][0], ring[i][1] - ring[i - 1][1]);
  }
  // Closing edge, unless the ring already repeats its first point.
  const a = ring[0];
  const b = ring[ring.length - 1];
  const gap = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (gap > 1e-6) p += gap;
  return p;
}

/** Stitch an unordered set of way segments into closed rings. */
function stitchRings(segments, tol = 1.0) {
  const segs = segments.map((s) => s.slice()).filter((s) => s.length >= 2);
  const rings = [];
  while (segs.length) {
    let ring = segs.shift();
    let extended = true;
    while (extended) {
      extended = false;
      const head = ring[0];
      const tail = ring[ring.length - 1];
      if (Math.hypot(head[0] - tail[0], head[1] - tail[1]) < tol) break;
      for (let i = 0; i < segs.length; i++) {
        const s = segs[i];
        const sHead = s[0];
        const sTail = s[s.length - 1];
        const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
        if (d(tail, sHead) < tol) {
          ring = ring.concat(s.slice(1));
        } else if (d(tail, sTail) < tol) {
          ring = ring.concat(s.slice(0, -1).reverse());
        } else if (d(head, sTail) < tol) {
          ring = s.slice(0, -1).concat(ring);
        } else if (d(head, sHead) < tol) {
          ring = s.slice(1).reverse().concat(ring);
        } else {
          continue;
        }
        segs.splice(i, 1);
        extended = true;
        break;
      }
    }
    if (ring.length >= 4) rings.push(ring);
  }
  return rings;
}

// ---------------------------------------------------------------------------
// 1. West Lake shoreline (OSM relation 2308774)
// ---------------------------------------------------------------------------
function buildShoreline() {
  const raw = readJson("xihu_2308774.json");
  if (!raw) {
    console.warn("  ! xihu_2308774.json missing — shoreline skipped");
    return null;
  }
  const rel = raw.elements.find((e) => e.type === "relation");
  if (!rel) return null;

  const outerSegs = [];
  const innerSegs = [];
  for (const m of rel.members) {
    if (!m.geometry || m.geometry.length < 2) continue;
    const seg = m.geometry.map((g) => toLocal(g.lat, g.lon));
    (m.role === "inner" ? innerSegs : outerSegs).push(seg);
  }

  /**
   * Tolerance for Douglas-Peucker, in metres.
   *
   * WAS 4 m (outer) / 3 m (island). That is far too coarse for a 1:1 metre scene:
   * it discarded 76.6% of the surveyed vertices (2,812 -> 659 on the main ring),
   * flattened every bay narrower than ~8 m, and left segments up to 295 m long.
   * Those straight spans are exactly what reads as "sawtooth / hard corners /
   * unnaturally straight shoreline" on screen.
   *
   * NOW 0.6 m / 0.4 m. OSM shoreline vertices are typically 5-20 m apart, so this
   * only removes sub-decimetre digitising noise and keeps the surveyed shape.
   * The vertex count rises (~2,800 on the main ring), which is cheap: the water surface
   * is triangulated from this polygon (about 1.1k triangles), not sampled onto a grid.
   *
   * Small rings (islands) are handled separately below: for a 50 m islet a 0.4 m
   * tolerance still has proportionally little effect, and they are few points anyway.
   */
  const OUTER_TOL = 0.6;
  const INNER_TOL = 0.4;

  /** Rings shorter than this perimeter are kept verbatim (islands lose shape fast). */
  const SMALL_RING_PERIMETER = 1200;

  /**
   * Islands get a much higher verbatim threshold than 1200 m.
   *
   * Measured on the current data: three island rings exceed 1200 m perimeter (2511 m,
   * 1301 m and 1227 m) and were therefore simplified, which is why the largest island
   * dropped from the surveyor's 138 vertices to 114 — a 17% loss of shape detail on the
   * ring that most needs it (小瀛洲).
   *
   * Islands are 33 rings totalling ~1.1k vertices, so keeping ALL of them verbatim costs
   * a rounding error in the mesh while preserving exactly the shape OSM recorded. There
   * is no reason to simplify something this small.
   */
  const ISLAND_VERBATIM_PERIMETER = 4000;

  const process = (segs, tol, verbatimBelow) =>
    stitchRings(segs)
      .map((r) => {
        // Small rings: keep every surveyed vertex. A 12-point islet simplified at
        // 3 m previously ended up with a 515 m longest segment — its shape was gone.
        const perimeter = ringPerimeter(r);
        if (perimeter < verbatimBelow) return r;
        const s = simplify(r, tol);
        return s.length >= 4 ? s : r;
      })
      .map((r) => (signedArea(r) < 0 ? r.slice().reverse() : r))
      .sort((a, b) => Math.abs(signedArea(b)) - Math.abs(signedArea(a)));

  const outer = process(outerSegs, OUTER_TOL, SMALL_RING_PERIMETER);
  const inner = process(innerSegs, INNER_TOL, ISLAND_VERBATIM_PERIMETER);

  return {
    outer,
    holes: inner,
    stats: {
      outerRings: outer.length,
      outerPoints: outer.reduce((a, r) => a + r.length, 0),
      innerRings: inner.length,
      innerPoints: inner.reduce((a, r) => a + r.length, 0),
    },
  };
}

// ---------------------------------------------------------------------------
// 2. Causeways and bridges
// ---------------------------------------------------------------------------
const CAUSEWAY_GROUPS = {
  苏堤: "sudi",
  白堤: "baidi",
  孤山路: "gushanRoad",
  断桥: "duanqiao",
  锦带桥: "jindaiqiao",
  西泠桥: "xilingqiao",
  跨虹桥: "kuahongqiao",
  压堤桥: "yadiqiao",
  望山桥: "wangshanqiao",
  锁澜桥: "suolanqiao",
  映波桥: "yingboqiao",
  断桥荷塘: "duanqiaoPond",
};

function buildLinearFeatures() {
  const raw = readJson("causeways.json");
  if (!raw) return {};
  const out = {};
  for (const el of raw.elements) {
    if (el.type !== "way" || !el.geometry || el.geometry.length < 2) continue;
    const name = el.tags?.name;
    const key = CAUSEWAY_GROUPS[name];
    if (!key) continue;
    const seg = el.geometry.map((g) => toLocal(g.lat, g.lon));
    (out[key] ||= []).push(seg);
  }
  return out;
}

// ---------------------------------------------------------------------------
// 3. Leifeng Pagoda real footprint (OSM way 229726934)
// ---------------------------------------------------------------------------
function buildLeifengFootprint() {
  const raw = readJson("causeways.json");
  if (!raw) return null;
  const el = raw.elements.find((e) => e.type === "way" && e.id === 229726934);
  if (!el?.geometry) return null;
  const ring = el.geometry.map((g) => toLocal(g.lat, g.lon));
  return ring;
}

// ---------------------------------------------------------------------------
// 4. Xiaoyingzhou (Three Pools Mirroring the Moon) island
// ---------------------------------------------------------------------------
function buildXiaoyingzhou() {
  const raw = readJson("xiaoyingzhou.json");
  if (!raw) return null;
  const rel = raw.elements.find((e) => e.type === "relation");
  if (!rel) return null;
  const segs = [];
  for (const m of rel.members || []) {
    if (!m.geometry || m.geometry.length < 2) continue;
    segs.push(m.geometry.map((g) => toLocal(g.lat, g.lon)));
  }
  const rings = stitchRings(segs).map((r) => {
    const s = simplify(r, 3);
    return (s.length >= 4 ? s : r).map((p) => p);
  });
  if (!rings.length) return null;
  const sorted = rings
    .filter((r) => r.length >= 4)
    .map((r) => (signedArea(r) < 0 ? r.slice().reverse() : r))
    .sort((a, b) => Math.abs(signedArea(b)) - Math.abs(signedArea(a)));
  return sorted.length ? sorted : null;
}

// ---------------------------------------------------------------------------
// 5. Landmark anchors — real OSM node/way coordinates
// ---------------------------------------------------------------------------
function buildLandmarks() {
  const raw = readJson("landmarks.json");
  if (!raw) return {};
  const byName = new Map();
  for (const el of raw.elements) {
    const name = el.tags?.name;
    if (!name) continue;
    const lat = el.lat ?? el.center?.lat;
    const lon = el.lon ?? el.center?.lon;
    if (lat == null || lon == null) continue;
    // Prefer nodes (surveyed point positions) over ways/relations.
    const rank = el.type === "node" ? 0 : el.type === "way" ? 1 : 2;
    const prev = byName.get(name);
    if (!prev || rank < prev.rank) byName.set(name, { rank, lat, lon, id: el.id, type: el.type });
  }
  const out = {};
  for (const [name, v] of byName) {
    out[name] = { lat: v.lat, lon: v.lon, osm: `${v.type}/${v.id}` };
  }
  return out;
}

// ---------------------------------------------------------------------------
// Emit TypeScript module
// ---------------------------------------------------------------------------
function fmtRing(ring, indent = "    ") {
  const pts = ring.map(([x, z]) => `[${x.toFixed(2)},${z.toFixed(2)}]`).join(",");
  return `${indent}[${pts}]`;
}

function emit(shore, linear, leifeng, xiaoyingzhou, landmarks) {
  // ASCII-only header: keeps the generated file encoding-agnostic.
  const L = [];
  L.push("/* eslint-disable */");
  L.push("// AUTO-GENERATED by tools/build-geodata.mjs -- DO NOT EDIT BY HAND.");
  L.push("// Run `npm run geo:build` to regenerate.");
  L.push("//");
  L.push("// Geometry source: OpenStreetMap contributors (ODbL 1.0), via Overpass API.");
  L.push("//   * West Lake shoreline : OSM relation 2308774 (natural=water, water=lake)");
  L.push("//   * Causeways / bridges : OSM ways (Sudi, Baidi, Gushan Rd, Duanqiao, ...)");
  L.push("//   * Leifeng Pagoda      : OSM way 229726934 (building footprint)");
  L.push("//   * Xiaoyingzhou island : OSM relation 5740510");
  L.push("// See docs/GEODATA.md for full provenance, licence and coordinate maths.");
  L.push("");
  L.push("export interface GeodataOrigin { lat: number; lon: number }");
  L.push("");
  L.push("/** WGS84 anchor mapped to local scene origin (0,0). */");
  L.push(`export const GEO_ORIGIN: GeodataOrigin = { lat: ${ORIGIN.lat}, lon: ${ORIGIN.lon} };`);
  L.push("");
  L.push("/** Metres per degree of latitude at the scene origin. */");
  L.push(`export const M_PER_DEG_LAT = ${M_PER_DEG_LAT};`);
  L.push("");
  L.push("/** Metres per degree of longitude at the scene origin. */");
  L.push(`export const M_PER_DEG_LON = ${M_PER_DEG_LON_AT(ORIGIN.lat).toFixed(3)};`);
  L.push("");
  L.push("/** A ring of [x, z] local-metre pairs (x = east, z = south). */");
  L.push("export type Ring = [number, number][];");
  L.push("");

  // shoreline
  L.push("/** West Lake water polygon. `outer[0]` is the main lakeshore. */");
  L.push("export const LAKE_SHORELINE: { outer: Ring[]; holes: Ring[] } = {");
  L.push("  outer: [");
  for (const r of shore.outer) L.push(fmtRing(r), ",");
  L.push("  ],");
  L.push("  holes: [");
  for (const r of shore.holes) L.push(fmtRing(r), ",");
  L.push("  ],");
  L.push("};");
  L.push("");

  // linear features
  L.push("/** Causeway and bridge centrelines, keyed by feature. Each entry is a list of polylines. */");
  L.push("export const LINEAR_FEATURES: Record<string, Ring[]> = {");
  for (const [k, segs] of Object.entries(linear)) {
    L.push(`  ${JSON.stringify(k)}: [`);
    for (const s of segs) L.push(fmtRing(s, "    "), ",");
    L.push("  ],");
  }
  L.push("};");
  L.push("");

  if (leifeng && leifeng.length >= 3) {
    L.push("/** Real OSM building footprint of Leifeng Pagoda (way 229726934), local metres. */");
    L.push("export const LEIFENG_FOOTPRINT: Ring = ");
    L.push(fmtRing(leifeng, "  ") + ";");
    L.push("");
  } else {
    L.push("/** Real OSM building footprint of Leifeng Pagoda (unavailable). */");
    L.push("export const LEIFENG_FOOTPRINT: Ring | null = null;");
    L.push("");
  }

  if (xiaoyingzhou?.length) {
    L.push("/** Xiaoyingzhou (三潭印月) island rings, local metres. First ring is the island outline. */");
    L.push("export const XIAOYINGZHOU_RINGS: Ring[] = [");
    for (const r of xiaoyingzhou) L.push(fmtRing(r), ",");
    L.push("];");
  } else {
    L.push("/** Xiaoyingzhou island rings (unavailable — scene falls back to a parametric island). */");
    L.push("export const XIAOYINGZHOU_RINGS: Ring[] = [];");
  }
  L.push("");

  L.push("/** Real OSM anchor coordinates for scenic features, in WGS84 degrees. */");
  L.push("export const OSM_ANCHORS: Record<string, { lat: number; lon: number; osm: string }> = {");
  for (const [name, v] of Object.entries(landmarks)) {
    L.push(
      `  ${JSON.stringify(name)}: { lat: ${v.lat.toFixed(7)}, lon: ${v.lon.toFixed(7)}, osm: ${JSON.stringify(v.osm)} },`
    );
  }
  L.push("};");
  L.push("");

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, L.join("\n"), "utf8");
  return { shore, linear, leifeng, xiaoyingzhou, landmarks };
}

// ---------------------------------------------------------------------------
const shore = buildShoreline();
if (!shore) {
  console.error("FATAL: shoreline data unavailable. Run the Overpass fetch first.");
  process.exit(1);
}
const linear = buildLinearFeatures();
const leifeng = buildLeifengFootprint();
const xiaoyingzhou = buildXiaoyingzhou();
const landmarks = buildLandmarks();

emit(shore, linear, leifeng, xiaoyingzhou, landmarks);

console.log("geodata built ->", path.relative(ROOT, OUT));
console.log("  shoreline  :", JSON.stringify(shore.stats));
console.log("  causeways  :", Object.keys(linear).join(", "));
console.log("  leifeng ft :", leifeng ? `${leifeng.length} pts` : "none");
console.log("  xiaoyingzhou:", xiaoyingzhou ? `${xiaoyingzhou.length} rings` : "none");
console.log("  landmarks  :", Object.keys(landmarks).length);
