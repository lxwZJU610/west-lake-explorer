/**
 * Vegetation placement engine.
 *
 * Everything here is deterministic: one seeded PRNG drives every sampling
 * decision, so the forest is byte-identical on every reload (important for
 * screenshots, GLB export and any future diffing of the scene).
 *
 * Coordinate frame (shared with the rest of the project):
 *   +X = east, +Z = south, +Y = up, 1 unit = 1 metre, Y = 0 is lake level.
 *
 * This module also owns the GROUND SAMPLER. That is deliberately not
 * `terrain.heightAt()`: the terrain mesh is a ~42 m grid, so the rendered
 * surface between grid vertices is a linear interpolation of heights that only
 * the MESH knows. `heightAt()` evaluates the analytic height field instead, so
 * on a curved hillside the two disagree by up to a metre and trees placed with
 * it float or sink. The sampler below reads the actual vertex heights off the
 * terrain meshes and interpolates exactly like the GPU does, so a trunk base is
 * always on the surface you can see. Islands need the same treatment for a
 * bigger reason: their ground is a separate domed mesh (up to 12 m above the
 * lake at 孤山), and the analytic field knows nothing about it.
 */
import * as THREE from "three";
import { bankY, islandWater } from "../terrain/Xiaoyingzhou";
import { POIS } from "../config/pois";
import { LAKE_SHORELINE, LINEAR_FEATURES } from "../data/geodata.generated";
import { distToPolylines } from "../core/geo";
import { isNearWater } from "../core/waterTest";
import type { Point2 } from "../core/types";
import type { TerrainResult } from "../terrain/Terrain";

// ---------------------------------------------------------------------------
// Deterministic PRNG
// ---------------------------------------------------------------------------

/** mulberry32 — small, fast, well-distributed, fully reproducible. */
export function makeRng(seed: number) {
  let s = seed >>> 0;
  function next(): number {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  // Branch from this exact state and reserve a stable interval in the parent.
  next.fork = (draws: number): (() => number) => {
    const start = s;
    s = (s + Math.imul(draws, 0x6d2b79f5)) | 0;
    return makeRng(start);
  };
  return next;
}

// ---------------------------------------------------------------------------
// Coherent noise
// ---------------------------------------------------------------------------

/** Smooth 2D value noise in 0..1, deterministic for a given seed. */
export function valueNoise2(x: number, z: number, seed: number): number {
  const hash = (ix: number, iz: number): number => {
    let h = Math.sin(ix * 127.1 + iz * 311.7 + seed * 0.731) * 43758.5453;
    h -= Math.floor(h);
    return h;
  };
  const xi = Math.floor(x);
  const zi = Math.floor(z);
  const xf = x - xi;
  const zf = z - zi;
  const u = xf * xf * (3 - 2 * xf);
  const v = zf * zf * (3 - 2 * zf);
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  return lerp(
    lerp(hash(xi, zi), hash(xi + 1, zi), u),
    lerp(hash(xi, zi + 1), hash(xi + 1, zi + 1), u),
    v
  );
}

/**
 * Fractal value noise in 0..1.
 *
 * This is what turns a uniform scatter into woodland: sampling a point cloud on
 * a noise field and keeping only the points above a threshold produces groves,
 * clearings and thinning edges — the density variation the hill forest was
 * missing (it was a uniform sprinkle and read as repetition).
 */
export function fbm2(x: number, z: number, octaves = 3, seed = 1): number {
  let amp = 0.5;
  let freq = 1;
  let sum = 0;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum += amp * valueNoise2(x * freq, z * freq, seed + o * 97);
    norm += amp;
    amp *= 0.5;
    freq *= 2.07;
  }
  return sum / norm;
}

// ---------------------------------------------------------------------------
// Small numeric helpers
// ---------------------------------------------------------------------------

export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

/**
 * Distance from (x,z) to the lake shoreline ring, in metres.
 * Used to bias vegetation density near the bank and to keep the shore
 * reading as a gradation rather than a hard edge.
 */
export function shoreDistance(x: number, z: number, ring: Point2[]): number {
  let best = Infinity;
  for (let i = 1; i < ring.length; i++) {
    const [x1, z1] = ring[i - 1];
    const [x2, z2] = ring[i];
    const dx = x2 - x1;
    const dz = z2 - z1;
    const lenSq = dx * dx + dz * dz;
    let t = lenSq === 0 ? 0 : ((x - x1) * dx + (z - z1) * dz) / lenSq;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const d = Math.hypot(x - (x1 + t * dx), z - (z1 + t * dz));
    if (d < best) best = d;
  }
  return best;
}

/**
 * Distance from (x,z) to the nearest causeway / bridge centreline.
 * Trees inside this band would sit on the paved deck, so placement rejects
 * anything closer than the half-width of the deck plus a small margin.
 */
export function causewayDistance(x: number, z: number, lines: Point2[][]): number {
  return distToPolylines(x, z, lines);
}

/**
 * One point on or near the real shoreline, sampled by walking the actual OSM
 * ring rather than by throwing darts at the lake's bounding box.
 *
 * WHY THIS EXISTS: reeds and bank willows must be a THIN band at the water's
 * edge. The old code sampled the whole basin bounding box and kept points within
 * 16 m of the bank, which almost never happened — the reed budget was 900 and
 * only 53 instances were ever placed, so the entire reed layer was effectively
 * missing. Sampling along the ring gives a guaranteed-edge distribution.
 *
 * @param offset metres inland (positive) / into the water (negative)
 */
export function sampleShoreline(
  ring: Point2[],
  rng: () => number,
  offset: number
): { x: number; z: number; nx: number; nz: number } {
  const n = ring.length;
  // Pick a segment uniformly; the ring's segments are similar in length.
  const i = Math.floor(rng() * (n - 1));
  const [x1, z1] = ring[i];
  const [x2, z2] = ring[i + 1];
  const t = rng();
  const px = x1 + (x2 - x1) * t;
  const pz = z1 + (z2 - z1) * t;
  const dx = x2 - x1;
  const dz = z2 - z1;
  const len = Math.hypot(dx, dz) || 1;
  // Left normal of the segment in XZ.
  let nx = -dz / len;
  let nz = dx / len;
  // The ring winding is not guaranteed, so pick the side that is actually land.
  if (isNearWater(px + nx * offset, pz + nz * offset, 1)) {
    nx = -nx;
    nz = -nz;
  }
  void LAKE_SHORELINE;
  return { x: px + nx * offset, z: pz + nz * offset, nx, nz };
}

// ---------------------------------------------------------------------------
// The placement oracle shared by every layer
// ---------------------------------------------------------------------------

/** POI ids whose surroundings must stay clear of trees. */
const POI_CLEARANCE_RADIUS: Record<string, number> = {
  leifeng: 42,
  baochuta: 34,
  duanqiao: 20,
  huxinting: 24,
  santanyinyue: 30,
  gushan: 18,
  pinghuqiuyue: 26,
  quyuanfenghe: 22,
  huagangguanyu: 22,
  liulangwenying: 20,
  nanpingwanzhong: 26,
  shuangfengchayun: 20,
  sudi: 0,
};

/** Causeway polylines collected once — used for the "not on the deck" test. */
const CAUSEWAY_LINES: Point2[][] = [
  ...(LINEAR_FEATURES["sudi"] ?? []),
  ...(LINEAR_FEATURES["baidi"] ?? []),
  ...(LINEAR_FEATURES["gushanRoad"] ?? []),
  ...(LINEAR_FEATURES["duanqiao"] ?? []),
  ...(LINEAR_FEATURES["xilingqiao"] ?? []),
  ...(LINEAR_FEATURES["jindaiqiao"] ?? []),
  ...(LINEAR_FEATURES["kuahongqiao"] ?? []),
  ...(LINEAR_FEATURES["yadiqiao"] ?? []),
  ...(LINEAR_FEATURES["wangshanqiao"] ?? []),
  ...(LINEAR_FEATURES["suolanqiao"] ?? []),
  ...(LINEAR_FEATURES["yingboqiao"] ?? []),
];

/** Bridge centreline headings, used to fan tree rows away from a span. */
export const BRIDGE_LINES: Record<string, Point2[][]> = {
  duanqiao: LINEAR_FEATURES["duanqiao"] ?? [],
  kuahongqiao: LINEAR_FEATURES["kuahongqiao"] ?? [],
  yadiqiao: LINEAR_FEATURES["yadiqiao"] ?? [],
  wangshanqiao: LINEAR_FEATURES["wangshanqiao"] ?? [],
  suolanqiao: LINEAR_FEATURES["suolanqiao"] ?? [],
  yingboqiao: LINEAR_FEATURES["yingboqiao"] ?? [],
  xilingqiao: LINEAR_FEATURES["xilingqiao"] ?? [],
  jindaiqiao: LINEAR_FEATURES["jindaiqiao"] ?? [],
};

/** Radius in which buildings are assumed to occupy ground, metres. */
const BUILDING_CLEARANCES: { x: number; z: number; r: number }[] = POIS.map((p) => ({
  x: p.position.x,
  z: p.position.z,
  r: POI_CLEARANCE_RADIUS[p.id] ?? 20,
})).filter((c) => c.r > 0);

/**
 * The authoritative "may I plant here?" test.
 *
 * Rejects, in order of cost:
 *   1. water (the real OSM lake polygon, including islands as land),
 *   2. positions inside a paved causeway/bridge deck,
 *   3. positions inside a landmark clearance disc.
 */
export function isPlantable(
  terrain: TerrainResult,
  x: number,
  z: number,
  opts?: {
    minCausewayClearance?: number;
    minBuildingClearance?: number;
    /**
     * How far inland the point must be from the waterline, metres.
     * Ground cover and shrubs need a real margin so they never stand in the
     * lake; willows sit closer because they legitimately overhang the bank.
     */
    minWaterClearance?: number;
  }
): boolean {
  // --- Water test ---------------------------------------------------------
  // IMPORTANT: this deliberately does NOT use `terrain.isWaterAt()`.
  // The terrain height field is a coarse grid (tens of metres per cell), so
  // near the shore it reports a zig-zag band of "land" that is really water.
  // `isNearWater` tests the REAL surveyed OSM polygon with no grid quantisation,
  // which is the only correct source of truth here.
  const waterMargin = opts?.minWaterClearance ?? 3;
  if (isNearWater(x, z, waterMargin)) return false;

  // Belt-and-braces: the terrain must also agree the point is above the
  // waterline, which additionally rejects spots inside the lake bed where the
  // polygon says land but the ground is below Y = 0.
  if (terrain.heightAt(x, z) < 0.25) return false;

  const causewayPad = opts?.minCausewayClearance ?? 2.5;
  if (CAUSEWAY_LINES.length > 0 && causewayDistance(x, z, CAUSEWAY_LINES) < causewayPad) {
    return false;
  }

  const buildingPad = opts?.minBuildingClearance ?? 0;
  for (const c of BUILDING_CLEARANCES) {
    const r = c.r + buildingPad;
    const dx = x - c.x;
    const dz = z - c.z;
    if (dx * dx + dz * dz < r * r) return false;
  }
  return true;
}

/**
 * Distance from (x,z) to the closest building clearance disc, expressed as a
 * signed margin: >0 means outside every disc.
 */
export function buildingMargin(x: number, z: number): number {
  let best = Infinity;
  for (const c of BUILDING_CLEARANCES) {
    const m = Math.hypot(x - c.x, z - c.z) - c.r;
    if (m < best) best = m;
  }
  return best;
}

/** Lake bounding box, used to reason about "inside the basin" vs "the hills". */
export const LAKE_BOUNDS = (() => {
  const ring = LAKE_SHORELINE.outer[0] ?? [];
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const [x, z] of ring) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  const centerX = (minX + maxX) / 2;
  const centerZ = (minZ + maxZ) / 2;
  return {
    minX,
    maxX,
    minZ,
    maxZ,
    centerX,
    centerZ,
    radius: Math.max(maxX - minX, maxZ - minZ) / 2,
  };
})();

/** Distance from the lake centre; drives the near-shore / hill split. */
export const centreDistance = (x: number, z: number): number =>
  Math.hypot(x - LAKE_BOUNDS.centerX, z - LAKE_BOUNDS.centerZ);

// ---------------------------------------------------------------------------
// Ground sampler — the height of the surface the player actually sees
// ---------------------------------------------------------------------------

/** A regular grid of heights read off a rendered terrain mesh. */
interface GridHeight {
  x0: number;
  z0: number;
  cellX: number;
  cellZ: number;
  nx: number;
  nz: number;
  heights: Float32Array;
  faces?: Uint8Array;
  /** Optional local offset: for island meshes, positions are mesh-local. */
  offsetX: number;
  offsetZ: number;
}

function gridFromMesh(mesh: THREE.Mesh): GridHeight | null {
  const geo = mesh.geometry as THREE.PlaneGeometry;
  const params = geo.parameters as
    | { width: number; height: number; widthSegments: number; heightSegments: number }
    | undefined;
  const posAttr = geo.getAttribute("position") as THREE.BufferAttribute | undefined;
  if (!params || !posAttr) return null;
  const nx = params.widthSegments + 1;
  const nz = params.heightSegments + 1;
  const heights = new Float32Array(posAttr.count);
  for (let i = 0; i < posAttr.count; i++) heights[i] = posAttr.getY(i);
  const x0 = posAttr.getX(0);
  const z0 = posAttr.getZ(0);
  const x1 = posAttr.getX(1);
  const zNext = posAttr.getZ(nx);
  const cellX = x1 - x0;
  const cellZ = zNext - z0;
  if (!Number.isFinite(cellX) || !Number.isFinite(cellZ) || cellX === 0 || cellZ === 0) return null;
  return {
    x0,
    z0,
    cellX,
    cellZ,
    nx,
    nz,
    heights,
    offsetX: mesh.position.x,
    offsetZ: mesh.position.z,
  };
}

function sampleGrid(g: GridHeight, worldX: number, worldZ: number, minCorner: number, triangular = false): number {
  const x = worldX - g.offsetX;
  const z = worldZ - g.offsetZ;
  const fi = (x - g.x0) / g.cellX;
  const fj = (z - g.z0) / g.cellZ;
  if (fi < 0 || fj < 0 || fi > g.nx - 1 || fj > g.nz - 1) return NaN;
  const i0 = Math.min(g.nx - 2, Math.max(0, Math.floor(fi)));
  const j0 = Math.min(g.nz - 2, Math.max(0, Math.floor(fj)));
  const tx = fi - i0;
  const tz = fj - j0;
  if (g.faces && !(g.faces[j0 * g.nx + i0] & (tx + tz <= 1 ? 1 : 2))) return NaN;
  const h00 = g.heights[j0 * g.nx + i0];
  const h10 = g.heights[j0 * g.nx + i0 + 1];
  const h01 = g.heights[(j0 + 1) * g.nx + i0];
  const h11 = g.heights[(j0 + 1) * g.nx + i0 + 1];
  // GUARD: never interpolate across a cut-out triangle. The terrain deletes every
  // triangle that touches water (and the ones under a causeway), so a grid cell
  // straddling the bank has one corner in the lake bed at -6 m. Bilinearly
  // interpolating that would invent a surface that does not exist — and a tree
  // placed on it hangs in mid-air above the shore. A cell with any implausible
  // corner is reported as "no data" so the caller can fall back.
  if (h00 < minCorner || h10 < minCorner || h01 < minCorner || h11 < minCorner) return NaN;
  // Road edges follow the same diagonal as the PlaneGeometry triangles.
  if (triangular) return tx + tz <= 1
    ? h00 + tx * (h10 - h00) + tz * (h01 - h00)
    : h11 + (1 - tx) * (h01 - h11) + (1 - tz) * (h10 - h11);
  const a = h00 + (h10 - h00) * tx;
  const b = h01 + (h11 - h01) * tx;
  return a + (b - a) * tz;
}

// The distant relief overlaps the detailed basin on some ridges. Plant on
// whichever triangle is visible, respecting the holes cut out around the lake.
function hillSurface(group: THREE.Group) {
  const mesh = group.getObjectByName("distant-hills");
  const grid = mesh instanceof THREE.Mesh ? gridFromMesh(mesh) : null;
  if (grid && mesh instanceof THREE.Mesh && mesh.geometry.index) {
    const index = mesh.geometry.index;
    const faces = new Uint8Array(grid.heights.length);
    grid.faces = faces;
    for (let i = 0; i < index.count; i += 3) {
      const a = index.getX(i), b = index.getX(i + 1), c = index.getX(i + 2);
      const lo = Math.min(a, b, c);
      // In a regular plane the upper triangle contains the two top-row vertices.
      if (a === lo + 1 || b === lo + 1 || c === lo + 1) faces[lo] |= 1;
      else faces[lo - 1] |= 2;
    }
  }
  return (x: number, z: number, basin: number) => {
    const shell = grid ? sampleGrid(grid, x, z, -Infinity, true) : NaN;
    return shell > basin ? shell : basin;
  };
}

export function landmarkSurface(group: THREE.Group) {
  const mesh = group.getObjectByName("basin");
  const basin = mesh instanceof THREE.Mesh ? gridFromMesh(mesh) : null;
  const surface = hillSurface(group);
  // Mass planting already supplies the exact height from its basin triangle.
  return (x: number, z: number, basinY?: number) => {
    const h = basinY ?? (basin ? sampleGrid(basin, x, z, 0.3, true) : NaN);
    return surface(x, z, h);
  };
}

export interface GroundSampler {
  /** Height of the visible ground surface at (x, z), metres. */
  heightAt: (x: number, z: number) => number;
  /** Height of the island top surface, or NaN when (x,z) is not on an island. */
  islandHeightAt: (x: number, z: number) => number;
}

/**
 * Build a sampler over the rendered terrain: the basin grid for the mainland,
 * plus each island's domed top mesh. Falls back to the analytic `heightAt` when
 * a point falls outside every decoded mesh.
 */
export function buildGroundSampler(terrain: TerrainResult, triangular = false): GroundSampler {
  let shell: GridHeight | null = null;
  let basin: GridHeight | null = null;
  const islands: GridHeight[] = [];
  terrain.group.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    if (mesh.name === "basin") basin = gridFromMesh(mesh);
    else if (triangular && mesh.name === "distant-hills") shell = gridFromMesh(mesh);
    else if (mesh.name.startsWith("island-top-")) {
      const g = gridFromMesh(mesh);
      if (g) islands.push(g);
    }
  });

  const islandHeightAt = (x: number, z: number): number => {
    const pool = islandWater(x,z);
    if (pool !== undefined) return pool ? NaN : bankY;
    for (const g of islands) {
      const h = sampleGrid(g, x, z, 0.25);
      // Island rims are deliberately tucked below the waterline; treat that as
      // "not island ground" so the caller falls through to the lake rules.
      if (Number.isFinite(h) && h > 0.3) return h;
    }
    return NaN;
  };

  return {
    heightAt: (x: number, z: number): number => {
      const island = islandHeightAt(x, z);
      if (Number.isFinite(island)) return island;
      if (basin) {
        const h = sampleGrid(basin, x, z, 0.3, triangular);
        if (Number.isFinite(h) && h > 0.3) return h;
      }
      if (shell) {
        const h = sampleGrid(shell, x, z, -Infinity, true);
        if (Number.isFinite(h)) return h;
      }
      return terrain.heightAt(x, z);
    },
    islandHeightAt,
  };
}

export { CAUSEWAY_LINES, BUILDING_CLEARANCES };
