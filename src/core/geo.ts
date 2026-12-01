/**
 * Geographic helpers: WGS84 <-> local scene metres.
 *
 * The scene does NOT use latitude/longitude as 3D coordinates. Everything is
 * projected into a local East-North-Up metre frame anchored at the visual
 * centre of West Lake, which keeps magnitudes small (good for GPU precision)
 * and makes 1 world unit == 1 metre.
 *
 * Projection maths (equirectangular / local tangent plane):
 *   x = (lon - lon0) * (111412.84 * cos(lat0))     // metres east
 *   z = -(lat - lat0) * 111132.92                  // metres SOUTH (screen depth)
 *   y = elevation in metres above lake level
 *
 * Over the West Lake basin (~6.5 km across) this approximates true distance to
 * well under 0.1%, so scene distances read as real metres.
 *
 * Source of the constants: standard WGS84 meridional/prime-vertical arc-length
 * series evaluated at the scene origin latitude.
 */
import { GEO_ORIGIN, M_PER_DEG_LAT, M_PER_DEG_LON } from "../data/geodata.generated";
import type { Point2, Vec3Like } from "./types";

export { GEO_ORIGIN, M_PER_DEG_LAT, M_PER_DEG_LON };

/** Convert a WGS84 coordinate to local scene metres. Returns [x, z]. */
export function toLocal(lat: number, lon: number): Point2 {
  const x = (lon - GEO_ORIGIN.lon) * M_PER_DEG_LON;
  const z = -(lat - GEO_ORIGIN.lat) * M_PER_DEG_LAT;
  return [x, z];
}

/** Convert a local scene point back to WGS84 (for debugging / export metadata). */
export function toWgs84(x: number, z: number): { lat: number; lon: number } {
  return {
    lat: GEO_ORIGIN.lat - z / M_PER_DEG_LAT,
    lon: GEO_ORIGIN.lon + x / M_PER_DEG_LON,
  };
}

/** Convert a WGS84 coordinate plus elevation into a scene Vec3. */
export function toLocal3(lat: number, lon: number, elevation = 0): Vec3Like {
  const [x, z] = toLocal(lat, lon);
  return { x, y: elevation, z };
}

/** Distance in metres between two scene points. */
export function dist2(a: Point2, b: Point2): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

/** Shoelace area of a ring in m² (absolute value). */
export function ringArea(ring: Point2[]): number {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    a += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  }
  return Math.abs(a / 2);
}

/** Axis-aligned bounds of a set of rings/polylines. */
export function bounds(rings: Point2[][]): {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  centerX: number;
  centerZ: number;
  width: number
  height: number;
} {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const r of rings) {
    for (const [x, z] of r) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
  }
  return {
    minX,
    maxX,
    minZ,
    maxZ,
    centerX: (minX + maxX) / 2,
    centerZ: (minZ + maxZ) / 2,
    width: maxX - minX,
    height: maxZ - minZ,
  };
}

/**
 * Even-odd point-in-polygon test against a set of rings.
 * Used to decide whether a candidate tree/pavilion position is on land.
 */
export function pointInRings(x: number, z: number, rings: Point2[][]): boolean {
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, zi] = ring[i];
      const [xj, zj] = ring[j];
      if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) {
        inside = !inside;
      }
    }
  }
  return inside;
}

/**
 * True when the point lies inside the lake water polygon: inside an outer ring
 * but not inside any island ring (holes).
 */
export function isWater(
  x: number,
  z: number,
  outer: Point2[][],
  holes: Point2[][]
): boolean {
  if (!pointInRings(x, z, outer)) return false;
  return !pointInRings(x, z, holes);
}

/** Shortest distance from a point to a polyline, in metres. */
export function distToPolyline(x: number, z: number, line: Point2[]): number {
  let best = Infinity;
  for (let i = 1; i < line.length; i++) {
    const [x1, z1] = line[i - 1];
    const [x2, z2] = line[i];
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

/** Shortest distance from a point to any of several polylines. */
export function distToPolylines(x: number, z: number, lines: Point2[][]): number {
  let best = Infinity;
  for (const l of lines) {
    const d = distToPolyline(x, z, l);
    if (d < best) best = d;
  }
  return best;
}
