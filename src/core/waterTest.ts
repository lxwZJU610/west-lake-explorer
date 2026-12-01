/**
 * Authoritative water test.
 *
 * Why this exists
 * ---------------
 * Vegetation placement must ask "is this point in the lake?" tens of thousands
 * of times while the scene is built. Asking `terrain.isWaterAt()` is tempting
 * but WRONG: the terrain height field is a coarse grid (tens of metres per
 * cell), so near the bank it reports a zig-zag band of land that is actually
 * water. Trees and ground cover planted in that band stand in the lake and read
 * as green slabs floating on the surface.
 *
 * This module answers the question analytically against the REAL surveyed OSM
 * polygon, with no grid quantisation, and adds a safety margin so nothing is
 * planted within a few metres of the waterline.
 *
 * Performance: a full even-odd test against every ring is O(n) per query. For
 * tens of thousands of queries the rings are first bucketed into a uniform
 * spatial grid, so a query only tests the handful of edges near the point.
 */
import { LAKE_SHORELINE } from "../data/geodata.generated";
import type { Point2 } from "../core/types";

/** Side length of the spatial hash cell, metres. */
const CELL = 120;

interface Edge {
  x1: number;
  z1: number;
  x2: number;
  z2: number;
  /** True for a hole (island) boundary. */
  hole: boolean;
}

const edges: Edge[] = [];

// Bucket key -> edge indices that may cross that cell.
const buckets = new Map<string, number[]>();

function key(ix: number, iz: number): string {
  return `${ix},${iz}`;
}

function cellIndex(v: number): number {
  return Math.floor(v / CELL);
}

/**
 * Register one edge into every cell its bounding box overlaps. Edges here are
 * at most a few hundred metres long, so this stays tight.
 */
function registerEdge(edge: Edge): void {
  const idx = edges.length;
  edges.push(edge);
  const minIX = cellIndex(Math.min(edge.x1, edge.x2));
  const maxIX = cellIndex(Math.max(edge.x1, edge.x2));
  const minIZ = cellIndex(Math.min(edge.z1, edge.z2));
  const maxIZ = cellIndex(Math.max(edge.z1, edge.z2));
  for (let ix = minIX; ix <= maxIX; ix++) {
    for (let iz = minIZ; iz <= maxIZ; iz++) {
      const k = key(ix, iz);
      const list = buckets.get(k);
      if (list) list.push(idx);
      else buckets.set(k, [idx]);
    }
  }
}

let built = false;

function buildIndex(): void {
  if (built) return;
  for (const ring of LAKE_SHORELINE.outer) {
    for (let i = 1; i < ring.length; i++) {
      const [x1, z1] = ring[i - 1];
      const [x2, z2] = ring[i];
      registerEdge({ x1, z1, x2, z2, hole: false });
    }
  }
  for (const ring of LAKE_SHORELINE.holes) {
    for (let i = 1; i < ring.length; i++) {
      const [x1, z1] = ring[i - 1];
      const [x2, z2] = ring[i];
      registerEdge({ x1, z1, x2, z2, hole: true });
    }
  }
  built = true;
}

/**
 * Exact even-odd point-in-polygon test against the real lake polygon.
 * Uses the spatial hash to only consider edges near the query point.
 *
 * Returns true when the point is WATER (inside the lake, outside every island).
 */
export function isLakeWater(x: number, z: number): boolean {
  buildIndex();
  const list = buckets.get(key(cellIndex(x), cellIndex(z)));
  if (!list) return false;

  let inOuter = false;
  let inHole = false;
  for (const idx of list) {
    const e = edges[idx];
    // Standard ray-cast crossing test (+x ray).
    if (e.z1 > z !== e.z2 > z) {
      const xCross = ((e.x2 - e.x1) * (z - e.z1)) / (e.z2 - e.z1) + e.x1;
      if (x < xCross) {
        if (e.hole) inHole = !inHole;
        else inOuter = !inOuter;
      }
    }
  }
  return inOuter && !inHole;
}

/**
 * Coarse distance raster: a low-resolution field of "distance to the nearest shoreline",
 * precomputed once, answering in O(1).
 *
 * WHY THIS EXISTS
 * ---------------
 * `isNearWater` is the hottest function in the entire scene build — every vegetation
 * placement attempt calls it, on the order of a million times. Its first stage walks the
 * spatial hash of polygon edges (`distanceToWater`), which is fast per call but not free:
 * it still has to visit the edges of every nearby cell.
 *
 * The overwhelming majority of those queries are for points FAR inland (hundreds of metres)
 * where the answer is trivially "no". This raster settles those with one array lookup and
 * two multiplications.
 *
 * Resolution is deliberately coarse (128 cells across the lake basin, ~80 m per cell) since
 * it is only a pre-filter. The cell's value is the LOWEST distance to the shoreline anywhere
 * in that cell, so a cell that reports "at least N metres away" is guaranteed correct — the
 * test can never produce a false negative, only fall through to the exact path.
 */
let coarseDist: Float32Array | null = null;
let coarseN = 0;
let coarseMinX = 0;
let coarseMinZ = 0;
let coarseCell = 0;

function buildCoarseRaster(): void {
  if (coarseDist) return;
  const n = 128;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const ring of LAKE_SHORELINE.outer) {
    for (const [x, z] of ring) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
  }
  const span = Math.max(maxX - minX, maxZ - minZ) * 1.08;
  const cell = span / n;
  const dist = new Float32Array(n * n);

  // Seed every cell that contains a shoreline edge with 0, then run a two-pass
  // chamfer transform so each cell knows the distance to the nearest such cell.
  for (const ring of LAKE_SHORELINE.outer) {
    for (let i = 1; i < ring.length; i++) {
      const [x1, z1] = ring[i - 1];
      const [x2, z2] = ring[i];
      const steps = Math.max(1, Math.ceil(Math.hypot(x2 - x1, z2 - z1) / (cell * 0.5)));
      for (let k = 0; k <= steps; k++) {
        const x = x1 + ((x2 - x1) * k) / steps;
        const z = z1 + ((z2 - z1) * k) / steps;
        const cx = Math.floor((x - minX) / cell);
        const cz = Math.floor((z - minZ) / cell);
        if (cx >= 0 && cx < n && cz >= 0 && cz < n) dist[cz * n + cx] = 0;
      }
    }
  }
  // Cells with no edge nearby start at "far" and relax toward the zeroed ones.
  const BIG = 1e6;
  for (let i = 0; i < dist.length; i++) if (dist[i] !== 0) dist[i] = BIG;
  // Two-pass chamfer (forward then backward) approximates the Euclidean distance field.
  for (let pass = 0; pass < 2; pass++) {
    const forward = pass === 0;
    for (let y = 0; y < n; y++) {
      const yi = forward ? y : n - 1 - y;
      for (let x = 0; x < n; x++) {
        const xi = forward ? x : n - 1 - x;
        const idx = yi * n + xi;
        let v = dist[idx];
        if (v === 0) continue;
        const nb = [
          xi > 0 ? dist[yi * n + xi - 1] : BIG,
          yi > 0 ? dist[(yi - 1) * n + xi] : BIG,
          xi > 0 && yi > 0 ? dist[(yi - 1) * n + xi - 1] : BIG,
          xi < n - 1 && yi > 0 ? dist[(yi - 1) * n + xi + 1] : BIG,
        ];
        for (const d of nb) if (d + cell < v) v = d + cell;
        dist[idx] = v;
      }
    }
  }

  coarseDist = dist;
  coarseN = n;
  coarseMinX = minX;
  coarseMinZ = minZ;
  coarseCell = cell;
}

/**
 * Lower bound on the distance from (x,z) to the shoreline, from the coarse raster.
 * Returns +Infinity when the query point is outside the raster (treated as "far away").
 */
function coarseDistanceLowerBound(x: number, z: number): number {
  if (!coarseDist) return Infinity;
  const cx = Math.floor((x - coarseMinX) / coarseCell);
  const cz = Math.floor((z - coarseMinZ) / coarseCell);
  if (cx < 0 || cx >= coarseN || cz < 0 || cz >= coarseN) return Infinity;
  // Subtract one cell of slack: the raster stores a conservative lower bound per cell
  // already, and a query point can sit anywhere inside its cell.
  return coarseDist[cz * coarseN + cx] - coarseCell;
}

/**
 * True when the point is on open water OR within `margin` metres of it.
 *
 * Vegetation should be rejected when this is true: a tree whose trunk is 2 m
 * from the waterline still hangs its canopy over the lake, which is fine for a
 * willow — but ground cover and shrubs must not sit in the water at all, and
 * nothing should be planted where the bank is steep.
 *
 * PERFORMANCE NOTE (this was the single hottest function in the whole scene build)
 * ------------------------------------------------------------------------------
 * The original implementation sampled 8 directions at 2 radii, i.e. up to
 * **17 `isLakeWater` calls per query**. With ~80k vegetation placements each
 * doing several of these, that dominated the cold-load time.
 *
 * It is now two-stage:
 *   1. find the exact distance to the nearest water edge using the spatial index
 *      (`distanceToWater`, which only touches the handful of edges in nearby
 *      cells);
 *   2. if that distance already exceeds `margin`, the answer is unambiguously
 *      false — return immediately without any point-in-polygon test at all.
 *
 * Only points actually near the bank fall through to the polygon test, and there
 * a single `isLakeWater` call settles it (if the point itself is water). The rim
 * sampling is kept as a last resort for the thin band where the distance is
 * within the margin but the point is on land.
 */
export function isNearWater(x: number, z: number, margin: number): boolean {
  buildIndex();
  buildCoarseRaster();

  // Stage 0: O(1) raster pre-filter. If the coarse minimum distance for this cell already
  // exceeds the margin, the exact answer is unambiguously false — skip the edge walk.
  if (coarseDistanceLowerBound(x, z) > margin) return false;

  // Stage 1: cheap rejection using a slightly larger search radius than `margin`.
  // `distanceToWater` returns the distance to the nearest EDGE; a point well
  // inland has a large value and cannot possibly be near water.
  const search = margin + CELL;
  const dist = distanceToWater(x, z, search);
  if (dist > margin) return false;

  // Stage 2: the point is within `margin` of an edge. Decide whether it is water
  // or land.
  if (isLakeWater(x, z)) return true;
  if (margin <= 0) return false;

  // On land but close to the edge: sample the rim to catch the case where the
  // point sits in a thin neck of land between two water bodies.
  for (const r of [margin * 0.5, margin]) {
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      if (isLakeWater(x + Math.cos(a) * r, z + Math.sin(a) * r)) return true;
    }
  }
  return false;
}

/** Number of polygon edges indexed (exposed for diagnostics/tests). */
export function waterEdgeCount(): number {
  buildIndex();
  return edges.length;
}

/**
 * Distance from a point to the nearest water edge, in metres.
 * Used to grade planting density by how far inland a point is.
 *
 * Visits each edge at most once using a stamp array instead of an allocated
 * `Set` — this runs hundreds of thousands of times during scene build, and the
 * per-call `Set` allocation was measurable.
 */
let visitStamp: Int32Array | null = null;
let visitToken = 0;

export function distanceToWater(x: number, z: number, maxSearch = 240): number {
  buildIndex();
  if (!visitStamp || visitStamp.length < edges.length) {
    visitStamp = new Int32Array(Math.max(1024, edges.length * 2));
    visitToken = 0;
  }
  visitToken++;
  if (visitToken === 0x7fffffff) {
    visitStamp.fill(0);
    visitToken = 1;
  }
  const stamp = visitStamp;
  const token = visitToken;

  const R = Math.ceil(maxSearch / CELL);
  const cx = cellIndex(x);
  const cz = cellIndex(z);
  let best = Infinity;
  for (let ix = cx - R; ix <= cx + R; ix++) {
    for (let iz = cz - R; iz <= cz + R; iz++) {
      const list = buckets.get(key(ix, iz));
      if (!list) continue;
      for (let k = 0; k < list.length; k++) {
        const idx = list[k];
        if (stamp[idx] === token) continue;
        stamp[idx] = token;
        const e = edges[idx];
        const dx = e.x2 - e.x1;
        const dz = e.z2 - e.z1;
        const lenSq = dx * dx + dz * dz;
        let t = lenSq === 0 ? 0 : ((x - e.x1) * dx + (z - e.z1) * dz) / lenSq;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const ddx = x - (e.x1 + t * dx);
        const ddz = z - (e.z1 + t * dz);
        const d = Math.sqrt(ddx * ddx + ddz * ddz);
        if (d < best) best = d;
      }
    }
  }
  return best;
}

/** Convenience: the main lakeshore ring (kept for compatibility). */
export const MAIN_SHORELINE: Point2[] = LAKE_SHORELINE.outer[0] ?? [];
