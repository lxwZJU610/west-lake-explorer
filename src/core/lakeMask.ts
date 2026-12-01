/**
 * Rasterised lake mask + shoreline distance field.
 *
 * Why this exists
 * ---------------
 * The water surface and the terrain both need "is this point water?" and "how
 * far is the nearest shoreline?" for **hundreds of thousands** of samples at
 * build time. Calling the exact even-odd polygon test for each sample means
 * walking the whole 1000+ vertex shoreline per call: measured on this scene that
 * alone was ~10 s of the cold-load time (water clipping) plus ~2 s (terrain).
 *
 * This module rasterises the same surveyed polygon ONCE (scanline fill), then
 * answers both questions in O(1) (mask lookup) or O(1) with bilinear smoothing
 * (distance field, built with a two-pass chamfer transform). The polygon is
 * still the single source of truth — this is purely an acceleration structure,
 * and the exact test remains available in `core/geo.ts` for places that need
 * metre-accuracy (POI snapping, audits).
 *
 * Accuracy: a 512² grid over ~3.8 km is ~7.4 m per cell. That is finer than the
 * terrain grid (42 m) and the water grid (12 m), and the shoreline is feathered
 * in the shader, so it does not introduce a visible edge.
 */
import type { Point2 } from "./types";

export interface LakeMask {
  /** Grid resolution (cells per side). */
  n: number;
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
  /** Cell size in metres (square). */
  cell: number;
  /** n*n, 1 = water. */
  inside: Uint8Array;
  /** n*n, distance to the shoreline in metres (0 outside the lake). */
  dist: Float32Array;
  /** Fast water test. */
  insideAt: (x: number, z: number) => boolean;
  /** Bilinearly interpolated distance to the shoreline, metres (0 outside). */
  distanceAt: (x: number, z: number) => number;
}

/**
 * Build the mask from the surveyed lake rings.
 *
 * @param outer water rings (even-odd with `holes`)
 * @param holes island rings
 * @param n grid resolution
 */
export function buildLakeMask(outer: Point2[][], holes: Point2[][], n = 512): LakeMask {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const ring of [...outer, ...holes]) {
    for (const [x, z] of ring) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
  }
  // Small margin so the boundary is never on the grid edge.
  const pad = 20;
  minX -= pad;
  minZ -= pad;
  maxX += pad;
  maxZ += pad;
  const cellX = (maxX - minX) / n;
  const cellZ = (maxZ - minZ) / n;
  const cell = Math.max(cellX, cellZ);

  const inside = new Uint8Array(n * n);
  const rings = [...outer, ...holes];

  // --- scanline fill (even-odd across all rings) --------------------------
  const xs: number[] = [];
  for (let j = 0; j < n; j++) {
    const z = minZ + (j + 0.5) * cellZ;
    xs.length = 0;
    for (const ring of rings) {
      const m = ring.length;
      for (let i = 0, k = m - 1; i < m; k = i++) {
        const zi = ring[i][1];
        const zk = ring[k][1];
        if (zi > z === zk > z) continue;
        const t = (z - zi) / (zk - zi);
        xs.push(ring[i][0] + (ring[k][0] - ring[i][0]) * t);
      }
    }
    if (xs.length < 2) continue;
    xs.sort((a, b) => a - b);
    for (let s = 0; s + 1 < xs.length; s += 2) {
      const xa = xs[s];
      const xb = xs[s + 1];
      let ia = Math.ceil((xa - minX) / cellX - 0.5);
      let ib = Math.floor((xb - minX) / cellX - 0.5);
      if (ia < 0) ia = 0;
      if (ib >= n) ib = n - 1;
      for (let i = ia; i <= ib; i++) inside[j * n + i] = 1;
    }
  }

  // --- chamfer distance transform from the shoreline ---------------------
  //
  // IMPORTANT: this is an UNSIGNED distance to the shoreline, valid on BOTH
  // sides. The terrain needs it on land (how far inland am I?) and the water
  // needs it in the lake (depth proxy). An earlier version seeded only the
  // outside cells with 0, which made every land sample report distance 0 —
  // which flattened the whole terrain to the bank lip (the pagoda ended up
  // standing at y = 0.5 m instead of on 夕照山).
  const BIG = 1e9;
  const dist = new Float32Array(n * n);
  const isBoundary = new Uint8Array(n * n);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const idx = j * n + i;
      const w = inside[idx];
      const edge =
        i === 0 ||
        j === 0 ||
        i === n - 1 ||
        j === n - 1 ||
        inside[idx - 1] !== w ||
        inside[idx + 1] !== w ||
        inside[idx - n] !== w ||
        inside[idx + n] !== w;
      if (edge) isBoundary[idx] = 1;
    }
  }
  for (let i = 0; i < n * n; i++) dist[i] = isBoundary[i] ? 0 : BIG;
  const d1 = 1;
  const d2 = Math.SQRT2;
  // Forward pass.
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const idx = j * n + i;
      let best = dist[idx];
      if (i > 0) best = Math.min(best, dist[idx - 1] + d1);
      if (j > 0) {
        best = Math.min(best, dist[idx - n] + d1);
        if (i > 0) best = Math.min(best, dist[idx - n - 1] + d2);
        if (i < n - 1) best = Math.min(best, dist[idx - n + 1] + d2);
      }
      dist[idx] = best;
    }
  }
  // Backward pass.
  for (let j = n - 1; j >= 0; j--) {
    for (let i = n - 1; i >= 0; i--) {
      const idx = j * n + i;
      let best = dist[idx];
      if (i < n - 1) best = Math.min(best, dist[idx + 1] + d1);
      if (j < n - 1) {
        best = Math.min(best, dist[idx + n] + d1);
        if (i < n - 1) best = Math.min(best, dist[idx + n + 1] + d2);
        if (i > 0) best = Math.min(best, dist[idx + n - 1] + d2);
      }
      dist[idx] = best;
    }
  }
  for (let i = 0; i < n * n; i++) dist[i] = dist[i] * cell;

  const insideAt = (x: number, z: number): boolean => {
    const i = Math.floor((x - minX) / cellX);
    const j = Math.floor((z - minZ) / cellZ);
    if (i < 0 || j < 0 || i >= n || j >= n) return false;
    return inside[j * n + i] === 1;
  };

  const distanceAt = (x: number, z: number): number => {
    // Outside the raster: the distance is the distance to the raster edge plus
    // the edge cell's own distance, so far-inland samples still answer sensibly.
    if (x < minX || x > maxX || z < minZ || z > maxZ) {
      const cx = Math.min(maxX, Math.max(minX, x));
      const cz = Math.min(maxZ, Math.max(minZ, z));
      const outside = Math.hypot(x - cx, z - cz);
      return outside + distanceAt(cx, cz);
    }
    const fx = (x - minX) / cellX - 0.5;
    const fz = (z - minZ) / cellZ - 0.5;
    const i0 = Math.floor(fx);
    const j0 = Math.floor(fz);
    const tx = fx - i0;
    const tz = fz - j0;
    const get = (i: number, j: number): number => {
      if (i < 0 || j < 0 || i >= n || j >= n) return 0;
      return dist[j * n + i];
    };
    const a = get(i0, j0) * (1 - tx) + get(i0 + 1, j0) * tx;
    const b = get(i0, j0 + 1) * (1 - tx) + get(i0 + 1, j0 + 1) * tx;
    return a * (1 - tz) + b * tz;
  };

  return { n, minX, minZ, maxX, maxZ, cell, inside, dist, insideAt, distanceAt };
}
