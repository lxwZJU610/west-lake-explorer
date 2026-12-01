/**
 * stage1-acceptance-data.mjs
 * ---------------------------------------------------------------------------
 * Dumps the reference geometry used by the stage-one acceptance material:
 *
 *   - the OSM lake shoreline (outer ring + island holes),
 *   - the chained causeway centrelines and their bridge spans,
 *   - the OSM landmark anchors,
 *   - the orthographic map extent that the acceptance screenshots are taken at.
 *
 * Output: artifacts/stage1-acceptance/reference-geometry.json
 *
 * The geometry is read from the same generated data the scene renders from, so
 * the overlay drawn over a screenshot and the rendered world come from one
 * source. Everything is local scene metres.
 *
 * Run:  node tools/stage1-acceptance-data.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { ROOT, loadGeneratedModule } from "./lib/load-geodata.mjs";

const OUT = path.join(ROOT, "artifacts/stage1-acceptance");
fs.mkdirSync(OUT, { recursive: true });

const geo = await loadGeneratedModule("src/data/geodata.generated.ts", [
  "LAKE_SHORELINE",
  "LINEAR_FEATURES",
  "LEIFENG_FOOTPRINT",
  "OSM_ANCHORS",
  "GEO_ORIGIN",
]);
const { CAUSEWAYS } = await loadGeneratedModule("src/data/causeways.generated.ts", ["CAUSEWAYS"]);

const { LAKE_SHORELINE, LEIFENG_FOOTPRINT, OSM_ANCHORS, GEO_ORIGIN } = geo;

// ---------------------------------------------------------------------------
// Map extent
// ---------------------------------------------------------------------------
// Fit the whole lake basin (shoreline + islands) into a square, with a margin,
// and make the pixel grid a whole number of metres per pixel so the Python
// compositor can resample the OSM raster with an exact affine transform.
const allRings = [...LAKE_SHORELINE.outer, ...LAKE_SHORELINE.holes];
let minX = Infinity;
let maxX = -Infinity;
let minZ = Infinity;
let maxZ = -Infinity;
for (const ring of allRings) {
  for (const [x, z] of ring) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
}

const centreX = (minX + maxX) / 2;
const centreZ = (minZ + maxZ) / 2;
const halfExtent = Math.max(maxX - minX, maxZ - minZ) / 2;
// Round up to a 100 m boundary plus 6% breathing room, so the full shoreline is
// visible with a margin and the numbers stay readable.
const halfSize = Math.ceil((halfExtent * 1.06) / 100) * 100;

// Square render at 1600 x 1600 device pixels => exactly 2 px per 1/2 metre.
const pixels = 1600;
const metresPerPixel = (halfSize * 2) / pixels;

// ---------------------------------------------------------------------------
// Landmark anchors (WGS84 -> local, same formula as src/core/geo.ts)
// ---------------------------------------------------------------------------
const anchorToLocal = (name) => {
  const a = OSM_ANCHORS[name];
  if (!a) return null;
  return {
    name,
    x: (a.lon - GEO_ORIGIN.lon) * 96246.285,
    z: -(a.lat - GEO_ORIGIN.lat) * 111132.92,
    osm: a.osm,
  };
};
const anchors = Object.keys(OSM_ANCHORS).map(anchorToLocal).filter(Boolean);

// ---------------------------------------------------------------------------
// Causeway bridge spans (a cross bar at the midpoint of each closed gap)
// ---------------------------------------------------------------------------
function polylineLength(pts) {
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return total;
}
function pointAtFraction(pts, fraction) {
  const total = polylineLength(pts);
  let want = fraction * total;
  for (let i = 1; i < pts.length; i++) {
    const seg = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    if (want <= seg || i === pts.length - 1) {
      const t = seg === 0 ? 0 : want / seg;
      return [
        pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t,
        pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t,
      ];
    }
    want -= seg;
  }
  return pts[pts.length - 1];
}
function bridgeSpans(line) {
  // Each closed gap is one segment of the merged centreline whose length equals
  // the gap; its midpoint is the bridge centre.
  const pts = line.centreline.map((p) => [p.x, p.z]);
  const total = polylineLength(pts);
  const open = line.gaps.map((gap) => gap).filter((g) => g > 1);
  const spans = [];
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const seg = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    const idx = open.findIndex((g) => Math.abs(g - seg) < 0.15);
    if (idx >= 0) {
      open.splice(idx, 1);
      const [x, z] = pointAtFraction(pts, (acc + seg / 2) / total);
      spans.push({ x, z, span: seg });
    }
    acc += seg;
  }
  return spans;
}

const causeways = {};
for (const [key, line] of Object.entries(CAUSEWAYS)) {
  const pts = line.centreline.map((p) => [p.x, p.z]);
  causeways[key] = {
    length: line.length,
    midpoint: [line.midpoint.x, line.midpoint.z],
    start: [line.start.x, line.start.z],
    end: [line.end.x, line.end.z],
    centreline: pts,
    bridges: bridgeSpans(line),
  };
}

const payload = {
  generatedBy: "tools/stage1-acceptance-data.mjs",
  projection: {
    note: "local ENU metres: +x east, +z south, y up, 1 unit = 1 m; origin lat 30.246 lon 120.1384",
    origin: GEO_ORIGIN,
    metresPerDegreeLat: 111132.92,
    metresPerDegreeLon: 96246.285,
  },
  mapExtent: {
    centreX,
    centreZ,
    halfSize,
    pixels,
    metresPerPixel,
    coverage: { minX, maxX, minZ, maxZ },
  },
  shoreline: {
    outer: LAKE_SHORELINE.outer,
    holes: LAKE_SHORELINE.holes,
  },
  leifengFootprint: LEIFENG_FOOTPRINT,
  anchors,
  causeways,
};

const file = path.join(OUT, "reference-geometry.json");
fs.writeFileSync(file, JSON.stringify(payload), "utf8");

console.log(`[stage1] lake bbox  x [${minX.toFixed(0)}, ${maxX.toFixed(0)}]  z [${minZ.toFixed(0)}, ${maxZ.toFixed(0)}]`);
console.log(
  `[stage1] map patch  ${(halfSize * 2).toFixed(0)} x ${(halfSize * 2).toFixed(0)} m centred on (${centreX.toFixed(
    0
  )}, ${centreZ.toFixed(0)}), ${pixels} px => ${metresPerPixel.toFixed(2)} m/px`
);
console.log(`[stage1] anchors ${anchors.length}, causeways ${Object.keys(causeways).length}`);
console.log(`[stage1] wrote ${path.relative(ROOT, file)}`);
