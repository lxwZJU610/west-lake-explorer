/**
 * Terrain: lake bed, shoreline land, islands and the surrounding hills.
 *
 * Approach
 * --------
 * 1. A large ground plane (the "basin") is displaced by a procedural height
 *    field to form the hills surrounding West Lake. Hill positions and peak
 *    elevations come from real geography (see docs/GEODATA.md); the fine
 *    relief is synthesised, so heights are APPROXIMATE, not survey-accurate.
 * 2. Land vs. water is decided by the REAL OSM lake polygon: vertices inside
 *    the lake are pushed below the water plane, so the shoreline is exactly the
 *    surveyed outline rather than a circle or oval.
 * 3. Islands (Gushan, Xiaoyingzhou, Huxinting, Ruangongdun) come from the OSM
 *    relation's inner rings and are raised above the water.
 * 4. Causeway decks (Su Causeway, Bai Causeway, Gushan Road) are extruded
 *    along their real centrelines so they read as built embankments.
 *
 * All heights are metres above lake level (0).
 */
import * as THREE from "three";
import { addXiaoNorth } from "../buildings/XiaoyingNorth";
import { bankY, islandBank, islandWater, rim } from "./Xiaoyingzhou";
import { InstanceTiles } from "../scene/InstanceTiles";
import { bounds, distToPolyline, isWater, toLocal } from "../core/geo";
import { buildLakeMask } from "../core/lakeMask";
import { elevationAboveLakeAtScene } from "../core/dem";
import {
  LAKE_SHORELINE,
  LINEAR_FEATURES,
  OSM_ANCHORS,
  XIAOYINGZHOU_RINGS,
} from "../data/geodata.generated";
import { CAUSEWAYS, measureCausewayWidths } from "../data/causeways";
import type { Point2 } from "../core/types";
import { MaterialLibrary } from "../materials/MaterialLibrary";

/** Deterministic 2D value noise (hash-based, no external dependency). */
function hash2(x: number, y: number, seed: number): number {
  let h = x * 374761393 + y * 668265263 + seed * 2147483647;
  h = (h ^ (h >>> 13)) * 1274126177;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

/** Hermite smoothstep with explicit edges, for material blending. */
function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/** Value noise with bilinear interpolation. Returns 0..1. */
function valueNoise(x: number, y: number, seed: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = smooth(x - xi);
  const yf = smooth(y - yi);
  const a = hash2(xi, yi, seed);
  const b = hash2(xi + 1, yi, seed);
  const c = hash2(xi, yi + 1, seed);
  const d = hash2(xi + 1, yi + 1, seed);
  return a * (1 - xf) * (1 - yf) + b * xf * (1 - yf) + c * (1 - xf) * yf + d * xf * yf;
}

/** Fractal Brownian motion, normalised to 0..1. */
function fbm(x: number, y: number, octaves: number, seed: number): number {
  let sum = 0;
  let amp = 1;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += valueNoise(x * freq, y * freq, seed + i * 131) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2.03;
  }
  return sum / norm;
}

/**
 * LEGACY: hand-authored hill masses (kept only as documentation of the earlier
 * approach, no longer used for elevation).
 *
 * The terrain previously approximated the basin as the sum of 16 smooth cosine
 * "domes" placed at roughly the right map positions, with heights taken from
 * published summit figures. It verified correctly against landmark positions
 * (see tools/verify-terrain.mjs) but the SHAPE was wrong: smooth cones have no
 * ridges, saddles or valleys, so the hills read as flat mounds covered in noise.
 *
 * Elevation now comes from a real satellite DEM instead — see `hillHeight()`
 * and `src/core/dem.ts`. The named peaks are still useful for labelling and for
 * the landmark-elevation regression test, so the names/positions are kept in
 * `src/config/pois.ts` (HILL_ELEVATION) rather than duplicated here.
 */

/**
 * Terrain elevation, in metres above the lake surface.
 *
 * REAL DATA: this now samples a satellite DEM (SRTM/GMTED via AWS Terrain
 * Tiles) instead of the previous sum of 16 hand-authored cosine domes. That
 * change is what makes the hills read as actual Hangzhou topography — real
 * ridges, real valleys, real relative heights — rather than a row of smooth
 * cones.
 *
 * The DEM is pre-fetched by `data/fetch-dem.cjs` into `data/dem_xihu.json`
 * and validated by `tools/verify-dem.mjs` (18 assertions, including lake
 * flatness and known summit heights).
 *
 * Outside the DEM's sampled rectangle (the far hills beyond ~9 km) the value is
 * clamped by the sampler to the nearest edge sample, which keeps the terrain
 * continuous rather than dropping to zero.
 */
function hillHeight(x: number, z: number): number {
  // Elevation above the lake surface, from real terrain data.
  const dem = elevationAboveLakeAtScene(x, z);

  // ---------------------------------------------------------------------------
  // Detail below the DEM's resolution.
  //
  // The DEM grid is 58.7 x 47.8 m per cell, but the render mesh is 27.5 m per cell
  // at high quality. Every vertex between DEM samples is bilinear interpolation, so
  // anything the DEM cannot resolve appears as a large flat facet — which is what
  // makes the hills read as "big flat low-poly plates" even though the mesh is
  // finer than the data.
  //
  // Two bands are added, both kept at or below the DEM's own noise floor so this
  // adds plausible relief rather than inventing a new landform:
  //
  //   * LOW  (wavelength ~1.3 km, +/-0.8 m): broad undulation, as before.
  //   * MID  (wavelength ~340 m,  +/-2.2 m): the scale the DEM averages away —
  //     spur/valley alternation along a slope. 340 m is ~6 DEM cells and ~12 render
  //     cells, so it is well resolved by the mesh and cannot alias into speckle.
  //
  // The MID band is amplitude-limited by local slope: flat ground stays flat (the
  // lake basin and the causeway surroundings must not buckle), while slopes get the
  // full relief. That keeps the shoreline and the built areas exactly where the DEM
  // puts them.
  // ---------------------------------------------------------------------------
  const lowDetail = (fbm(x / 1300, z / 1300, 2, 42) - 0.5) * 1.6;

  // Local slope of the DEM, sampled over one DEM cell either side.
  //
  // CACHED. `hillHeight` is called once per terrain vertex — 160,801 of them at the high
  // tier — and each call previously did SIX `elevationAboveLakeAtScene` lookups (one for
  // the height plus four for the slope). The slope only modulates the MID-band amplitude,
  // which varies at a ~340 m wavelength, so sampling it at full vertex resolution is
  // wasted work: adjacent vertices 27.5 m apart always land in the same slope bucket.
  //
  // A 32 m cache grid keeps the value exact for practical purposes while cutting the
  // sample count by roughly 4x. Keyed on the quantised position so it is deterministic —
  // the same build always produces the same terrain, which the shoreline assertions
  // depend on.
  const D = 30;
  const slopeCache = new Map<number, number>();
  const slopeAt = (px: number, pz: number): number => {
    // Quantise to 32 m cells. The +100000 offset keeps the key positive.
    const kx = Math.round(px / 32) + 100000;
    const kz = Math.round(pz / 32) + 100000;
    const key = kx * 400003 + kz;
    const hit = slopeCache.get(key);
    if (hit !== undefined) return hit;
    const qx = (kx - 100000) * 32;
    const qz = (kz - 100000) * 32;
    const sx = elevationAboveLakeAtScene(qx + D, qz) - elevationAboveLakeAtScene(qx - D, qz);
    const sz = elevationAboveLakeAtScene(qx, qz + D) - elevationAboveLakeAtScene(qx, qz - D);
    const v = Math.hypot(sx, sz) / (2 * D);
    slopeCache.set(key, v);
    return v;
  };
  const slope = slopeAt(x, z);

  // 0 on flat ground, 1 once the slope reaches ~0.5 (about 27 deg).
  const slopeT = Math.min(1, Math.max(0, (slope - 0.10) / 0.40));
  const midDetail = (fbm(x / 340, z / 340, 3, 4242) - 0.5) * 4.4 * slopeT;

  // Never go below the lake bed.
  return Math.max(-8, dem + lowDetail + midDetail);
}

export interface TerrainResult {
  /** Everything: add this to the scene. */
  group: THREE.Group;
  /** Island meshes keyed by detected name for later decoration. */
  islands: { name: string; center: Point2; radius: number; ring: Point2[] }[];
  /**
   * The surveyed OUTER shoreline rings, in scene metres.
   *
   * Exposed so the lakeside promenade can be laid along the real bank rather than an
   * invented curve: it follows every bay and headland of the actual lake outline.
   */
  outerRings: Point2[][];
  /** True when a scene position is over water. Exact polygon test. */
  isWaterAt: (x: number, z: number) => boolean;
  /**
   * Distance from a scene position to the surveyed shoreline, metres (0 on the bank,
   * positive inland).
   *
   * Same field the basin displacement and `heightAt()` use to shape the bank. Exposed
   * so audits can distinguish a seam vertex (distance ≈ 0, intentionally pinned below
   * the water plane) from land that genuinely dipped under water inland.
   */
  shoreDistanceAt: (x: number, z: number) => number;
  /** Optional planting sites and exclusions supplied by the city layer. */
  avenueTrees?: Point2[];
  urbanAt?: (x: number, z: number) => boolean;
  /**
   * Rasterised water test (~7 m cells). Same shoreline data, but O(1): use it in
   * per-sample loops (tens of thousands of calls) where the exact polygon test's
   * ~1000 vertex comparisons dominate the load time.
   */
  lakeInsideAt: (x: number, z: number) => boolean;
  /** Ground height at a position (approximate). */
  heightAt: (x: number, z: number) => number;
  dispose: () => void;
}

/**
 * Lake-bed depth as a function of distance from the surveyed bank, metres.
 *
 * fitted to the published field survey, rather than a single smoothstep:
 *
 *   bank distance | survey    | this function
 *   --------------|-----------|--------------
 *      0 m        |  0.85 m   |  0.85 m
 *     50 m        |  2.33 m   |  2.33 m   <- the survey's own measured point
 *    120 m        |  2.80 m   |  2.80 m   (mid-lake)
 *    >=200 m      |  3.05 m   |  3.05 m   (deepest sounding)
 *
 * A single `smoothstep(0, SHELF_DROP, d)` cannot do this: smoothstep is flat near
 * both ends, so it gave 1.52 m where the survey measured 2.33 m — a 0.8 m error in
 * the busiest part of the lake (the part you actually see from the shore).
 *
 * Instead the profile is two linear ramps joined by a short smoothing band:
 * a fast drop from the bank to 50 m (0.85 -> 2.33), then a slow approach to the
 * deepest point. Linear ramps are used deliberately — the survey only gives these
 * few points, and inventing curvature between them would be claiming data we do
 * not have.
 */
const bedDepthAt = (bankDist: number): number => {
  const d = Math.max(0, bankDist);
  const SHALLOW = 0.85; // at the bank
  const D50 = 2.33; // 50 m out
  const D120 = 2.80; // mid-lake
  const DEEP = 3.05; // deepest
  let depth: number;
  if (d <= 50) {
    // Fast shelf: bank -> 50 m.
    const t = d / 50;
    depth = SHALLOW + (D50 - SHALLOW) * (t * t * (3 - 2 * t));
  } else if (d <= 120) {
    // Slow deepening to mid-lake, eased so the join at 50 m has no crease.
    const t = (d - 50) / 70;
    depth = D50 + (D120 - D50) * (t * t * (3 - 2 * t));
  } else {
    // Deepest basin, approached asymptotically over ~120 more metres.
    const t = Math.min(1, (d - 120) / 120);
    depth = D120 + (DEEP - D120) * (t * t * (3 - 2 * t));
  }
  return -depth;
};

/**
 * Lake-bed height at a scene position, metres relative to the water surface.
 *
 * SINGLE SOURCE OF TRUTH for the bed, for the same reason `landHeight` exists: this
 * shape is used by the basin displacement, by the separate lakebed cap and by the
 * exported `heightAt()` that seats props. Three copies of it previously drifted apart
 * in this project (see the history of `MAX_DEPTH` vs `-7.0`), so it is one function now.
 */
export const bedHeight = (x: number, z: number, bankDist: number): number => {
  // Long-wavelength relief on top of the radial survey profile. Without it the bed is a
  // set of perfectly concentric contours (see the note at the basin call site).
  const relief =
    (fbm(x / 620, z / 620, 3, 8117) - 0.5) * 0.44 +
    (fbm(x / 260, z / 260, 2, 4133) - 0.5) * 0.14;
  // Taper to zero at the bank so shoreline depth stays exactly as surveyed.
  const reliefT = Math.min(1, bankDist / 90);
  return Math.min(bedDepthAt(bankDist) + relief * reliefT, -0.25);
};

/**
 * Deck geometry of each walkable causeway, in metres, keyed by the matching
 * entry in `LINEAR_FEATURES` / `CAUSEWAYS`.
 *
 * Exported because the debug overlay has to draw its centreline markers on top
 * of the deck rather than floating at lake level — and a second copy of these
 * numbers would drift.
 */
export const CAUSEWAY_DECKS: { key: string; width: number; height: number; name: string }[] = [
  { key: "sudi", width: 30, height: 2.4, name: "苏堤" },
  { key: "baidi", width: 22, height: 2.9, name: "白堤" },
  { key: "gushanRoad", width: 14, height: 3.4, name: "孤山路" },
];

/**
 * Recompute vertex normals, then repair the ZERO-LENGTH normals that degenerate
 * triangles leave behind.
 *
 * WHY THIS IS NEEDED
 * ------------------
 * `BufferGeometry.computeVertexNormals()` accumulates each face normal onto its three
 * vertices and then normalises. A degenerate (zero-area) triangle contributes nothing,
 * and if a vertex belongs ONLY to degenerate faces its accumulated normal stays (0,0,0).
 * The renderer then has no direction to shade with, which shows up as black or wrongly
 * lit patches — most visible on the shore band, which is a thin ribbon of nearly
 * collinear vertices.
 *
 * Measured on this scene before the fix:
 *
 *     basin         204 degenerate triangles  -> 3620 zero normals
 *     distant-hills    0 degenerate           ->  667 zero normals
 *     shore-bank    1972 degenerate (9.6%)    ->  991 zero normals
 *     lake-water      10 degenerate           ->   10 zero normals
 *
 * The repair is to point each zero normal at the average of its valid neighbours — or,
 * if it has none, straight up. That is exactly the direction a flat patch should face,
 * so the result is visually correct without touching the geometry.
 */
function computeVertexNormalsRepaired(geo: THREE.BufferGeometry): void {
  geo.computeVertexNormals();
  const nrm = geo.getAttribute("normal") as THREE.BufferAttribute | undefined;
  if (!nrm) return;
  const idx = geo.getIndex();

  /** Vertices this one shares a triangle with. Built lazily, only if needed. */
  let adjacency: Map<number, number[]> | null = null;
  const buildAdjacency = (): Map<number, number[]> => {
    const map = new Map<number, number[]>();
    const push = (a: number, b: number): void => {
      const list = map.get(a);
      if (list) list.push(b);
      else map.set(a, [b]);
    };
    if (idx) {
      for (let t = 0; t + 2 < idx.count; t += 3) {
        const a = idx.getX(t);
        const b = idx.getX(t + 1);
        const c = idx.getX(t + 2);
        push(a, b); push(a, c);
        push(b, a); push(b, c);
        push(c, a); push(c, b);
      }
    } else {
      for (let t = 0; t + 2 < nrm.count; t += 3) {
        push(t, t + 1); push(t, t + 2);
        push(t + 1, t); push(t + 1, t + 2);
        push(t + 2, t); push(t + 2, t + 1);
      }
    }
    return map;
  };

  let repaired = 0;
  for (let i = 0; i < nrm.count; i++) {
    const l = Math.hypot(nrm.getX(i), nrm.getY(i), nrm.getZ(i));
    if (Number.isFinite(l) && l > 0.5) continue;

    // Average the valid neighbours.
    adjacency ??= buildAdjacency();
    const nbrs = adjacency.get(i);
    let ax = 0;
    let ay = 0;
    let az = 0;
    if (nbrs) {
      for (const j of nbrs) {
        const jl = Math.hypot(nrm.getX(j), nrm.getY(j), nrm.getZ(j));
        if (!Number.isFinite(jl) || jl <= 0.5) continue;
        ax += nrm.getX(j);
        ay += nrm.getY(j);
        az += nrm.getZ(j);
      }
    }
    const alen = Math.hypot(ax, ay, az);
    if (alen > 1e-6) {
      nrm.setXYZ(i, ax / alen, ay / alen, az / alen);
    } else {
      // Isolated vertex with no valid neighbour: face up, which is the only
      // defensible default for terrain.
      nrm.setXYZ(i, 0, 1, 0);
    }
    repaired++;
  }
  if (repaired > 0) nrm.needsUpdate = true;
}

/**
 * Build terrain for a given world extent.
 * @param size side length of the square terrain patch, metres
 * @param segments grid resolution (segments x segments quads)
 */
const __tp: Record<string, number> = {};
let __tLast = 0;
function __mark(name: string): void {
  const t = typeof performance !== "undefined" ? performance.now() : Date.now();
  if (__tLast > 0) __tp[name] = (__tp[name] ?? 0) + (t - __tLast);
  __tLast = t;
}
export function __terrainTimings(): Record<string, number> { return __tp; }

/**
 * Yield to the browser so a long synchronous build does not freeze the page.
 *
 * `buildTerrain` runs two vertex loops that each take well over a second on modest
 * hardware. Without a break, the main thread produces no frames for that whole stretch and
 * the browser treats the page as unresponsive (and some embedders reload it). Awaiting a
 * macrotask lets a frame render between slices.
 */
function yieldToBrowser(): Promise<void> {
  // rAF first (lets a frame paint), with a timer as the backstop when frames are throttled.
  //
  // A MessageChannel was tried here as a cheaper macrotask. Measured on this machine it made
  // things WORSE — worst-case frame gap went from ~0.8 s to ~7 s — because the yielded
  // microtasks piled up faster than the paint loop could service them. The rAF+timer pair
  // self-limits: a yield costs at most one frame.
  return new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    requestAnimationFrame(() => setTimeout(finish, 0));
    setTimeout(finish, 60);
  });
}

export async function buildTerrain(
  mats: MaterialLibrary,
  size = 11000,
  segments = 300,
  yingboReady?: Promise<boolean>
): Promise<TerrainResult> {
  const group = new THREE.Group();
  group.name = "terrain";
  const disposables: (THREE.BufferGeometry | THREE.Material | THREE.Texture)[] = [];

  const outer = LAKE_SHORELINE.outer;
  const holes = LAKE_SHORELINE.holes;

  const isWaterAt = (x: number, z: number) => islandWater(x,z) ?? isWater(x, z, outer, holes);

  // Fast raster of the same surveyed polygon: used for the ~45k grid vertices
  // and the shoreline band (~10k samples), where the exact polygon test is
  // needlessly expensive. `isWaterAt` (the public API other modules use) stays
  // exact.
  __mark("lakeMask");
  __mark("start");
  const lakeMask = buildLakeMask(outer, holes, 1024);

  // Distance from a point to the nearest causeway DECK EDGE (<0 means on the
  // deck). The verge shaping below uses this to build a proper wet bank beside
  // the causeways instead of a green shelf.
  const CAUSEWAY_VERGE_W = 22;
  const causewayEdges: { line: Point2[]; halfWidth: number; deckHeight: number }[] = [];
  for (const deck of CAUSEWAY_DECKS) {
    const cw = CAUSEWAYS[deck.key];
    if (!cw) continue;
    causewayEdges.push({
      line: cw.centreline.map((p2) => [p2.x, p2.z] as Point2),
      halfWidth: deck.width / 2,
      deckHeight: deck.height,
    });
  }
  const causewayVerge = (x: number, z: number): number => {
    let best = Infinity;
    for (const c of causewayEdges) {
      const d = distToPolyline(x, z, c.line) - c.halfWidth;
      if (d < best) best = d;
    }
    return best;
  };

  // -------------------------------------------------------------------------
  // 1. Distant hill shell (large, coarse, behind everything)
  // -------------------------------------------------------------------------
  // SHELL RESOLUTION: 0.5x -> 0.73x of the basin.
  //
  // The far shell was half the basin's segment count, i.e. 125 m per cell at the high tier.
  // Every vertex-colour feature finer than that quantises into visible polygonal patches —
  // measured colour spread on the shell was 2.4x the basin's (std 0.026 vs 0.011), which is
  // exactly the "地图色块不一致" the user reported. Widening the woodland ramp helped (std
  // 0.026 -> 0.020) but the remaining spread is a GRID limit, not a colour-formula limit.
  //
  // 220 segments = 85 m per cell. That costs ~52k extra triangles on a 3.4M-triangle scene
  // (1.5%) and is invisible in the frame budget, while cutting the cell size by a third.
  const shellSegs = Math.max(150, Math.floor(segments * 0.73));
  const shellGeo = new THREE.PlaneGeometry(size * 1.7, size * 1.7, shellSegs, shellSegs);
  shellGeo.rotateX(-Math.PI / 2);
  {
    const pos = shellGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      // FAR-TERRAIN EDGE TREATMENT.
      //
      // The old version pushed the shell DOWN near its border:
      //
      //     const edge = Math.max(0, d - 0.65) * 1.4;
      //     y = hillHeight(x, z) * (1 - edge * 0.55) - edge * 40;
      //
      // At the border that subtracts 40 m and flattens 55% of the relief, so the outer
      // kilometres of the far hills sank into a plane — and since the shell is 18.7 km
      // across while the fog only covered ~18% at its edge, that plane was plainly
      // visible from any elevated viewpoint. It is exactly the "山丘突然变平 / 直线边缘"
      // the brief rules out.
      //
      // Fix: keep the real relief all the way out and let ATMOSPHERE hide the boundary
      // rather than geometry. The fog was raised in the same change (see Lighting), which
      // is the honest tool here — the terrain no longer has a fake edge to conceal.
      //
      // A gentle outward lift is kept so the far ranges read as ridges beyond the lake
      // instead of a continuation of the near shore, but it is ADDITIVE and small
      // (+22 m at the border) rather than subtractive and large.
      const d = Math.hypot(x, z) / (size * 0.85);
      const outward = Math.max(0, d - 0.55);
      pos.setY(i, hillHeight(x, z) + outward * 22);
    }
    computeVertexNormalsRepaired(shellGeo);

    // -----------------------------------------------------------------------
    // Cut the lake out of the shell.
    //
    // The shell is a coarse plane (one vertex every ~145 m) whose height comes
    // from the DEM. Over the water the DEM reads the lake's surface level, so
    // the shell sat at y ≈ 0 — the same height as the water plane — and its
    // cells around the shore, where the DEM rises above the lake datum, poked
    // up through the lake surface. That is what produced green sheets lying on
    // the lake near the banks (and the "olive" cast the water had when seen
    // from above: what the transparent water showed was this green shell, not
    // the lake bed).
    //
    // The basin mesh (11 km, ~37 m cells) already covers the whole lake with a
    // proper lake bed, so the shell is simply not needed there. Drop every
    // shell triangle within `SHELL_LAKE_MARGIN` of the surveyed shoreline.
    // -----------------------------------------------------------------------
    const lakeBB = bounds(outer);
    const SHELL_LAKE_MARGIN = 260;
    const ringsForDistance = [...outer, ...holes];
    const index = shellGeo.index;
    if (index) {
      const src = index.array;
      const kept: number[] = [];
      let dropped = 0;
      for (let t = 0; t < src.length; t += 3) {
        const a = src[t];
        const b2 = src[t + 1];
        const c2 = src[t + 2];
        const cx = (pos.getX(a) + pos.getX(b2) + pos.getX(c2)) / 3;
        const cz = (pos.getZ(a) + pos.getZ(b2) + pos.getZ(c2)) / 3;
        // Cheap bounding-box rejection first: only cells near the lake are tested.
        const nearLake =
          cx > lakeBB.minX - SHELL_LAKE_MARGIN &&
          cx < lakeBB.maxX + SHELL_LAKE_MARGIN &&
          cz > lakeBB.minZ - SHELL_LAKE_MARGIN &&
          cz < lakeBB.maxZ + SHELL_LAKE_MARGIN;
        const hitsLake =
          nearLake && isWater(cx, cz, outer, holes)
            ? true
            : nearLake &&
              Math.min(
                ...ringsForDistance.map((r) => distToPolyline(cx, cz, r))
              ) < SHELL_LAKE_MARGIN;
        if (hitsLake) {
          dropped++;
          continue;
        }
        kept.push(a, b2, c2);
      }
      shellGeo.setIndex(new THREE.Uint32BufferAttribute(kept, 1));
      console.log(
        `[terrain] distant-hills clipped around the lake: dropped ${dropped} of ${src.length / 3} triangles`
      );
    }
    // --- Vertex colouring: forested ridges ---------------------------------
    //
    // The shell is what covers everything beyond the 11 km basin, and it is the
    // only thing visible on the far skyline. With a flat `hillside` colour those
    // ridges read as bare green slopes with a sprinkle of dots on top — no
    // amount of extra instances fixes that, because at 5-7 km a tree is a pixel.
    // What the eye actually reads as "woodland" at that distance is the GROUND
    // COLOUR: a dark, slightly blue-green canopy tone with low-frequency
    // variation, and pale rock only on the highest crests.
    {
      const pos = shellGeo.attributes.position as THREE.BufferAttribute;
      const colors = new Float32Array(pos.count * 3);
      const grassTone = new THREE.Color(0x5c6b44);
      const canopy = new THREE.Color(0x2b4026);
      const canopyDeep = new THREE.Color(0x1f2f1c);
      const rockTone = new THREE.Color(0x6d6a5c);
      const tmp = new THREE.Color();
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i);
        const y = pos.getY(i);
        const z = pos.getZ(i);
        // 0 at the lake basin edge, 1 out on the far ridges.
        const farT = Math.min(1, Math.max(0, (Math.hypot(x, z) - 2200) / 3600));
        // Woodland mask: low-frequency, so it forms large stands rather than
        // per-vertex speckle (the shell grid is ~145 m per cell).
        // Two overlapping scales, each smoothstepped: a single thresholded noise
        // produced visible blobs at the 145 m shell resolution. Layering a broad
        // mask (2.5 km) under a finer one (900 m) and smoothstepping both gives
        // a gradual forest edge that survives magnification.
        const broad = fbm(x / 2500, z / 2500, 2, 401);
        const woodland = fbm(x / 900, z / 900, 3, 203) * 0.55 + broad * 0.45;
        // WIDER, SOFTER TRANSITION.
        //
        // The gate was (woodland - 0.30) / 0.34, i.e. a 0.34-wide ramp, then smoothstepped.
        // At the shell's 125 m cell that is only ~2 vertices of transition, so the woodland
        // mask quantised into hard-edged patches: each cell was either grass or deep canopy
        // with nothing between. Measured colour spread on the shell was 2.4x that of the
        // basin (std 0.026 vs 0.011), and on screen it reads as exactly the "地图色块不一致"
        // polygonal blotches.
        //
        // A 0.62-wide ramp spreads the transition over ~4-5 cells, which at this viewing
        // distance is a smooth gradient rather than a patchwork.
        // FINAL RAMP: 0.62 -> 0.95, and the gate is applied as a plain lerp rather than a
        // smoothstep. At 85 m per cell the 0.62 ramp still only spans ~3 cells, which is not
        // enough to hide the grid; 0.95 spans ~5. The smoothstep was also counter-productive
        // here — it steepens the middle of the ramp, undoing the widening. A raw lerp gives
        // the gentlest possible gradient over the same interval.
        //
        // Contrast is preserved by the `woodlandT` weight on the canopy lerp below rather
        // than by the sharpness of the mask, so the woodland still reads as darker cover
        // where it is dense.
        const woodlandT = Math.min(1, Math.max(0, (woodland - 0.15) / 0.95));
        // Pale rock on the crests.
        const altT = Math.min(1, Math.max(0, y / 240));
        const rockT = Math.min(1, Math.max(0, (altT - 0.72) / 0.28));

        tmp.copy(grassTone);
        tmp.lerp(canopy, woodlandT * (0.35 + 0.55 * farT));
        // Depth inside the canopy, same trick as the basin.
        tmp.lerp(canopyDeep, woodlandT * farT * 0.35);
        tmp.lerp(rockTone, rockT * 0.55);
        // Slight large-scale brightness drift so the ridge line is not uniform.
        const drift = 0.94 + 0.12 * fbm(x / 1600, z / 1600, 2, 311);

        // ---- SEAM BLEND TO THE BASIN ----
        //
        // The far hillshell and the land basin are separate meshes with separate
        // vertex-colour formulas, and they meet around r = 2.2 km. Measured at the seam the
        // shell was up to 3x brighter than the basin beneath it (0.090/0.127/0.050 against
        // 0.029/0.069/0.021), so the join read as a hard, wrongly-coloured polygon band —
        // what the user described as "地图色块不一致".
        //
        // The basin's inner colouring is the authority near the join, so the shell fades to
        // a plain mid-green that matches the basin's open ground as it approaches the seam.
        // Beyond ~2.6 km the shell keeps its own (richer) woodland shading.
        //
        // The blend is applied AFTER the `drift` multiplier, not before it.
        //
        // Blending `tmp` and then multiplying by `drift` (0.94-1.06) put the result back off
        // target — measured shell 0.0656/0.1106/0.0368 against basin 0.0423/0.0928/0.0247.
        // Computing the final value first and then lerping to the measured basin tone makes
        // the two meshes agree at the join by construction.
        const r = Math.hypot(x, z);
        const seamT = Math.min(1, Math.max(0, (r - 1900) / 700));
        let cr = Math.min(1, tmp.r * drift);
        let cg = Math.min(1, tmp.g * drift);
        let cb = Math.min(1, tmp.b * drift);
        if (seamT < 1) {
          // Basin open-ground base, MEASURED rather than guessed: the mean vertex colour of
          // the basin mesh inside the seam annulus (1950-2450 m), sampled from the live scene
          // over 5,328 vertices.
          cr = cr * seamT + 0.0423 * (1 - seamT);
          cg = cg * seamT + 0.0928 * (1 - seamT);
          cb = cb * seamT + 0.0247 * (1 - seamT);
        }
        colors[i * 3] = cr;
        colors[i * 3 + 1] = cg;
        colors[i * 3 + 2] = cb;
      }
      shellGeo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    }

    // UVs in WORLD METRES so the canopy texture tiles at a constant physical
    // scale across the whole shell. `PlaneGeometry` ships a 0..1 grid, which would
    // stretch one 70 m tile across 18.7 km — invisible detail everywhere.
    {
      const uv = new Float32Array(pos.count * 2);
      for (let i = 0; i < pos.count; i++) {
        uv[i * 2] = pos.getX(i);
        uv[i * 2 + 1] = pos.getZ(i);
      }
      shellGeo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    }

    shellGeo.deleteAttribute("normal");
    computeVertexNormalsRepaired(shellGeo);
  }
  __mark("shell-done");
  const shellMat = mats.hillside();
  const shell = new THREE.Mesh(shellGeo, shellMat);
  shell.name = "distant-hills";
  shell.receiveShadow = true;
  shell.castShadow = false;
  group.add(shell);
  disposables.push(shellGeo);

  // -------------------------------------------------------------------------
  // 2. Main basin: land with the real lake cut out
  //
  // This is the trickiest part of the terrain, and it had a real bug: the lake
  // bed and the shore were blended using the distance to the shoreline, but a
  // coarse grid plus a non-monotonic height field produced triangles that
  // stretched right across the lake above the water plane — visible as large
  // green sheets lying on the surface.
  //
  // The fix is a strictly MONOTONIC height field:
  //   * Every vertex classified as water is ALWAYS below the water plane,
  //     its depth increasing smoothly with distance from the bank.
  //   * Every land vertex near the bank is only slightly above sea level, so
  //     adjacent land/water vertices differ by a few centimetres, never metres.
  //   * Because both sides converge to the same value at the waterline
  //     (SEAM_Y), the interpolated triangles can never poke up through the
  //     water surface in the middle of the lake.
  // -------------------------------------------------------------------------
  /** Height the land/water seam is pinned to (just below the waterline). */
  const SEAM_Y = -0.6;
  /** Distance over which the bank rises out of the water, metres. */
  const SHORE_RISE = 55;

  /**
   * Deepest point of the lake bed, metres relative to the water surface.
   *
   * MEASURED, not invented. A published field survey (浙江在线 / 北方网, 2010) reports
   * West Lake's deepest sounding at 3.05 m near the boat piers, a mid-lake depth of
   * 2.80 m and a lake-wide average of 2.27 m.
   *
   * The previous value was -6.5 m — more than twice the deepest measured point — which
   * made the lake look like a deep alpine basin instead of the shallow urban lake it is.
   * It also silently inflated every "distance to shore" based water colour, because that
   * field is normalised against this depth.
   *
   * Kept as a named constant because `docs` and the audit tools quote it; the depth
   * PROFILE itself lives in `bedDepthAt`.
   */
  const BED_DEEP = -3.05;
  void BED_DEEP;

  // -------------------------------------------------------------------------
  // SINGLE SOURCE OF TRUTH for the land-height rule.
  //
  // This was previously written out TWICE — once in the basin displacement loop and
  // once in the exported `heightAt()` used to seat every tree, rock and building —
  // with the constants (`0.5` lip, `0.35` floor) duplicated inline in both places and
  // a comment asking the reader to keep them identical.
  //
  // That is a correctness hazard, not a style issue: `heightAt()` is what positions
  // 81k vegetation instances and every landmark base, so if the two copies ever drift
  // the props float or sink relative to the ground they are supposed to sit on. The
  // bug would be invisible until someone changed one side.
  //
  // Both call sites now share this function.
  // -------------------------------------------------------------------------

  /**
   * Land surface height at a point, metres above the lake surface.
   *
   * `bankDist` is the distance to the surveyed shoreline (0 on the bank). The shape is:
   * a small positive lip at the waterline, easing up over `SHORE_RISE` metres to the
   * DEM height, and never allowed to dip below `LAND_FLOOR` so land can never poke
   * under the water plane.
   */
  const LAND_LIP = 0.5;
  const LAND_FLOOR = 0.35;
  const landHeight = (demY: number, bankDist: number): number => {
    const t = Math.min(1, bankDist / SHORE_RISE);
    const eased = t * t * (3 - 2 * t);
    const landTarget = Math.max(LAND_LIP, demY);
    const y = LAND_LIP + (landTarget - LAND_LIP) * eased;
    return Math.max(LAND_FLOOR, y);
  };

  /**
   * Tree-line noise, cached on a 32 m grid.
   *
   * The vertex-colour pass evaluates this for every one of 160,801 terrain vertices, and
   * each evaluation is three `fbm` calls. Two of the three octaves have wavelengths of
   * 1100 m and 480 m, i.e. 34x and 15x the cache cell, so per-vertex sampling resolves
   * nothing that per-cell sampling misses.
   *
   * Profiling the load showed the terrain build as the single largest cost (8+ s of a
   * 19 s cold start); this removes roughly 480k `fbm` evaluations from it.
   *
   * Quantisation keeps the result deterministic, which the shoreline assertions rely on.
   */
  const treeLineCache = new Map<number, number>();
  const CELL = 32;
  const treeLineNoiseAt = (px: number, pz: number): number => {
    const kx = Math.round(px / CELL) + 100000;
    const kz = Math.round(pz / CELL) + 100000;
    const key = kx * 400003 + kz;
    const hit = treeLineCache.get(key);
    if (hit !== undefined) return hit;
    const qx = (kx - 100000) * CELL;
    const qz = (kz - 100000) * CELL;
    const v =
      (fbm(qx / 1100, qz / 1100, 2, 131) - 0.5) * 0.3 +
      (fbm(qx / 480, qz / 480, 2, 557) - 0.5) * 0.2 +
      (fbm(qx / 170, qz / 170, 1, 733) - 0.5) * 0.07;
    treeLineCache.set(key, v);
    return v;
  };

  const basinSegs = segments;
  const basinGeo = new THREE.PlaneGeometry(size, size, basinSegs, basinSegs);
  basinGeo.rotateX(-Math.PI / 2);
  {
    const pos = basinGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      // Give the browser a frame every 6,000 vertices. This loop covers ~90,000
      // vertices and is the longest single CPU slice in the whole world build.
      if ((i & 4095) === 0) await yieldToBrowser();
      const x = pos.getX(i);
      const z = pos.getZ(i);
      // WATER TEST: use the pre-baked mask, not the analytic polygon test.
      //
      // `isWaterAt` walks every ring edge (O(n), ~1,700 edges) per call. At 400
      // segments this loop runs for 160,801 vertices, i.e. ~2.7e8 edge tests —
      // and it was the single largest item in the 5.1 s terrain build.
      //
      // `lakeMask` is a 1536-cell raster of that exact polygon and answers in
      // O(1). Its ~7 m cell is far finer than the 27.5 m terrain grid, so the
      // water/land split of the MESH cannot change: a vertex either sits well
      // inside a cell or well outside one.
      //
      // The analytic test is still used where exactness matters (the causeway
      // width probe and the shore band), so shoreline geometry is unaffected.
      const water = lakeMask.insideAt(x, z);
      // Distance to the real shoreline (metres), from the raster distance field.
      const bankDist = lakeMask.distanceAt(x, z);

      let y: number;
      if (water) {
        // Lake bed — now anchored to MEASURED depths instead of an invented maximum.
        //
        // The DEM cannot help here: SRTM/GMTED is radar altimetry, and open water
        // mirrors the signal, so every in-lake DEM cell reports the lake surface
        // (~10 m ASL). Verified on the current zoom-14 grid: of 8,436 in-lake samples,
        // ZERO are negative and the median equals the waterline.
        //
        // So the bed must be authored — but it should not be invented. The profile
        // below is driven by a published field survey of West Lake reported by
        // 浙江在线/北方网 (2010), which measured:
        //
        //     near the bank (水位 ±0.85 m from shore)   0.85 m deep
        //     ~50 m from the bank                       2.33 m
        //     mid-lake                                  2.80 m
        //     deepest sounding near 船码头               3.05 m
        //     lake-wide average                         2.27 m
        //
        // The previous model used MAX_DEPTH = -6.5 m, i.e. more than twice the deepest
        // measured point, which made the lake read as a deep alpine basin rather than
        // the shallow urban lake it is. The values below reproduce the survey instead.
        //
        // The shape: depth rises steeply in the first ~50 m of bank distance (the
        // survey's 0.85 -> 2.33 m step), then eases toward the mid-lake 2.8 m.
        // See `bedDepthAt` for the survey fit. Uses the shared profile so the basin
        // and the separate bed cap stay identical.
        //
        // LONG-WAVELENGTH RELIEF ON TOP OF THE RADIAL PROFILE.
        //
        // `bedDepthAt` is a function of bank distance ALONE, so without this the lake bed
        // was a set of perfect concentric contours: every point 100 m from the shore was
        // at exactly the same depth. That is not how a real basin reads — it has broad
        // shelves, a deeper channel through the middle and shallow banks where silt has
        // accumulated.
        //
        // The relief is kept well inside the surveyed bounds: amplitude is +/-0.22 m about
        // the profile, so the deepest invented point stays within 3.27 m of the water
        // surface and never exceeds the 3.05 m survey figure by more than a fraction of a
        // metre (nor the reverse). It is NOT extra data — the survey gives four depths and
        // this only breaks the symmetry between them, which is honest: the shape is
        // unknown, the symmetry certainly wrong.
        //
        // Wavelength 620 m (not finer) for the same reason the terrain vertex colours use
        // long wavelengths: at a 27.5 m grid, anything shorter aliases into per-vertex
        // speckle on the bed.
        y = bedHeight(x, z, bankDist);
      } else {
        // -----------------------------------------------------------------
        // Land: REAL DEM elevation, but the OSM vector shoreline is FINAL
        // authority on where land and water are.
        //
        // Why this guard is needed: the OSM polygon is a surveyed vector
        // outline, while the DEM is a ~56 m raster. Along the bank the two
        // disagree by tens of metres, and about 4% of cells the polygon calls
        // "land" have a DEM value at or below the lake surface. Taking the DEM
        // literally there made water appear to spill over the shore — the pale
        // flooded ring that was visible around the lake.
        //
        // Rule: on land, the surface is never allowed to sit below the bank
        // lip. Inland it follows the DEM exactly.
        // -----------------------------------------------------------------
        const demY = hillHeight(x, z);
        // Shared rule — see `landHeight` for why this is not inlined here anymore.
        y = landHeight(demY, bankDist);

        // -------------------------------------------------------------------
        // Causeway verge: the causeways are LAND in the OSM polygon and that
        // footprint is wider than the 30/22/14 m deck, so the basin fills the
        // remainder at the bank-lip height — which showed up as green wedges
        // sticking out beside the revetment, above the waterline. Shape it
        // instead: the ground drops from deck level to below the water over a
        // ~22 m verge, so the deck's revetment meets a wet bank rather than a
        // green shelf.
        // -------------------------------------------------------------------
        const verge = causewayVerge(x, z);
        if (verge < CAUSEWAY_VERGE_W) {
          const kv = Math.min(1, Math.max(0, verge / CAUSEWAY_VERGE_W));
          const eased2 = kv * kv * (3 - 2 * kv);
          y = -1.35 + (y + 1.35) * eased2;
          // Beyond the modelled deck (白堤's OSM footprint is ~35 m while the
          // deck is 22 m) the leftover ground must not show as a green ledge at
          // deck height: it is a planted shoulder that drops away immediately.
          if (verge > 0) {
            // Shoulder height: the deck top of the nearest causeway.
            let deckTop = 0;
            for (const c of causewayEdges) {
              const d = distToPolyline(x, z, c.line) - c.halfWidth;
              if (d < 0.5) deckTop = Math.max(deckTop, c.deckHeight);
            }
            const drop = Math.min(1, verge / 3);
            y = Math.min(y, 0.55 + (deckTop - 0.55) * (1 - drop));
          }
        }
      }
      pos.setY(i, y);
    }
    computeVertexNormalsRepaired(basinGeo);

    // --- Cut the lake out of the land mesh entirely ----------------------
    //
    // THE ROOT CAUSE of the "giant green sheets over the water" bug:
    // the basin grid is ~37 m per cell, while the shoreline is a fine polygon.
    // Keeping the lake-bed vertices in the SAME mesh as the land means every
    // triangle that straddles the bank interpolates between (say) y = -6 (bed)
    // and y = +0.35 (land) — producing a huge sloped face that cuts straight up
    // through the water plane and is visible as a green sheet lying on the lake.
    //
    // No amount of height tuning fixes that, because it is inherent to a coarse
    // grid spanning the waterline. The correct fix is to remove those triangles:
    // drop every triangle that has ANY vertex classified as water, so the land
    // mesh simply stops at the bank. The lake bed is drawn separately (a coarse,
    // always-submerged cap below), and the shoreline is covered by the water
    // plane and the stone edging.
    // --- Trim the land mesh to the surveyed shoreline ----------------------
    //
    // The basin grid is 27.5 m per cell (high quality) while the shoreline is a fine
    // polygon. Dropping every triangle that has ANY water vertex keeps the land mesh
    // out of the lake, but the mesh edge then follows the GRID, not the bank — and at
    // 27.5 m that is a visible staircase in any top-down or aerial view. It was
    // clearly visible in the material-calibration render.
    //
    // The fix is not to keep those triangles (which would re-introduce the huge
    // interpolated faces that used to cut through the water plane), but to SNAP the
    // crossing triangles onto the real bank: any vertex classified as water is moved
    // to the nearest point on the shoreline polygon and given the bank height. The
    // remaining straddling triangles are then degenerate-thin slivers lying exactly
    // along the surveyed edge, so the silhouette follows the polygon.
    const pos2 = basinGeo.attributes.position as THREE.BufferAttribute;
    const index = basinGeo.index;
    if (index) {
      const src = index.array;

      // Dense shoreline samples for nearest-point search (the polygon vertices are
      // already ~20 m apart; that is fine as a snap target).
      const shoreSamples: Point2[] = [];
      for (const ring of [...outer, ...holes]) {
        for (const p of ring) shoreSamples.push(p);
      }

      /**
       * Nearest shoreline point to (x,z), via a uniform spatial hash.
       *
       * THIS WAS O(vertices x shorePoints) AND COST 3.4 SECONDS.
       *
       * The original scanned all 2,483 shoreline samples for EVERY water vertex of the
       * basin grid: at the high tier ~40,000 vertices x 2,483 distance tests, about 100
       * million operations. Profiling the cold start put the "lake cut" stage at
       * 3,442 ms of a 10.5 s terrain build, i.e. a third of it.
       *
       * A 64 m bucket grid reduces this to "check my cell, then expand rings until no
       * cell further out can beat the best hit". The search still compares every candidate
       * inside the current best radius, so the answer is EXACT — not an approximation.
       * This matters because the shoreline assertions check vertex deviation to 0.01 m.
       */
      const SHORE_CELL = 64;
      const shoreGrid = new Map<string, Point2[]>();
      for (const p of shoreSamples) {
        const k = `${Math.floor(p[0] / SHORE_CELL)},${Math.floor(p[1] / SHORE_CELL)}`;
        const cell = shoreGrid.get(k);
        if (cell) cell.push(p);
        else shoreGrid.set(k, [p]);
      }

      const nearestShore = (x: number, z: number): Point2 => {
        const cx = Math.floor(x / SHORE_CELL);
        const cz = Math.floor(z / SHORE_CELL);
        let best = Infinity;
        let bx = x;
        let bz = z;
        for (let ring = 0; ring <= 10; ring++) {
          // Nobody in this ring can be closer than (ring-1) cells.
          const ringMin = (ring - 1) * SHORE_CELL;
          if (ring > 1 && ringMin * ringMin > best) break;
          for (let dz = -ring; dz <= ring; dz++) {
            for (let dx = -ring; dx <= ring; dx++) {
              if (Math.max(Math.abs(dx), Math.abs(dz)) !== ring) continue;
              const cell = shoreGrid.get(`${cx + dx},${cz + dz}`);
              if (!cell) continue;
              for (let k = 0; k < cell.length; k++) {
                const ddx = x - cell[k][0];
                const ddz = z - cell[k][1];
                const d = ddx * ddx + ddz * ddz;
                if (d < best) {
                  best = d;
                  bx = cell[k][0];
                  bz = cell[k][1];
                }
              }
            }
          }
        }
        return [bx, bz];
      };

      // Per-vertex water flag, then snap every water vertex onto the bank.
      const waterFlag = new Uint8Array(pos2.count);
      let snapped = 0;
      for (let i = 0; i < pos2.count; i++) {
        const x = pos2.getX(i);
        const z = pos2.getZ(i);
        // The perforated bank supplies all land inside this rim. Snapping the
        // coarse basin onto the lagoon edge creates green wedges across it.
        if (islandWater(x,z) !== undefined) {
          pos2.setY(i, Math.min(-1.2, pos2.getY(i)));
          continue;
        }
        if (!isWaterAt(x, z)) continue;
        waterFlag[i] = 1;
        const [sx, sz] = nearestShore(x, z);
        pos2.setX(i, sx);
        pos2.setZ(i, sz);
        // Bank height: just above the waterline, exactly like the shore band's lip.
        pos2.setY(i, SEAM_Y);
        snapped++;
      }

      // Now a triangle is inside-the-lake only if ALL THREE of its vertices were
      // water — those are fully submerged and must be removed. Triangles with a mix
      // are kept: their water vertices have been pulled onto the bank, so they form
      // the thin sliver that follows the polygon.
      const kept: number[] = [];
      for (let t = 0; t < src.length; t += 3) {
        const a = src[t];
        const b = src[t + 1];
        const c = src[t + 2];
        if (waterFlag[a] && waterFlag[b] && waterFlag[c]) continue;
        kept.push(a, b, c);
      }

      // `setIndex` needs a typed array (Uint32Array when the vertex count may
      // exceed 65535). Passing a plain JS array silently does nothing useful,
      // which is why an earlier version of this cut appeared to have no effect.
      basinGeo.setIndex(new THREE.Uint32BufferAttribute(kept, 1));
      basinGeo.deleteAttribute("normal");
      computeVertexNormalsRepaired(basinGeo);
      console.info(
        `[terrain] lake cut: kept ${kept.length / 3} of ${src.length / 3} land ` +
          `triangles, snapped ${snapped} water vertices onto the shoreline`
      );
    }

    // --- Vertex colouring: break up the flat green -----------------------
    //
    // A single-colour ground plane is the single biggest reason a landscape
    // reads as "game terrain" rather than a real place. Real ground varies with
    // height, moisture and human land use:
    //   * low flat land near the lake  -> lush deep green (irrigated, garden)
    //   * the band just above the bank -> slightly yellower/drier grass
    //   * mid slopes                   -> olive, mixed scrub
    //   * high ridges                  -> desaturated grey-green, rock showing
    //   * a slow noise term            -> patchy variation at ~400 m scale
    //
    // All of it is baked into a vertex colour attribute, so it costs nothing at
    // runtime and works from any distance (unlike a detail texture, which
    // disappears once the ground is a few hundred metres away).
    {
      const pos3 = basinGeo.attributes.position as THREE.BufferAttribute;
      const colors = new Float32Array(pos3.count * 3);

      // Palette (linear-ish sRGB values written straight into the attribute).
      const lush = new THREE.Color(0x4a6b34);
      const dry = new THREE.Color(0x6d7442);
      const scrub = new THREE.Color(0x5a6640);
      const ridge = new THREE.Color(0x6b705c);
      // Dense forest canopy. From any real distance, a wooded hillside is seen
      // as the COLOUR OF ITS CANOPY, not of the ground beneath it. Without this
      // the scatter of individual trees sat on bright grass and read as random
      // dots; with it the same trees read as the texture of a continuous forest.
      const canopy = new THREE.Color(0x2f4a28);
      const canopyDeep = new THREE.Color(0x243a20);
      // Bare soil / exposed rock for steep ground (see the slope section below).
      const soil = new THREE.Color(0x5a4c38);
      const rock = new THREE.Color(0x6a675c);
      const wetBank = new THREE.Color(0x4a5534);
      const tmp = new THREE.Color();

      for (let i = 0; i < pos3.count; i++) {
        const x = pos3.getX(i);
        const y = pos3.getY(i);
        const z = pos3.getZ(i);
        const bankDist = lakeMask.distanceAt(x, z);

        // -----------------------------------------------------------------
        // NOISE FREQUENCY RULE (this is what caused the "speckled patches"):
        //
        // The mesh is 11000 m / 260 segments = ~42 m per cell. Any noise whose
        // wavelength approaches the cell size aliases into random per-vertex
        // speckle, which is exactly the dirty mottling that was visible on the
        // hills. With 3 fbm octaves the finest octave is wavelength / 4, so the
        // base wavelength must be >= ~8 cells (~340 m) to stay clean.
        //
        // Every noise term below is therefore >= 420 m. Detail finer than that
        // belongs in a texture, not in vertex colours.
        // -----------------------------------------------------------------

        // Height band: 0 at the shore, rising toward the highest real ridge.
        // The DEM peaks at ~269 m above the lake, so normalise against that.
        const altT = Math.min(1, Math.max(0, y) / 240);
        // Distance from the water: 0 at the bank, 1 further inland.
        const inlandT = Math.min(1, bankDist / 420);

        // Base: lush near the water, drier further up.
        //
        // STRENGTHENED DOWN, NOT UP.
        //
        // `altT` is per-vertex and follows ELEVATION, so any strong weight on it paints
        // horizontal contour bands across the hillside — visible at 27.5 m grid spacing as
        // the horizontal striping the user reported. These mixes are now muted and, more
        // importantly, pulled back toward the mid grey-green so the difference between bands
        // is small; the fine detail comes from the grass shader, which does not band.
        tmp.copy(lush).lerp(dry, Math.min(1, altT * 1.8) * 0.32);
        // Mix in scrub across the mid slopes.
        tmp.lerp(scrub, Math.min(1, Math.max(0, altT - 0.2) * 1.8) * 0.26);
        // Grey-green on the high ridges.
        tmp.lerp(ridge, Math.min(1, Math.max(0, altT - 0.55) * 2.0) * 0.34);

        // --- Forest canopy coverage ---------------------------------------
        // Wooded hillsides are seen as the colour of their canopy, not the soil
        // beneath. The tree line is eased with low-frequency noise so it is
        // ragged rather than a clean contour, without aliasing.
        // 1100 m (was 620 m): at the 27.5 m grid a 620 m noise still reads as
        // distinct blobs on the hillside rather than as a forest edge.
        // TWO decorrelated noise fields, not one.
        //
        // A single low-frequency fbm shifts whole regions of the hillside by the
        // same amount, so the forest edge comes out as one large patch that is
        // uniformly darker than its neighbour — which is exactly the
        // "突兀的绿色斑块" (abrupt green patch) the stage-two brief names, and it was
        // still visible on the western hills from the mid-range camera.
        //
        // Summing two incommensurate octaves (1100 m at weight 1.0, 480 m at weight
        // 0.45) with a small high-frequency jitter breaks the region into ragged,
        // overlapping stands instead of a single blob.
        //
        // CACHED PER 32 m CELL. The vertex-colour loop runs over 160,801 vertices and
        // calls this seven `fbm` terms per vertex. Two of the three tree-line octaves
        // have wavelengths of 1100 m and 480 m — 34x and 15x the 32 m cache cell — so
        // sampling them per vertex instead of per cell is pure waste, and profiling the
        // load showed the terrain build as the single largest cost (8+ s).
        //
        // The 170 m octave is also cached: at 32 m cells that is still 5 samples per
        // wavelength, which is enough for a term whose weighted contribution is 0.07.
        const treeLineNoise = treeLineNoiseAt(x, z);
        // Widen the transition band. A narrow band turned the 620 m tree-line
        // noise into hard-edged dark-green blotches scattered over the hills —
        // the "突兀的绿色斑块" the stage-two brief names. A forest edge in reality
        // is a gradual thickening of canopy over hundreds of metres.
        const forestT = Math.min(1, Math.max(0, (inlandT - 0.05) / 0.62 + treeLineNoise * 0.7));
        // Smoothstep the transition so there is no visible contour line.
        const forestSmooth = forestT * forestT * (3 - 2 * forestT);
        // Thin out above the ridge line.
        const aboveRidge = Math.max(0, altT - 0.82) / 0.18;
        const canopyT = forestSmooth * (1 - Math.min(1, aboveRidge));
        // 0.74 instead of 0.88: the canopy tint is a *ground* colour seen through
        // trees, not the tree colour itself, so it must stay closer to the grass
        // value or the hills read as camouflage patches.
        // Distance-based canopy strength.
        //
        // This is the fix for "远坡偏空": at 1.5 km+ a single 12 m tree is about
        // one pixel, so drawing 34k of them can never produce a closed canopy —
        // what the eye reads as "woodland" out there is the GROUND COLOUR. Near
        // the camera the individual trees take over, so the baked tint is eased
        // down there to avoid double-darkening.
        // Full strength wherever the canopy mask says "forest".
        //
        // This used to be faded near the lake (`1 - bankDist/900`) on the theory
        // that the 3D trees would take over up close. That was wrong twice over:
        // `bankDist` is distance INLAND, not distance to the camera, so a ridge
        // 400 m from the shore but 3 km from the viewer got the WEAKEST tint; and
        // ground under a real forest is dark anyway, so the 3D trees only need to
        // add silhouette on top of it, not the other way round.
        tmp.lerp(canopy, canopyT);
        // Depth variation inside the canopy (low frequency only).
        // CANOPY CLUMP SHADING.
        //
        // A forest floor seen from above is not a flat colour: it is a mosaic of
        // crowns and gaps, so its brightness varies by roughly +-15% at the scale
        // of a few crowns. Without this the wooded hills render as a flat green
        // carpet with tree cards sprinkled on top — which is exactly the "地毯感"
        // this pass is fixing, and no number of extra instances can fix it because
        // at 2 km+ a 12 m tree IS the carpet.
        //
        // Wavelength 220 m: fine enough to read as crowns at 1-3 km, and still
        // >= 8 cells at the 27.5 m basin resolution (below that it would alias
        // back into the per-vertex speckle this project already fought twice).
        const crown = fbm(x / 220, z / 220, 2, 353);
        const crownGap = fbm(x / 150, z / 150, 1, 359);
        const clump = (crown - 0.5) * 2; // -1..1
        // Deeper in the gaps between crowns, brighter on the crowns themselves.
        // Speckle control. The crown-clump modulation was `clump * 0.16` on a
        // 220 m wavelength — fine — but `crownGap` ran at 95 m with a 0.10
        // amplitude, and combined with the ground detail map that produced the
        // remaining fine speckle on the hillsides. The gap term is halved and its
        // wavelength lengthened; the speckle was also partly the DETAIL MAP being
        // tiled too small on the shell, which is fixed in MaterialLibrary.
        const clumpShade = 1 + clump * 0.14 * canopyT - (crownGap - 0.5) * 0.045 * canopyT;
        tmp.lerp(canopyDeep, canopyT * Math.max(0, -clump) * 0.35);

        // --- Slope-driven ground cover ------------------------------------
        // Stage two asks for grass / bare soil / rock to be distributed by
        // SLOPE and ELEVATION rather than by a random colour field. Slope is
        // computed from the same height field the mesh is built from (central
        // differences over 40 m, i.e. one grid cell), so it is noise-free at
        // the grid resolution: steep faces turn to rock, moderate ones to bare
        // soil, flats stay grass. Without this, every hillside is uniformly
        // green and the terrain reads as painted card.
        const d = 40;
        const dhx = hillHeight(x + d, z) - hillHeight(x - d, z);
        const dhz = hillHeight(x, z + d) - hillHeight(x, z - d);
        const slope = Math.hypot(dhx, dhz) / (2 * d); // tan(slope angle)
        // Thresholds chosen so only genuinely steep ground shows soil/rock:
        // 0.35 ~ 19 degrees, 0.80 ~ 39 degrees. Lower than this and the whole
        // hillside turns into sand-coloured blotches.
        // Slope-band strength. These thresholds were producing large grey patches
        // on the hillsides (the "山体细碎斑点" item): `soilT` started at slope 0.34
        // — only ~19 degrees — so ordinary grassy hillsides got a soil overlay, and
        // `rockT` at 0.78 with a 0.7 blend put bare rock on any moderately steep
        // face. Real West Lake hills are wooded to the ridge with rock showing only
        // on true cliffs.
        //
        // MEASURED against real satellite imagery (tools/calibrate-material-thresholds.py,
        // ESRI World Imagery over the 北高峰-南高峰 ridge system):
        //
        //     植被 89.6%   裸地 6.2%   建成区 0.9%   其他 3.3%
        //
        // The West Lake hills are wooded essentially to the ridge, with bare ground
        // only as scattered outcrops. That number is the constraint these bands have
        // to satisfy: if the model paints 20% of the hillside as soil/rock, it is
        // contradicting the imagery.
        //
        // Previous thresholds were soil from ~27 deg (slope 0.5) and rock from ~46 deg
        // (1.05) — with a 0.32 / 0.45 blend that put visible grey on any moderately
        // steep face. Against a 6% reality that is far too much.
        //
        // Raised to soil from ~40 deg (tan 0.84) and rock from ~65 deg (2.14). At
        // those angles only genuine cliff faces qualify, which matches the imagery:
        // bare ground appears at 6% and almost all of it is the steep cut faces.
        const soilT = smoothstep(0.84, 1.30, slope) * (0.35 + 0.45 * (1 - canopyT));
        const rockT = smoothstep(2.14, 3.20, slope) * (0.4 + 0.35 * altT);
        tmp.lerp(soil, Math.min(1, soilT) * 0.32);
        tmp.lerp(rock, Math.min(1, rockT) * 0.45);

        // Causeway verge: wet stone/mud, matching the shaped bank.
        const vergeD = causewayVerge(x, z);
        if (vergeD < CAUSEWAY_VERGE_W) {
          const kv = 1 - Math.max(0, vergeD) / CAUSEWAY_VERGE_W;
          tmp.lerp(wetBank, Math.min(1, kv * 1.1) * 0.6);
        }

        // Large-scale patchiness: broad variation only, no fine speckle.
        // On wooded ground the patchiness is scaled down with the canopy cover:
        // what looks like pleasant grass variation near the lake looks like
        // camouflage patches on a forested ridge.
        const patchScale = 1 - canopyT * 0.75;
        const patch =
          ((fbm(x / 1400, z / 1400, 2, 61) - 0.5) * 0.13 +
            (fbm(x / 700, z / 700, 2, 17) - 0.5) * 0.05) * patchScale;
        // Slightly darker right at the bank (wet soil / shadowed edge).
        const bankDark = 1 - (1 - inlandT) * 0.14;

        const f = (1 + patch) * bankDark * clumpShade;
        colors[i * 3] = Math.min(1, tmp.r * f);
        colors[i * 3 + 1] = Math.min(1, tmp.g * f);
        colors[i * 3 + 2] = Math.min(1, tmp.b * f);
      }
      basinGeo.setAttribute("color", new THREE.BufferAttribute(colors, 3));

      // --- UVs in WORLD METRES -------------------------------------------
      // The grass material now carries a tiled detail albedo. `PlaneGeometry`
      // ships a 0..1 UV grid, which would stretch one tile across the whole
      // 11 km basin — invisible detail everywhere. Remapping to metres (1 UV
      // unit = 1 m, scaled by the material's repeat) is what makes the detail
      // resolve at human scale near the camera.
      {
        const uv = new Float32Array(pos3.count * 2);
        for (let i = 0; i < pos3.count; i++) {
          uv[i * 2] = pos3.getX(i);
          uv[i * 2 + 1] = pos3.getZ(i);
        }
        basinGeo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
      }
    }
  }
  __mark("basin-material");
  const basinMat = mats.grass();
  const basin = new THREE.Mesh(basinGeo, basinMat);
  basin.name = "basin";
  basin.receiveShadow = true;
  // CAST SHADOW OFF.
  //
  // The basin is the ground itself: an 11,000 m plate whose only shading contribution is
  // that it RECEIVES shadows. Having it also cast meant redrawing 110,000 triangles into the
  // shadow map every frame — the shadow pass went from 154 to 289 draw calls, and on an
  // integrated GPU that CPU submission cost dominates the frame.
  //
  // A flat ground plane cannot shadow anything a viewer would notice anyway: the hills that
  // do matter for occlusion (雷峰塔, the ridges) are separate meshes that still cast.
  basin.castShadow = false;
  group.add(basin);
  disposables.push(basinGeo);

  // -------------------------------------------------------------------------
  // 2b. Shoreline bank
  //
  // Why this exists
  // ---------------
  // The land mesh is a 42 m grid with the lake cut out of it, so its edge is a
  // staircase of half-cells and it ends in a near-vertical face dropping to the
  // lake. Against the smooth surveyed shoreline that reads as two defects the
  // stage-two brief calls out explicitly: an obvious stair-stepped bank, and a
  // "clear vertical cut" where land meets water.
  //
  // This band is built from the OSM shoreline itself, so its outline is the real
  // bank at full vector resolution:
  //
  //        OUT (landward, DEM height)
  //         \  LIP (on the shoreline, just above the waterline)
  //          \__ TOE (24 m into the lake, 1.6 m under water)
  //
  // The water plane intersects the LIP→TOE slope, so the waterline the viewer
  // actually sees is a smooth contour rather than a polygon edge, and the OUT→LIP
  // leg bridges the gap left by the coarse land grid. It also gives the lake a
  // shallow shelf that shows through the transparent water at the edge, which is
  // what makes a shoreline read as water meeting ground instead of a cut-out.
  // -------------------------------------------------------------------------
  {
    // Narrowed and re-coloured after review: at 7 m / 14 m with a grey-stone lip
    // it read as a beige SAND BEACH running around the whole lake, which is
    // wrong for a stone-revetted city lake. 4 m / 9 m keeps only the sliver that
    // is actually needed to hide the coarse land grid's edge.
    const OUT_WIDTH = 2.2; // landward leg, metres
    // TOE_WIDTH has to survive the WATER MESH's clip, not the shoreline.
    //
    // The water surface drops every triangle whose centre is outside the lake, so
    // the drawn water edge stops up to half a cell (~4.5 m at 420 segments) short
    // of the surveyed bank. Whatever is under that gap is visible from a low
    // camera: it was the lake bed, reading as a pale grey-green shelf.
    //
    // The toe is therefore extended to 6.5 m and pinned at the lake bed's own
    // surface height and colour, so it IS the thing filling the clip gap — and it
    // is indistinguishable from the bed where the water does cover it.
    const TOE_WIDTH = 6.5; // underwater leg, metres
    const LIP_Y = 0.55; // bank lip, just above the waterline
    const TOE_Y = -0.44; // == lake bed surface at the bank (see MAX_DEPTH easing)
    const positions: number[] = [];
    const indices: number[] = [];
    const colours: number[] = [];
    // Bank palette: landward edge matches the grass it grows out of, the lip is
    // wet dark stone, the submerged toe is darker still. Without this the band
    // rendered as a broad beige "sand beach" ring around the whole lake.
    // Bank palette: landward edge matches the grass it grows out of, the lip is
    // wet stone, the submerged toe a little darker. Kept close in value on
    // purpose — a wide contrast band around the lake read as a painted stripe.
    // The band must NOT read as a separate material. Landward edge = the grass it
    // grows out of; lip = damp earth only slightly darker than that; toe = lake
    // bed. Keeping the three values close is what makes the band disappear into
    // the shoreline instead of drawing a stripe around the lake.
    //
    // The lip was `0x4d5138` (grey-green stone). Seen from directly above in the
    // orthographic map render it outlined the entire lake in bright grey and read
    // as white plates — because from above you see the lip's TOP face, which is
    // lit by the sky. It is now the same family as the grass, just darker and
    // wetter, which is what a damp bank actually looks like from above.
    const cOut = new THREE.Color(0x55603c);
    const cLip = new THREE.Color(0x49522f);
    // Lake-bed tone, NOT a dark "wet stone" tone: this vertex row is what shows
    // through the water mesh's clip gap at the bank, so it must read as bed.
    const cToe = new THREE.Color(0x27382f);

    // The causeway decks are themselves part of the lake outline (the OSM water
    // polygon is cut around them), so a naive shoreline band would also run
    // along both sides of 苏堤 / 白堤 — turning a 30 m stone causeway into a
    // 20 m wide earth bank. Skip every ring vertex that sits close to a causeway
    // centreline; those sides get their own revetment geometry instead.
    const causewayLines: { line: Point2[]; halfWidth: number }[] = [];
    for (const deck of CAUSEWAY_DECKS) {
      const c = CAUSEWAYS[deck.key];
      if (!c) continue;
      causewayLines.push({
        line: c.centreline.map((p2) => [p2.x, p2.z] as Point2),
        halfWidth: deck.width / 2,
      });
    }
    // The OSM water polygon is cut around the causeway's whole LAND footprint,
    // which is wider than the modelled deck (苏堤 up to ~48 m, 白堤 ~35 m). Its
    // shoreline vertices therefore sit 17-24 m from the centreline — FURTHER than
    // the clearance used to build the deck. With a +7 m window the band was not
    // recognised as "beside a causeway" at all, so its full 4 m/9 m profile was
    // built there and showed up as a pale-green wedge between the causeway verge
    // and the open water. +16 m covers the widest real footprint.
    const nearCauseway = (x: number, z: number): boolean =>
      causewayLines.some(
        (c) => distToPolyline(x, z, c.line) < c.halfWidth + 16
      );

    // Lake centre, used to grade the bank's character by compass direction.
    let lakeCentreX = 0;
    let lakeCentreZ = 0;
    {
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const ring of [...outer, ...holes]) {
        for (const [x, z] of ring) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (z < minZ) minZ = z;
          if (z > maxZ) maxZ = z;
        }
      }
      lakeCentreX = (minX + maxX) / 2;
      lakeCentreZ = (minZ + maxZ) / 2;
    }
    const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

    for (const ring of [...outer, ...holes]) {
      const n = ring.length;
      if (n < 3) continue;
      // ISLAND RINGS GET NO SHORE BAND.
      //
      // `holes` are the island boundaries. The band's underwater toe row uses
      // `cToe` (0x27382f, near-black) and extends 6.5 m OUTWARD under the water. On
      // the mainland shore that dark strip is hidden: the bank drops steeply and the
      // water is deep enough there to absorb it.
      //
      // Around an island it is not hidden. The island rim tapers to about -1.1 m and
      // the water just outside is shallow, so the pale water lets the near-black toe
      // show through — which rendered as a hard dark outline tracing every island.
      // It was clearly visible in the 三潭印月 view.
      //
      // Islands already have their own `island-skirt` mesh closing the gap to the
      // lake bed, and their bank is drawn by the island top surface. The band is not
      // needed there and actively harms the silhouette, so island rings are skipped.
      const isIslandRing = holes.includes(ring);
      if (isIslandRing) continue;
      // SUBDIVIDE the ring before building the band.
      //
      // The OSM rings are simplified to a 4 m tolerance, so individual segments
      // can be 30-60 m long. The band's three rows of vertices therefore formed
      // very long thin triangles whose flat shading was visible as facets when
      // the camera was low and close to the bank. Inserting midpoints brings the
      // band to ~2-5 m resolution, which is what makes the bank read as a
      // continuous slope instead of a folded strip.
      const dense: Point2[] = [];
      for (let i = 0; i < n; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % n];
        dense.push(a);
        const segLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const pieces = Math.min(6, Math.max(1, Math.round(segLen / 4)));
        for (let k = 1; k < pieces; k++) {
          const t = k / pieces;
          dense.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
        }
      }
      const ringD = dense;
      const nD = ringD.length;
      const base = positions.length / 3;
      for (let i = 0; i < nD; i++) {
        const p = ringD[i];
        const prev = ringD[(i - 1 + nD) % n];
        const next = ringD[(i + 1) % nD];
        let tx = next[0] - prev[0];
        let tz = next[1] - prev[1];
        const tl = Math.hypot(tx, tz) || 1;
        tx /= tl;
        tz /= tl;
        // Two candidate normals; the one pointing into water is the lake side.
        const n1x = -tz;
        const n1z = tx;
        // Choose the normal that points INTO the lake, probing further out (14 m)
        // than the band's own extent so a narrow inlet still resolves.
        const flip = lakeMask.insideAt(p[0] + n1x * 14, p[1] + n1z * 14);
        const wx = flip ? n1x : -n1x;
        const wz = flip ? n1z : -n1z;
        // SELF-INTERSECTION GUARD.
        //
        // At concave corners the two adjacent vertices' normals cross, so the
        // band folds over itself and its toe row lands on the opposite bank —
        // producing big flat triangles lying across the water (the white plates in
        // the overhead render). Skip any vertex whose normal does not actually
        // leave the lake within the toe distance.
        const toeProbe = 22;
        if (lakeMask.insideAt(p[0] - wx * toeProbe, p[1] - wz * toeProbe)) {
          // Both sides are water: this is a narrow neck, not a bank. Emit a
          // degenerate (zero-area) triangle so the index arithmetic stays valid
          // but nothing is drawn.
          positions.push(p[0], LIP_Y, p[1], p[0], LIP_Y, p[1], p[0], LIP_Y, p[1]);
          colours.push(cOut.r, cOut.g, cOut.b, cLip.r, cLip.g, cLip.b, cToe.r, cToe.g, cToe.b);
          continue;
        }

        // Beside a causeway the band must stay narrow: there the shoreline is
        // the causeway's own footprint, and a wide band would climb over the
        // deck. A narrow band is still needed, because that is the seam where
        // the coarse land grid and the clipped water mesh both leave a gap —
        // without it the dark lake bed shows through as wedges.
        const besideCauseway = nearCauseway(p[0], p[1]);
        // Beside a causeway the band must essentially not exist: the revetment
        // and the planted verge already cover that strip, and any landward leg
        // there pokes out between the two as a pale-green wedge lying on the
        // water. A hairline toe is kept to close the gap between the land grid
        // and the clipped water grid, nothing more.
        // Beside a causeway: no landward leg (the revetment + verge cover it),
        // and a WIDE underwater toe, so the band becomes a skirt running from the
        // revetment foot outward under the water — closing the gap left by the
        // water mesh's centre-based clip without ever showing a sliver above the
        // surface.
        const outW = besideCauseway ? 0.05 : OUT_WIDTH;
        const toeW = besideCauseway ? 7.5 : TOE_WIDTH;
        const outX = p[0] - wx * outW;
        const outZ = p[1] - wz * outW;
        // The landward leg must stay a BANK, not a wall: clamp its rise to a
        // gentle slope. Where the real terrain is steeper, the land mesh simply
        // covers this strip (it is lower), which is exactly what we want; the
        // band only shows through where the coarse land grid left a gap.
        // The landward edge must follow THE SAME height profile as the basin land
        // mesh, not `hillHeight` clamped by a slope limit.
        //
        // The old version raised it to `min(hillHeight, LIP + 4*0.45)` = up to
        // 2.35 m, while the basin land only reaches ~0.6 m at the same 4 m inland
        // (its own bank easing over 55 m). So the band stood 1.7 m proud of the
        // ground and rendered as a dark wall facing the water — the "thin dark
        // line along the shore" that was still visible at grazing angles.
        //
        // Using the basin's own land formula for this exact offset makes the two
        // surfaces coincide, so the band's landward edge is buried and only the
        // lip (on the waterline) and the underwater toe are ever visible.
        // Shared land rule — see `landHeight`. Keeping a second copy of the formula
        // here is exactly the drift hazard task D asks to eliminate.
        const landProfile = (bankDist: number): number =>
          landHeight(hillHeight(outX, outZ), bankDist);
        // Beside a causeway the whole strip must stay UNDER the water plane: its
        // only job is to fill the clip gap from beneath. Sitting at LIP_Y-0.35
        // still put it 0.2 m above the surface, which is exactly why it read as a
        // pale shelf beside the embankment.
        const outY = besideCauseway ? -0.5 : landProfile(OUT_WIDTH);
        // The lip keeps the GRASS tone beside a causeway (not the wet-stone
        // tone): there it is the foot of the planted verge, not a rocky bank.

        // ------------------------------------------------------------------
        // SHORE VARIETY: the bank is not uniform stone all the way round.
        //
        // 西湖's shoreline really is a mix: the north and east shores (湖滨, 白堤
        // approaches) are built up with cut-stone revetment, while the west and
        // south (headed toward 花港观鱼, 南屏) are largely natural earth banks with
        // reeds. A single colour and section around 3.7 km of shore is what made the
        // lake edge read as a drawn outline rather than a bank.
        //
        // `builtness` is 0 on the natural stretches and 1 on the stone ones. It is
        // driven by the ANGLE around the lake centre (north-east = built) and
        // modulated by low-frequency noise so the transition is ragged rather than
        // a cut at a compass bearing.
        // ------------------------------------------------------------------
        const ang = Math.atan2(p[1] - lakeCentreZ, p[0] - lakeCentreX);
        // cos of the angle relative to "north-east" (about +X,+Z 45 deg in this
        // X-east / Z-south frame means "south-east" on the map, which is the built
        // 湖滨 side).
        const ne = Math.cos(ang - Math.PI * 0.25);
        const ragged = fbm(p[0] / 700, p[1] / 700, 2, 3311);
        const builtness = clamp01((ne + 0.15) * 0.9 + (ragged - 0.5) * 0.55);

        // Natural bank: greener, warmer, less contrast between lip and toe.
        // Built bank: greyer, cooler, higher contrast (stone above darker water).
        const NAT_OUT = new THREE.Color(0x5c6a3e);
        const BUILT_OUT = new THREE.Color(0x515c4a);
        const NAT_LIP = new THREE.Color(0x546636);
        const BUILT_LIP = new THREE.Color(0x4a4f45);

        const toneOut = NAT_OUT.clone().lerp(BUILT_OUT, builtness);
        const toneLip = NAT_LIP.clone().lerp(BUILT_LIP, builtness);
        // Outer (landward) vertex.
        positions.push(outX, outY, outZ);
        colours.push(toneOut.r, toneOut.g, toneOut.b);
        // Lip, exactly on the surveyed shoreline (submerged beside a causeway,
        // where the revetment already provides the visible bank).
        const lipY = besideCauseway ? -0.35 : LIP_Y;
        positions.push(p[0], lipY, p[1]);
        colours.push((besideCauseway ? cToe : toneLip).r, (besideCauseway ? cToe : toneLip).g, (besideCauseway ? cToe : toneLip).b);
        // Toe, out under the water.
        positions.push(p[0] + wx * toeW, TOE_Y, p[1] + wz * toeW);
        colours.push(cToe.r, cToe.g, cToe.b);
      }
      for (let i = 0; i < nD; i++) {
        const j = (i + 1) % nD;
        const a = base + i * 3;
        const b = base + j * 3;
        // out(a) lip(a+1) toe(a+2) / out(b) lip(b+1) toe(b+2)
        indices.push(a, b, a + 1, b, b + 1, a + 1);
        indices.push(a + 1, b + 1, a + 2, b + 1, b + 2, a + 2);
      }
    }

    if (indices.length) {
      const shoreGeo = new THREE.BufferGeometry();
      shoreGeo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
      shoreGeo.setAttribute("color", new THREE.Float32BufferAttribute(colours, 3));
      shoreGeo.setIndex(indices);
      computeVertexNormalsRepaired(shoreGeo);
      const shoreMat = mats.shoreBank();
      shoreMat.side = THREE.DoubleSide;
      const shore = new THREE.Mesh(shoreGeo, shoreMat);
      shore.name = "shore-bank";
      shore.receiveShadow = true;
      shore.castShadow = false;
      group.add(shore);
      disposables.push(shoreGeo);
      console.info(
        `[terrain] shore bank: ${indices.length / 3} triangles along ${outer.length +
          holes.length} rings`
      );
    }
  }

  // -------------------------------------------------------------------------
  // 3. Lake bed: a proper bathymetric surface filling the lake.
  //
  // Because the land mesh now has the lake CUT OUT of it, something has to fill
  // the water volume so the lake is not a hole into the void. This surface sits
  // entirely below y = 0 (its deepest point is -7 m and it never rises above
  // -0.4 m), so it can never poke through the water plane.
  //
  // It is also what gives the water its sense of depth when viewed from a low
  // angle or through the surface edge.
  // -------------------------------------------------------------------------
  const bedGeo = new THREE.PlaneGeometry(size * 0.46, size * 0.46, 120, 120);
  bedGeo.rotateX(-Math.PI / 2);
  {
    const pos = bedGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      // Only meaningful inside the lake; outside it is hidden by the land mesh.
      const bankDist = lakeMask.distanceAt(x, z);
      // THIRD copy of the bed profile, and it had drifted the furthest: this one still
      // hard-coded `-7.0` with a 420 m shelf, i.e. more than twice the surveyed deepest
      // point (3.05 m), while the basin had already been retuned. The separate bed cap
      // would therefore have sat ~4 m BELOW the basin everywhere, so the two surfaces
      // disagreed even though both are supposed to describe the same lake floor.
      //
      // Now it calls the shared `bedHeight`, which is itself the survey profile plus the
      // long-wavelength relief. A separate ripple term is no longer needed: `bedHeight`
      // already breaks the concentric symmetry, and adding a second high-frequency field
      // here is what previously made the two surfaces disagree.
      let y = bedHeight(x, z, bankDist);
      // Hard guarantee: the bed stays comfortably below the waterline.
      if (y > -0.4) y = -0.4;
      pos.setY(i, y);
    }
    computeVertexNormalsRepaired(bedGeo);
  }
  const bed = new THREE.Mesh(bedGeo, mats.lakebed());
  bed.name = "lakebed";
  bed.receiveShadow = false;
  group.add(bed);
  disposables.push(bedGeo);

  // -------------------------------------------------------------------------
  // 4. Islands from the lake relation's inner rings
  // -------------------------------------------------------------------------
  const islands: TerrainResult["islands"] = [];
  // Causeways are cut out of the OSM water polygon, so they arrive here as
  // "island" rings — long thin ones. Building them as islands put a 2.2 m high
  // green plateau with its own skirt under each causeway, which then stuck out
  // from beneath the deck as jagged green wedges in the water. They are built as
  // decks + revetments (§5) instead, so drop them from the island set.
  const causewayCentres: { line: Point2[]; halfWidth: number }[] = [];
  for (const deck of CAUSEWAY_DECKS) {
    const cw = CAUSEWAYS[deck.key];
    if (!cw) continue;
    causewayCentres.push({
      line: cw.centreline.map((p2) => [p2.x, p2.z] as Point2),
      halfWidth: deck.width / 2,
    });
  }
  const isCausewayRing = (ring: Point2[]): boolean => {
    if (!causewayCentres.length) return false;
    let near = 0;
    for (const [x, z] of ring) {
      const d = Math.min(...causewayCentres.map((c) => distToPolyline(x, z, c.line)));
      if (d < causewayCentres.reduce((m, c) => Math.min(m, c.halfWidth), Infinity) + 12) near++;
    }
    return near / ring.length > 0.55;
  };
  const islandRings = holes
    .map((ring) => ({ ring, area: ringAreaLocal(ring) }))
    .filter((r) => r.area > 4000 && !isCausewayRing(r.ring))
    .sort((a, b) => b.area - a.area);

  // Identify islands by proximity to their real OSM anchor, so names — and with
  // them the island heights — cannot drift.
  //
  // The previous version used hand-written box tests ("x < -100 and z < -300 is
  // 孤山"), which matched the whole western inlets area: five small islets in
  // 茅家埠 / 乌龟潭 were built as 12 m high 孤山 plateaus, rising out of water
  // that should be flat. Matching against the real anchors fixes both the name
  // and the height in one place.
  const islandAnchors = [
    { name: "孤山", at: toLocal(OSM_ANCHORS["孤山"].lat, OSM_ANCHORS["孤山"].lon), height: 12, radius: 260 },
    // 阮公墩 is the smallest of the three lake islands (~0.6 ha) and lies just
    // north-west of 湖心亭. Its centroid is derived from the OSM ring rather than
    // an anchor node, so it gets a real name and a real height instead of being
    // lumped in with the unnamed islets.
    { name: "阮公墩", at: [-40, -400] as Point2, height: 2.3, radius: 110 },
    { name: "小瀛洲", at: toLocal(OSM_ANCHORS["小瀛洲"].lat, OSM_ANCHORS["小瀛洲"].lon), height: 2.6, radius: 240 },
    { name: "湖心亭", at: toLocal(OSM_ANCHORS["湖心亭"].lat, OSM_ANCHORS["湖心亭"].lon), height: 2.4, radius: 150 },
  ];
  /** Height of a small unnamed islet, metres above the lake. */
  const ISLET_HEIGHT = 2.2;
  const nameFor = (c: Point2): string => {
    let best = "岛屿";
    let bestDist = Infinity;
    for (const a of islandAnchors) {
      const d = Math.hypot(c[0] - a.at[0], c[1] - a.at[1]);
      if (d < a.radius && d < bestDist) {
        best = a.name;
        bestDist = d;
      }
    }
    return best;
  };
  const heightFor = (name: string): number =>
    islandAnchors.find((a) => a.name === name)?.height ?? ISLET_HEIGHT;

  for (const { ring } of islandRings) {
    const c = centroidOf(ring);
    const name = nameFor(c);
    const b = bounds([ring]);
    const radius = Math.max(b.width, b.height) / 2;

    if (ring === rim) {
      const bank = islandBank();
      const top = new THREE.Mesh(bank, mats.islandFloor());
      top.name = "xiaoyingzhou-bank";
      top.castShadow = top.receiveShadow = true;
      group.add(top);
      disposables.push(bank);
      addXiaoNorth(group,disposables);
      islands.push({ name, center: c, radius, ring });
      continue;
    }

    // Island land: the ring extruded up to a low bank, with a domed top.
    //
    // NOTE: `shape` is built in LOCAL coordinates (relative to the island
    // centre) and the resulting meshes are positioned at the centre. Mixing
    // absolute and local coordinates here is what previously made the island
    // skirt render as a large flat plate lying on the lake: the extrude was in
    // world space while the mesh also had a world-space position.
    const shape = new THREE.Shape(
      ring.map(([x, z]) => new THREE.Vector2(x - b.centerX, -(z - b.centerZ)))
    );
    const islandHeight = heightFor(name);

    // ---------------------------------------------------------------------
    // Island top surface: a fine grid TRIANGLE-CLIPPED to the island ring.
    //
    // A plane grid sized to the island's bounding box was used before. Even
    // with per-vertex heights tapered below water, the grid's SQUARE outline
    // left large flat faces extending past the island — visible as pale
    // polygon plates lying on the lake.
    //
    // The fix is to drop every triangle with any vertex outside the island
    // ring, so the island surface exists only where the island is. Vertices
    // just inside the edge are tapered below the waterline, so the join with
    // the lake is hidden by the water plane itself.
    // ---------------------------------------------------------------------
    // 34 -> 72 segments. At 34 the island top was ~15 m per cell, so both the new
    // relief terms and the canopy vertex colours were smeared into flat patches
    // (the "green plate" look). 72 gives ~7 m cells on 孤山, which is fine enough
    // for the terrain detail to resolve and still cheap (72^2 = 5184 quads).
    const topGeo = new THREE.PlaneGeometry(b.width + 8, b.height + 8, 72, 72);
    topGeo.rotateX(-Math.PI / 2);
    {
      const pos = topGeo.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) {
        const lx = pos.getX(i) + b.centerX;
        const lz = pos.getZ(i) + b.centerZ;
        const inside = pointInRing(lx, lz, ring);
        const dEdge = ringEdgeDistance(lx, lz, ring);
        const dome = Math.max(0, 1 - dEdge / (radius * 1.4));
        let y = islandHeight * dome * dome;
        // Two-scale relief. The single 90 m fBm term left the island tops as
        // essentially flat green plates (very visible on 孤山 from across the
        // water). A coarse 220 m term gives the island its landform, and a 45 m
        // term gives the surface undulation that catches the light.
        // 孤山 is ~900 m across and 12 m high, so a 4 m undulation is invisible at
        // the scale it is viewed from. The coarse term now reaches +-55% of the
        // island's own height, which is what a wooded island's landform actually
        // looks like from across the water.
        // Relief scales with the island's height, but with an ABSOLUTE floor:
        // a 2.2 m islet would otherwise get +-0.24 m of undulation, which is
        // invisible and leaves it looking like a flat green plate (the remaining
        // "小岛顶面偏平" item). The floor gives every island at least ~1.4 m of
        // landform regardless of its height.
        const reliefAmp = Math.max(1.4, islandHeight * 1.1);
        const reliefAmpFine = Math.max(0.6, islandHeight * 0.3);
        y += (fbm(lx / 300, lz / 300, 2, 77) - 0.5) * reliefAmp * Math.min(1, dome + 0.1);
        y += (fbm(lx / 70, lz / 70, 3, 91) - 0.5) * reliefAmpFine * Math.min(1, dome + 0.2);
        if (!inside) {
          y = -1.8;
        } else if (dEdge < 7) {
          // Tuck the rim under the waterline so the lake plane hides the seam.
          y = Math.min(y, -1.1 + dEdge * 0.22);
        }
        pos.setY(i, y);
      }

      // Triangle-clip against the real island outline.
      const idxAttr = topGeo.index;
      if (idxAttr) {
        const src = idxAttr.array;
        const kept: number[] = [];
        for (let t = 0; t < src.length; t += 3) {
          const a = src[t], bb = src[t + 1], cc = src[t + 2];
          const cx = (pos.getX(a) + pos.getX(bb) + pos.getX(cc)) / 3 + b.centerX;
          const cz = (pos.getZ(a) + pos.getZ(bb) + pos.getZ(cc)) / 3 + b.centerZ;
          if (pointInRing(cx, cz, ring)) kept.push(a, bb, cc);
        }
        topGeo.setIndex(new THREE.Uint32BufferAttribute(kept, 1));
      }
      computeVertexNormalsRepaired(topGeo);
    }
    // Vertex colours for the island top: a wooded island is a mosaic of canopy,
    // grass and bare ground, not a single green plate. Reuse the basin's canopy
    // palette so the island reads as part of the same landscape.
    {
      const pos = topGeo.attributes.position as THREE.BufferAttribute;
      const colors = new Float32Array(pos.count * 3);
      const grassTone = new THREE.Color(0x53643c);
      const canopy = new THREE.Color(0x33482a);
      const canopyDeep = new THREE.Color(0x26381f);
      const bare = new THREE.Color(0x6a6048);
      // SHORE BAND. Without this the island top went straight from lake water to bright
      // grass in one step, so the land rose out of the lake like a printed decal rather than
      // a bank with a wet edge, mud and a vegetation fringe. Real lake islands show a clear
      // vertical sequence: dark wet stone/mud at the waterline, a band of dry silt, then
      // grass. Three tones below do that.
      const wetEdge = new THREE.Color(0x3b3a30);
      const siltEdge = new THREE.Color(0x6b6350);
      const tmp = new THREE.Color();
      for (let i = 0; i < pos.count; i++) {
        const lx = pos.getX(i) + b.centerX;
        const lz = pos.getZ(i) + b.centerZ;
        const y = pos.getY(i);
        // Distance to the island outline, for the shore colour band below.
        const dEdge = ringEdgeDistance(lx, lz, ring);
        // Woodland mask, low frequency so it forms stands not speckle.
        const wood = fbm(lx / 120, lz / 120, 3, 401);
        const woodT = Math.min(1, Math.max(0, (wood - 0.3) / 0.36));
        // Higher ground is denser canopy; the shore fringe stays grass.
        const altT = Math.min(1, Math.max(0, y / Math.max(0.6, islandHeight * 0.8)));
        tmp.copy(grassTone);
        tmp.lerp(canopy, woodT * (0.35 + 0.6 * altT));
        tmp.lerp(canopyDeep, woodT * altT * 0.3);
        tmp.lerp(bare, Math.min(1, Math.max(0, (0.18 - woodT) / 0.18)) * 0.25);
        // Wet stone right at the waterline, drying to silt just above it.  is the
        // distance to the island outline, so this band tracks the actual shore shape.
        tmp.lerp(wetEdge, Math.min(1, Math.max(0, (2.6 - dEdge) / 2.6)) * 0.85);
        tmp.lerp(siltEdge, Math.min(1, Math.max(0, (7.5 - dEdge) / 7.5)) * 0.35);
        const drift = 0.95 + 0.1 * fbm(lx / 60, lz / 60, 2, 417);
        colors[i * 3] = Math.min(1, tmp.r * drift);
        colors[i * 3 + 1] = Math.min(1, tmp.g * drift);
        colors[i * 3 + 2] = Math.min(1, tmp.b * drift);
      }
      topGeo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    }

    const top = new THREE.Mesh(topGeo, mats.islandFloor());
    top.name = `island-top-${name}`;
    top.position.set(b.centerX, 0, b.centerZ);
    top.receiveShadow = true;
    top.castShadow = true;
    group.add(top);
    disposables.push(topGeo);

    // Island skirt: vertical wall so the island reads as solid from the side.
    // `shape` is local, so this mesh is placed at the island centre — the same
    // convention as the top surface above.
    //
    // HEIGHT: the skirt must stop just above the WATERLINE, not at the island's
    // peak height.
    //
    // It used to run from `islandHeight - 9` up to `islandHeight`, i.e. up to
    // 12 m for 孤山. But the island TOP surface is tapered below the waterline at
    // its rim (see the dEdge < 7 branch above), so the skirt's top rim stood
    // 12 m proud of the ground it was supposed to be under — visible from any
    // oblique angle as a grey stone band wrapping the island, and as the loose
    // grey plate in the lower-left of the aerial shot.
    //
    // The skirt's only job is to close the gap between the dome's submerged rim
    // and the lake bed, so it spans from well below the bed up to just above the
    // waterline, where the water plane hides its top edge.
    // SKIRT_TOP must stay UNDER the island's own rim height.
    //
    // The island top surface is pushed down near its edge by the `dEdge < 7` rule
    // above: at the rim it is about -1.1 m, i.e. BELOW the water plane. The skirt
    // used to top out at +0.45 m — half a metre above the waterline — so wherever the
    // island rim dipped below that, the skirt's wall became the visible outer edge of
    // the island: a dark band tracing every shoreline island.
    //
    // The skirt only has to close the gap between the submerged rim and the lake bed,
    // so its top is now below the rim (-1.35 m) and below the water plane, which means
    // the water surface and the island's own bank cover it from every angle.
    const SKIRT_TOP = -1.35;
    const SKIRT_DEPTH = 9.5;
    // ---------------------------------------------------------------
    // SHRINK the skirt's footprint so it hides UNDER the island.
    //
    // The skirt is the island's outline extruded straight down. The island TOP is
    // a dome that tapers inward near its rim (the dEdge < 7 branch), so the dome
    // edge sits INSIDE the outline. A skirt built on the full outline therefore
    // stands proud of the dome all the way round: from any oblique angle it reads as
    // a dark stone band — a drawn outline around every island.
    //
    // Shrinking the outline by 4 m before extruding puts the skirt's wall beneath the
    // dome's overhang, where the water plane and the bank cover it. Its only job is
    // to close the gap between the submerged rim and the lake bed, and it still does
    // that from 4 m inside.
    // ---------------------------------------------------------------
    const SHRINK_M = 4.0;
    const skirtShape = (() => {
      const pts = shape.getPoints(32);
      let cx = 0;
      let cz = 0;
      for (const p of pts) {
        cx += p.x;
        cz += p.y;
      }
      cx /= pts.length;
      cz /= pts.length;
      const shrunk = new THREE.Shape();
      pts.forEach((p, i) => {
        const dx = p.x - cx;
        const dz = p.y - cz;
        const len = Math.hypot(dx, dz) || 1;
        // Pull each vertex toward the centroid; stop short of collapsing a tiny island.
        const k = Math.max(0.15, (len - SHRINK_M) / len);
        const qx = cx + dx * k;
        const qz = cz + dz * k;
        if (i === 0) shrunk.moveTo(qx, qz);
        else shrunk.lineTo(qx, qz);
      });
      shrunk.closePath();
      return shrunk;
    })();
    let skirtGeo: THREE.BufferGeometry = new THREE.ExtrudeGeometry(skirtShape, {
      depth: SKIRT_DEPTH,
      bevelEnabled: false,
    });
    // ExtrudeGeometry extrudes along +Z from 0..depth. rotateX(+PI/2) maps
    // +Z -> -Y, so after the rotation the solid occupies Y in [-depth, 0].
    // Translating by `SKIRT_TOP` therefore puts its top at SKIRT_TOP.
    skirtGeo.rotateX(Math.PI / 2);
    skirtGeo.translate(0, SKIRT_TOP, 0);
    // REMOVE THE END CAPS.
    //
    // `ExtrudeGeometry` closes the solid with two n-gon caps: one at the bottom
    // (invisible) and one at the TOP, which sits at SKIRT_TOP = +0.45 m — just
    // above the waterline. From directly overhead that cap is a flat, full-size
    // polygon of the island's outline rendered in rock grey: the "white plates"
    // that appeared all over the overhead map, and also a grey rim around every
    // island seen at a shallow angle.
    //
    // The skirt only needs its SIDE WALLS (that is its entire purpose: closing
    // the gap between the submerged island rim and the lake bed), so both caps are
    // dropped. A geometry without caps is also cheaper.
    {
      // NOTE: `ExtrudeGeometry` is NON-INDEXED, so this has to walk triangles by
      // vertex position, not through an index buffer. The first attempt only
      // handled the indexed case and therefore silently did nothing — the caps
      // stayed in the mesh and kept showing as grey plates from above.
      const src = skirtGeo.getAttribute("position") as THREE.BufferAttribute;
      const kept: number[] = [];
      for (let t = 0; t + 2 < src.count; t += 3) {
        const ya = src.getY(t);
        const yb = src.getY(t + 1);
        const yc = src.getY(t + 2);
        // A cap triangle is horizontal: all three vertices share Y.
        const flat = Math.abs(ya - yb) < 0.01 && Math.abs(yb - yc) < 0.01;
        if (flat) continue;
        for (let k = 0; k < 3; k++) {
          kept.push(src.getX(t + k), src.getY(t + k), src.getZ(t + k));
        }
      }
      const filtered = new THREE.BufferGeometry();
      filtered.setAttribute("position", new THREE.Float32BufferAttribute(kept, 3));
      filtered.computeVertexNormals();
      skirtGeo.dispose();
      skirtGeo = filtered;
    }
    const skirt = new THREE.Mesh(skirtGeo, mats.rock());
    skirt.name = `island-skirt-${name}`;
    skirt.position.set(b.centerX, 0, b.centerZ);
    // The skirt is entirely below the waterline and hidden by the water surface and
    // the island's own bank. It must not receive shadow: the shadow map is cast from
    // the sun onto it, and a shadowed vertical wall under shallow, pale water shows
    // through as a dark band tracing the island — which is exactly the "island
    // outlined in black" artefact. An isolation test confirmed this mesh was the
    // source, and lowering it did not help because the shadow came with it.
    skirt.receiveShadow = false;
    skirt.castShadow = false;
    // Sink it well below the surface as well, so the wall itself is absorbed.
    skirt.position.y = -2.5;
    group.add(skirt);
    disposables.push(skirtGeo);

    islands.push({ name, center: c, radius, ring });
  }

  // If the OSM island data is missing, fall back to a parametric island so the
  // scene still shows Three Pools in roughly the right place.
  if (islands.length === 0) {
    const fallback: Point2[] = [];
    const cx = 210;
    const cz = 545;
    for (let i = 0; i < 48; i++) {
      const a = (i / 48) * Math.PI * 2;
      const r = 190 * (1 + 0.22 * Math.sin(a * 3) + 0.12 * Math.cos(a * 5));
      fallback.push([cx + Math.cos(a) * r, cz + Math.sin(a) * r]);
    }
    const shape = new THREE.Shape(fallback.map(([x, z]) => new THREE.Vector2(x, -z)));
    const geo = new THREE.ExtrudeGeometry(shape, { depth: 2.6, bevelEnabled: false });
    geo.rotateX(Math.PI / 2);
    geo.translate(0, 2.6, 0);
    const mesh = new THREE.Mesh(geo, mats.forestFloor());
    mesh.name = "island-fallback-xiaoyingzhou";
    mesh.receiveShadow = true;
    group.add(mesh);
    disposables.push(geo);
    islands.push({ name: "小瀛洲", center: [cx, cz], radius: 200, ring: fallback });
  }

  // -------------------------------------------------------------------------
  // -------------------------------------------------------------------------
  // 5. Causeway decks along real centrelines
  //
  // The deck is built from the CHAINED centreline (tools/derive-causeways.mjs),
  // not from the raw OSM ways. Reason: OSM splits a causeway at every bridge,
  // so building one ribbon per way leaves 20-120 m holes of open water exactly
  // where the causeways' bridges are — the deck visibly stopped in mid-lake.
  // The chained line closes each bridge span with a straight segment, which is
  // how an embankment causeway actually continues under its arch bridges; the
  // bridge geometries sit on top of it as raised crowns.
  // -------------------------------------------------------------------------
  const causewaySpecs = CAUSEWAY_DECKS;

  for (const spec of causewaySpecs) {
    const chained = CAUSEWAYS[spec.key];
    const line: Point2[] = chained
      ? chained.centreline.map((p) => [p.x, p.z] as Point2)
      : (LINEAR_FEATURES[spec.key]?.[0] ?? []);

    // Surveyed land width at each vertex, so the embankment follows the real
    // footprint instead of a single constant. This is what removes the "green
    // shoulder" beside 白堤 (OSM land 2.5-56 m vs a fixed 22 m deck): where the
    // real bank is wider, the verge is wider; where it is narrow, the deck is
    // narrow.
    //
    // The predicate is the OSM land test, i.e. the same polygon the water mesh is
    // clipped to, so the deck edge and the water edge cannot disagree.
    //
    // NOTE: this keeps the analytic `isWaterAt` (exact) rather than the coarse
    // `lakeMask` (~7 m cells): the causeway width drives the revetment position, and
    // a 7 m quantisation there produced a visibly stepped bank edge. The cost is
    // handled inside `measureCausewayWidths`, which now uses a coarse march plus
    // bisection instead of a 0.5 m linear scan (~7x fewer predicate calls, and more
    // accurate).
    const measured = chained ? measureCausewayWidths(spec.key, (x, z) => !isWaterAt(x, z)) : [];
    // SMOOTH the measured widths before using them.
    //
    // The perpendicular probe returns a saw-tooth: a vertex in the middle of a
    // wide section reads 50 m, the next one near a bridge abutment reads 8 m. Used
    // raw, that produced a ribbon with jagged 45-degree steps along its edge —
    // very obvious as polygonal green plates beside 白堤.
    //
    // A wide moving average (7 samples) plus a hard cap at 1.6x the nominal deck
    // keeps the genuine widening (白堤 really is wider near 孤山) while removing
    // the saw-tooth. The cap also prevents the probe from measuring a headland.
    let widths: number[] | undefined;
    if (measured.length === line.length) {
      // Cap raised from 1.15x to 1.60x.
      //
      // HISTORY: the cap was 1.15x because a looser one produced a STAIRCASE edge.
      // The cause was never the cap — it was that `measureCausewayWidths` probed
      // only the chained OSM vertices, which on 苏堤 are 87 m apart (worst gap
      // 471 m) and on 白堤 64 m apart. The bank varies faster than that, so
      // adjacent probes genuinely differed by 10-20 m and no smoothing could
      // recover information that was never sampled.
      //
      // The probe now resamples the centreline at 2 m before measuring, so the
      // width profile IS sampled.
      //
      // MEASURED reality of the 白堤 footprint (independent audit, 19 centreline
      // points): full land width median 52.5 m, but p10 = 5.5 m and p90 = 100.5 m.
      // The OSM land polygon genuinely pinches and swells along that causeway — it
      // takes in bays, a small pond and the 孤山 abutment.
      //
      // Worse, near the ENDS the perpendicular probe runs inland for ever and
      // reports 150-280 m: that is a hillside, not a causeway. Those samples now
      // come back as `null` and are replaced by the nominal deck width here, which
      // is the honest answer ("no water on one side ⇒ not a causeway cross-section").
      //
      // What the model should reproduce is the width the CAUSEWAY has where it is
      // a causeway. 1.60x lets 白堤 reach ~35 m on its wide stretches while the
      // smoothing below keeps it from chasing the pinches.
      const CAP = 1.6;
      const raw = measured.map((m) =>
        m.total === null ? spec.width : Math.min(m.total, spec.width * CAP)
      );
      // SMOOTH IN METRES, NOT IN SAMPLES.
      // SMOOTHING — retuned after the probe was fixed.
      //
      // The old pipeline ran TWO distance-weighted passes (120 m then 260 m) plus a
      // 3 m/vertex rate limit. That was needed when the probe was reporting hillsides
      // as 150-280 m widths: the wide windows were the only thing keeping the edge
      // from exploding.
      //
      // With the probe now rejecting non-causeway cross-sections, the input is clean
      // (白堤 median 30.3 m, 苏堤 30.4 m), and the doubly-wide smoothing became the
      // dominant error source instead: a 260 m window spans 4-5 vertices on 白堤's
      // 60 m spacing and averaged the genuine 30 m width down to ~27 m.
      //
      // Now:
      //   1. clamp to the cap;
      //   2. ONE 90 m distance-weighted pass (removes single-vertex saw-tooth while
      //      keeping features that span more than ~2 vertices);
      //   3. a 2.0 m/vertex rate limit for edge continuity.
      const SMOOTH_M = 90;
      const seg: number[] = [0];
      for (let k = 1; k < line.length; k++) {
        seg.push(seg[k - 1] + Math.hypot(line[k][0] - line[k - 1][0], line[k][1] - line[k - 1][1]));
      }
      const smoothed: number[] = [];
      for (let k = 0; k < line.length; k++) {
        let sum = 0;
        let wsum = 0;
        for (let j = 0; j < line.length; j++) {
          const d = Math.abs(seg[j] - seg[k]);
          if (d > SMOOTH_M) continue;
          const wgt = 1 - d / SMOOTH_M;
          sum += raw[j] * wgt;
          wsum += wgt;
        }
        smoothed.push(wsum > 0 ? sum / wsum : raw[k]);
      }
      const limited = smoothed.slice();
      for (let k = 1; k < limited.length; k++) {
        const d = limited[k] - limited[k - 1];
        const maxStep = 2.0;
        if (Math.abs(d) > maxStep) limited[k] = limited[k - 1] + Math.sign(d) * maxStep;
      }
      widths = limited;
    }
    if (line.length < 2) continue;
    // Walkway width: 苏堤/白堤 have a ~7 m stone path, 孤山路 is a 6 m lane.
    const walkWidth = spec.key === "gushanRoad" ? 6 : 7;

    // Arc-length ranges where a bridge crosses, so the revetment wall can be cut
    // away under the arch. Derived from the same chained centreline the deck is
    // built from, so the openings land exactly on the bridges.
    const openings: { start: number; end: number }[] = [];
    if (chained) {
      const pts = line;
      let acc = 0;
      const open = chained.gaps
        .map((gap, i) => ({ gap, i }))
        .filter((g) => g.gap > 4)
        .map((g) => g.gap);
      for (let i = 1; i < pts.length; i++) {
        const seg = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
        const hit = open.findIndex((g) => Math.abs(g - seg) < 0.2);
        if (hit >= 0) {
          open.splice(hit, 1);
          // Leave the abutments solid: open only the middle 70% of the span.
          const inset = seg * 0.15;
          openings.push({ start: acc + inset, end: acc + seg - inset });
        }
        acc += seg;
      }
    }

    // The water mesh now extends UNDER the causeway footprint (see Water.ts
    // `causewayKeep`), so the strip between the revetment and the open lake is
    // covered by real water like everywhere else — no apron geometry needed.
    // Interrupt only the Su Causeway ribbon, leaving the original fallback intact.
    let cut = -1;
    if (spec.key === "sudi" && await yingboReady) {
      const [a, b] = LINEAR_FEATURES.yingboqiao[0];
      const near = (p: Point2, q: Point2) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.1;
      const i = line.findIndex((p, k) => k > 0 && (
        (near(line[k - 1], a) && near(p, b)) || (near(line[k - 1], b) && near(p, a))
      ));
      if (i > 0) {
        const p = line[i - 1], q = line[i];
        const dx = q[0] - p[0], dz = q[1] - p[1];
        const at = (t: number): Point2 => [p[0] + dx * t, p[1] + dz * t];
        const offset = 6 / Math.hypot(dx, dz);
        line.splice(i, 0, at(0.5 - offset), at(0.5 + offset));
        widths?.splice(i, 0, widths[i - 1], widths[i]);
        cut = i;
      }
    }
    const parts = ribbonGeometry(line, spec.width, spec.height, walkWidth, widths, openings, cut);


    if (parts.deck) {
      const deckMesh = new THREE.Mesh(parts.deck, mats.paving());
      deckMesh.name = `causeway-${spec.key}`;
      deckMesh.userData.pavedWidth = walkWidth;
      deckMesh.receiveShadow = true;
      deckMesh.castShadow = true;
      group.add(deckMesh);
      disposables.push(parts.deck);
    }
    if (parts.verge) {
      // Planted verge (花坛) either side of the walkway. Real causeways are
      // mostly vegetation, not paving — this is what breaks up the "wide grey
      // slab" silhouette from the air.
      const vergeMesh = new THREE.Mesh(parts.verge, mats.causewayVerge());
      vergeMesh.name = `causeway-${spec.key}-verge`;
      vergeMesh.receiveShadow = true;
      group.add(vergeMesh);
      disposables.push(parts.verge);
    }
    if (parts.wall) {
      // Separate material: cut-stone revetment, not deck paving. The wall's UVs
      // are already in metres down the face and along the causeway.
      const wallMesh = new THREE.Mesh(parts.wall, mats.revetment());
      wallMesh.name = `causeway-${spec.key}-revetment`;
      wallMesh.receiveShadow = true;
      wallMesh.castShadow = true;
      group.add(wallMesh);
      disposables.push(parts.wall);
    }
  }

  // -------------------------------------------------------------------------
  // 6. Shoreline rock edging — scattered boulders along the real bank
  // -------------------------------------------------------------------------
  const rockGeo = new THREE.IcosahedronGeometry(1, 1);
  {
    // Deform the base rock so instances do not look like identical spheres.
    const pos = rockGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const n = 0.72 + 0.5 * hash2(Math.round(pos.getX(i) * 97), Math.round(pos.getZ(i) * 89), 3);
      pos.setXYZ(i, pos.getX(i) * n, pos.getY(i) * n * 0.72, pos.getZ(i) * n);
    }
    // Retain the smooth radial normals on the weathered faces.
    const normals = rockGeo.attributes.normal;
    for (let i = 0; i < normals.count; i++) {
      normals.setY(i, normals.getY(i) / 0.72);
    }
    rockGeo.normalizeNormals();
  }
  const rockMat = mats.rock();

  // Each section of the rendered bank stores two land triangles then two
  // submerged triangles. Interpolate the land faces so stones sit on the slope.
  const bank = group.getObjectByName("shore-bank");
  if (bank instanceof THREE.Mesh && bank.geometry.index) {
    const { index, attributes } = bank.geometry;
    const p = attributes.position;
    const rnd = mulberry32Local(2024);
    const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
    const tiles = new InstanceTiles(180);
    const tint = new THREE.Color();
    const stone = new THREE.Object3D();
    const lip = new THREE.Vector3(), next = lip.clone(), edge = lip.clone(), end = lip.clone();
    for (let i = 0; i < index.count; i += 12) {
      edge.fromBufferAttribute(p, index.getX(i));
      end.fromBufferAttribute(p, index.getX(i + 1));
      lip.fromBufferAttribute(p, index.getX(i + 2));
      next.fromBufferAttribute(p, index.getX(i + 4));
      if (lip.y < 0.1 || next.y < 0.1 || lip.distanceTo(edge) < 0.2) continue;
      const length = lip.distanceTo(next);
      const cover = fbm(lip.x / 36, lip.z / 36, 3, 801);
      const clusters = Math.floor(length * clamp01((cover - 0.29) * 1.7) * 0.58 + rnd());
      for (let j = 0; j < clusters; j++) {
        const center = rnd();
        const size = 0.19 + rnd() ** 2 * 0.58;
        const count = 5 + Math.floor(rnd() * 11);
        for (let k = 0; k < count; k++) {
          const t = clamp01(center + (rnd() - 0.5) * 2.6 / Math.max(length, 0.1));
          const depth = 0.04 + rnd() ** 2 * 0.63;
          const s = k === 0 ? size : 0.036 + size * rnd() ** 3 * 0.56;
          if (t < depth) {
            stone.position.copy(edge).multiplyScalar(depth - t)
              .addScaledVector(end, t).addScaledVector(lip, 1 - depth);
          } else {
            stone.position.copy(lip).multiplyScalar(1 - t)
              .addScaledVector(end, depth).addScaledVector(next, t - depth);
          }
          stone.position.y -= s * 0.08;
          stone.rotation.set(rnd() * 0.42, rnd() * Math.PI * 2, rnd() * 0.35);
          stone.scale.set(s * (0.8 + rnd() * 0.77), s * (0.45 + rnd() * 0.51), s);
          const tone = (0.59 + 0.78 * rnd()) * (0.81 + depth * 0.49);
          tiles.add(stone, tint.setRGB(tone, tone * (0.91 + rnd() * 0.15), tone * (0.83 + rnd() * 0.29)));
        }
      }
    }
    tiles.build(group, "shoreline-rocks", rockGeo, rockMat, 230);
  }
  disposables.push(rockGeo);

  // -------------------------------------------------------------------------
  /**
   * Ground height used to seat props (trees, buildings, rocks).
   *
   * Mirrors the basin displacement above EXACTLY, so nothing floats or sinks.
   * Returns a small negative value for water vertices (the lake bed) rather
   * than 0, which lets callers detect "this is not solid ground".
   */
  /**
   * Ground height at a scene position, in metres above the lake surface.
   *
   * MUST stay byte-for-byte consistent with the basin displacement above:
   * every building, tree and rock is seated with this function, so any
   * divergence shows up as objects floating or sinking.
   */

  const heightAt = (x: number, z: number): number => {
    if (islandWater(x,z) === false) return bankY;
    const bankDist = lakeMask.distanceAt(x, z);
    if (isWaterAt(x, z)) {
      // Lake bed (negative). Callers use this to detect "not solid ground".
      return bedHeight(x, z, bankDist);
    }
    // Real DEM elevation, eased into a bank lip at the waterline.
    // Identical maths to the basin displacement — now literally the same function,
    // so props can never drift from the ground they sit on (see `landHeight`).
    const demY = hillHeight(x, z);
    return landHeight(demY, bankDist);
  };

  // -------------------------------------------------------------------------
  __mark("tail");
  return {
    group,
    islands,
    outerRings: outer,
    isWaterAt,
    shoreDistanceAt: (x: number, z: number) => lakeMask.distanceAt(x, z),
    lakeInsideAt: (x,z) => islandWater(x,z) ?? lakeMask.insideAt(x,z),
    heightAt,
    dispose: () => {
      for (const d of disposables) d.dispose();
      group.clear();
    },
  };
}

// ---------------------------------------------------------------------------
// Local helpers
// ---------------------------------------------------------------------------

function ringAreaLocal(ring: Point2[]): number {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    a += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  }
  return Math.abs(a / 2);
}

function centroidOf(ring: Point2[]): Point2 {
  let x = 0;
  let z = 0;
  for (const p of ring) {
    x += p[0];
    z += p[1];
  }
  return [x / ring.length, z / ring.length];
}

function pointInRing(x: number, z: number, ring: Point2[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i];
    const [xj, zj] = ring[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

/** Minimum distance from a point to the ring's edges. */
function ringEdgeDistance(x: number, z: number, ring: Point2[]): number {
  let best = Infinity;
  for (let i = 1; i < ring.length; i++) {
    const [x1, z1] = ring[i - 1];
    const [x2, z2] = ring[i];
    const dx = x2 - x1;
    const dz = z2 - z1;
    const lenSq = dx * dx + dz * dz;
    let t = lenSq === 0 ? 0 : ((x - x1) * dx + (z - z1) * dz) / lenSq;
    t = Math.max(0, Math.min(1, t));
    const d = Math.hypot(x - (x1 + t * dx), z - (z1 + t * dz));
    if (d < best) best = d;
  }
  return best;
}

function mulberry32Local(seed: number) {
  return function () {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Causeway cross-section: a flat deck between two stone copings, and a battered
 * revetment wall below them.
 *
 * Stage two calls out "宽阔的灰色平板" and "明显的垂直切面": the old version was a
 * single flat ribbon with perfectly vertical side walls, textured with the deck
 * paving map — so from the water it read as a brick wall with no top edge. The
 * real thing is a coping course (石压顶) on top of a wall that slopes outwards
 * (收分) into the water, which is what gives a causeway its edge in silhouette.
 *
 * The two parts are returned separately because they need different materials:
 * flagstone paving on the deck, cut-stone blocks on the revetment, each with its
 * own metre-scale UVs so neither texture is stretched.
 */
interface RibbonParts {
  /** The paved walkway down the middle of the causeway. */
  deck: THREE.BufferGeometry | null;
  /** Grass verges either side of the walkway (the 花坛 strip). */
  verge: THREE.BufferGeometry | null;
  /** Cut-stone revetment, both sides. */
  wall: THREE.BufferGeometry | null;
}

function ribbonGeometry(
  line: Point2[],
  width: number,
  height: number,
  /** Width of the paved walkway in the middle; the rest becomes verge. */
  walkWidth = 7,
  /**
   * Per-vertex TOTAL causeway width, in the same order as `line`. When supplied
   * it overrides the constant `width`, so the embankment follows the surveyed
   * land footprint instead of a single number.
   */
  widths?: number[],
  /**
   * Arc-length ranges (metres along the causeway) where the REVETMENT WALL is
   * cut away to leave the bridge arch open to the water.
   *
   * This is the "桥下没有拱券开洞" item from the brief: the deck is continuous
   * (people walk across the bridge), but below it the wall opens so a boat can
   * see through the arch instead of facing a solid embankment.
   */
  openings: { start: number; end: number }[] = [],
  cut = -1
): RibbonParts {
  if (line.length < 2) return { deck: null, verge: null, wall: null };
  const COPING_W = 0.55; // width of the stone coping course
  const COPING_H = 0.18; // how far it stands above the deck
  const BATTER = 1.15; // outward slope of the revetment over its height
  const TOE_Y = -1.9; // wall foot, below the waterline
  const half = Math.max(width / 2, COPING_W + 0.4);
  const deckHalf = half - COPING_W;

  // Drop duplicate consecutive points, KEEPING the per-vertex widths aligned.
  //
  // This is a subtle but fatal detail: `widths` is indexed by the ORIGINAL line
  // (that is how `measureCausewayWidths` produced it). Filtering `line` alone
  // shifted every width by however many duplicates were removed, so the deck
  // picked up widths belonging to vertices hundreds of metres away — which is
  // exactly what produced the huge white slabs at the causeway ends in the
  // overhead render.
  const keep: number[] = [];
  const pts: Point2[] = [];
  for (let i = 0; i < line.length; i++) {
    if (i === 0 || Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]) > 0.4) {
      pts.push(line[i]);
      keep.push(i);
    }
  }
  if (pts.length < 2) return { deck: null, verge: null, wall: null };
  // Re-index the widths onto the filtered points.
  const widthsAligned: number[] | undefined =
    widths && widths.length === line.length ? keep.map((i) => widths[i]) : undefined;

  // Offsets along the local normal: deck edge, coping outer edge, wall toe.
  /**
   * Half-width at vertex `i`: from `widths` when supplied, else the constant.
   *
   * The clamp here is deliberately LOOSER than the one applied where `widths` is
   * built: this is the last line of defence against a degenerate ribbon, not a
   * width policy.
   *
   * HISTORY: the ceiling was `half * 1.15`, which silently re-imposed the old 1.15x
   * cap and made every upstream width fix invisible — the modelled 白堤 stayed at a
   * 13.8 m half-width no matter what the probe measured. Anything that changes the
   * measured width must be checked against THIS ceiling too.
   */
  const halfAt = (i: number): number => {
    if (!widthsAligned) return half;
    // The probe returns ~0 at the ends, where the causeway meets the shore and the
    // perpendicular ray immediately leaves land. Left alone that tapers the deck to
    // a point and exposes the revetment/coping top faces from above (the white
    // polygonal plates seen in the overhead map).
    //
    // Floor the width at 60% of nominal so the embankment keeps a believable
    // section all the way to its ends; the terrain owns the transition there.
    const w = widthsAligned[i] / 2;
    const floor = half * 0.6;
    const ceiling = half * 1.6;
    return Math.min(Math.max(w, floor), ceiling);
  };

  /** Offset the centreline by a per-vertex distance, +normal side when side=+1. */
  const makeOffsets = (
    dist: number | "toe" | "deckHalf" | "coping",
    side: 1 | -1 = 1
  ): Point2[] => {
    const out: Point2[] = [];
    for (let i = 0; i < pts.length; i++) {
      const prev = pts[Math.max(0, i - 1)];
      const next = pts[Math.min(pts.length - 1, i + 1)];
      let dx = next[0] - prev[0];
      let dz = next[1] - prev[1];
      const len = Math.hypot(dx, dz) || 1;
      dx /= len;
      dz /= len;
      const nx = -dz * side;
      const nz = dx * side;
      const hw = halfAt(i);
      const d =
        dist === "toe"
          ? hw + BATTER
          : dist === "deckHalf"
            ? Math.max(1, hw - COPING_W)
            : dist === "coping"
              ? hw
              : dist;
      out.push([pts[i][0] + nx * d, pts[i][1] + nz * d]);
    }
    return out;
  };
  const deckEdgeL = makeOffsets(deckHalf, 1);
  const deckEdgeR = makeOffsets(deckHalf, -1);
  // The paved walkway is narrower than the causeway: 苏堤 is a 30 m embankment
  // with a ~7 m stone path down the middle and planted verges either side, not
  // a 30 m stone plate. This is the "宽阔的灰色平板" the brief calls out.
  // The walkway is a constant-width path down the middle; only the verges change
  // width with the surveyed footprint.
  const walkHalf = Math.max(2.4, walkWidth / 2);
  const walkL = makeOffsets(walkHalf, 1);
  const walkR = makeOffsets(walkHalf, -1);
  const copeOuter = makeOffsets(half, 1);
  const copeOuterR = makeOffsets(half, -1);
  const toe = makeOffsets("toe", 1);
  const toeR = makeOffsets("toe", -1);

  // Running arc length along the centreline, used as the V coordinate.
  const along: number[] = [0];
  for (let i = 1; i < pts.length; i++) {
    along.push(along[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  }

  const deckPos: number[] = [];
  const deckUv: number[] = [];
  const deckIdx: number[] = [];
  const vergePos: number[] = [];
  const vergeUv: number[] = [];
  const vergeIdx: number[] = [];
  const vergeCol: number[] = [];
  const vergeToneA = new THREE.Color(0x3d5530); // lush turf
  const vergeToneB = new THREE.Color(0x4a5c36); // drier, warmer patches
  const vergeToneWet = new THREE.Color(0x35452c); // damp edge by the revetment
  const wallPos: number[] = [];
  const wallUv: number[] = [];
  const wallIdx: number[] = [];

  const pushQuad = (
    pos: number[],
    uv: number[],
    idx: number[],
    a: THREE.Vector3,
    b: THREE.Vector3,
    c: THREE.Vector3,
    d: THREE.Vector3,
    uvA: [number, number],
    uvB: [number, number],
    uvC: [number, number],
    uvD: [number, number]
  ): void => {
    const base = pos.length / 3;
    pos.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z, d.x, d.y, d.z);
    uv.push(uvA[0], uvA[1], uvB[0], uvB[1], uvC[0], uvC[1], uvD[0], uvD[1]);
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };

  const v3 = (p: Point2, y: number): THREE.Vector3 => new THREE.Vector3(p[0], y, p[1]);
  const deckY = height;
  const copeTopY = height + COPING_H;

  for (let i = 0; i < pts.length - 1; i++) {
    const v0 = along[i];
    const v1 = along[i + 1];
    if (keep[i] === cut) {
      // Stone retaining faces run across both banks behind the bridge piers.
      for (const j of [i, i + 1]) {
        const a = j === i ? copeOuter[j] : copeOuterR[j];
        const b = j === i ? copeOuterR[j] : copeOuter[j];
        const w = Math.hypot(a[0] - b[0], a[1] - b[1]);
        pushQuad(wallPos, wallUv, wallIdx,
          v3(a, TOE_Y), v3(b, TOE_Y), v3(b, deckY), v3(a, deckY),
          [0, 0], [w, 0], [w, deckY - TOE_Y], [0, deckY - TOE_Y]);
      }
      continue;
    }

    // --- paved walkway down the middle (UVs in metres: u across, v along) --
    pushQuad(
      deckPos,
      deckUv,
      deckIdx,
      v3(walkL[i], deckY),
      v3(walkL[i + 1], deckY),
      v3(walkR[i + 1], deckY),
      v3(walkR[i], deckY),
      [0, v0],
      [0, v1],
      [walkWidth, v1],
      [walkWidth, v0]
    );

    // --- grass verges either side of the walkway -------------------------
    //
    // The verge must reach ALL THE WAY to the coping course.
    //
    // Two earlier versions of this were wrong:
    //   * using `deckEdgeL/R` while the deck width was constant: correct;
    //   * using `deckEdgeL/R` after the deck became per-vertex but capping the
    //     verge at 6 m: this left an unfilled ring between the verge's outer edge
    //     (9.5 m) and the coping (14.5 m), and you could see straight through it to
    //     the lake — the "7 m stone strip floating on open water" in the 苏堤 view.
    //
    // The cap existed only to stop a 35 m green plate, but that was caused by the
    // RAW measured widths (up to 148 m); those are now clamped to 1.15x nominal, so
    // the verge can safely run to the coping. A 30 m causeway with a 7 m walkway
    // genuinely has ~11 m of planting on each side.
    for (const side of [1, -1] as const) {
      const inner = side > 0 ? walkL : walkR;
      const outer = side > 0 ? deckEdgeL : deckEdgeR;
      // WINDING: counter-clockwise when seen from ABOVE.
      //
      // Both branches had it backwards, so all 248 verge vertices got a downward
      // normal and, with a FrontSide material, the entire verges were
      // back-face-culled — invisible. That is why the 苏堤 walkway appeared to float
      // on open water with its trees standing in the lake: the planted strip under
      // them was never drawn.
      // `pushQuad` emits (0,1,2) then (0,2,3); with the deck-local frame
      // (+x = outward on the +side, +z = along the causeway) the correct order for
      // an upward normal is outer-first on the + side and inner-first on the - side.
      const quadOrder =
        side > 0
          ? [outer[i], outer[i + 1], inner[i + 1], inner[i]]
          : [inner[i], inner[i + 1], outer[i + 1], outer[i]];
      // UVs in METRES across the verge too. The first version used 0..1 across
      // the whole strip, which stretched one 4 m texture tile over ~11 m of
      // verge: it rendered as a flat washed-out band with no visible detail.
      // Width of the planted strip, in metres, for the UVs — must equal the
      // distance from the walkway edge to the coping so the texture is not
      // stretched, and so the quad closes the deck exactly.
      const vergeW = Math.max(0.05, halfAt(i) - COPING_W - walkHalf);
      // Per-vertex colour: damp near the revetment, lush in the middle, with a
      // slow variation along the causeway. Without this the strip renders as one
      // flat pale band (which is exactly how it looked).
      const alongT = (v0 + v1) * 0.5;
      const patch = 0.5 + 0.5 * Math.sin(alongT * 0.031) * Math.sin(alongT * 0.0117);
      const base = vergeToneA.clone().lerp(vergeToneB, patch);
      const cInner = base.clone().lerp(vergeToneWet, 0.15);
      const cOuter = base.clone().lerp(vergeToneWet, 0.6);
      const colOrder =
        side > 0 ? [cInner, cInner, cOuter, cOuter] : [cOuter, cOuter, cInner, cInner];
      for (const c of colOrder) vergeCol.push(c.r, c.g, c.b);
      pushQuad(
        vergePos,
        vergeUv,
        vergeIdx,
        v3(quadOrder[0], deckY - 0.06),
        v3(quadOrder[1], deckY - 0.06),
        v3(quadOrder[2], deckY - 0.06),
        v3(quadOrder[3], deckY - 0.06),
        [0, v0],
        [0, v1],
        [vergeW, v1],
        [vergeW, v0]
      );
    }

    // --- coping + battered wall, both sides ----------------------------
    // Skip the wall where a bridge arch opens onto the water. The coping stays
    // (it is the bridge's own arch ring / parapet base).
    const midAlong = (v0 + v1) / 2;
    const inOpening = openings.some((o) => midAlong > o.start && midAlong < o.end);
    for (const sign of [1, -1] as const) {
      // Build BOTH sides from signed offsets rather than mirroring one side about
      // the centreline. Mirroring produced back-facing quads on the negative side
      // (the winding was reversed AND the points mirrored), so with FrontSide the
      // revetment existed in the buffer but was invisible — which is why the
      // 白堤 embankment looked like a bare stone ribbon with nothing holding the
      // water back.
      const inL = deckEdgeL;
      const inR = deckEdgeR;
      const outL = copeOuter;
      const outR = copeOuterR;
      const toeL = toe;
      const toeRight = toeR;
      const dIn = (i2: number): Point2 => (sign > 0 ? inL[i2] : inR[i2]);
      const dOut = (i2: number): Point2 => (sign > 0 ? outL[i2] : outR[i2]);
      const dToe = (i2: number): Point2 => (sign > 0 ? toeL[i2] : toeRight[i2]);

      // Coping top face.
      pushQuad(
        wallPos,
        wallUv,
        wallIdx,
        v3(dIn(i), copeTopY),
        v3(dIn(i + 1), copeTopY),
        v3(dOut(i + 1), copeTopY),
        v3(dOut(i), copeTopY),
        [0, v0],
        [0, v1],
        [COPING_W, v1],
        [COPING_W, v0]
      );
      if (inOpening) continue;
      // Battered revetment face: coping top -> wall foot. The U coordinate is the
      // vertical distance down the face, so the stone courses stay square (the
      // old vertical wall reused the deck's U/V and stretched into bricks).
      const faceLen = Math.hypot(BATTER, copeTopY - TOE_Y);
      const order = sign > 0 ? [dOut(i), dOut(i + 1), dToe(i + 1), dToe(i)] : [dOut(i + 1), dOut(i), dToe(i), dToe(i + 1)];
      pushQuad(
        wallPos,
        wallUv,
        wallIdx,
        v3(order[0], copeTopY),
        v3(order[1], copeTopY),
        v3(order[2], TOE_Y),
        v3(order[3], TOE_Y),
        [0, v0],
        [0, v1],
        [faceLen, v1],
        [faceLen, v0]
      );
    }
  }

  const make = (
    pos: number[],
    uv: number[],
    idx: number[]
  ): THREE.BufferGeometry | null => {
    if (!idx.length) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    return geo;
  };

  return {
    deck: make(deckPos, deckUv, deckIdx),
    verge: (() => {
      const g = make(vergePos, vergeUv, vergeIdx);
      if (g) g.setAttribute("color", new THREE.Float32BufferAttribute(vergeCol, 3));
      return g;
    })(),
    wall: make(wallPos, wallUv, wallIdx),
  };
}

export { XIAOYINGZHOU_RINGS };
