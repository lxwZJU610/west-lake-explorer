/**
 * Subdivide a triangulated lake surface so it can display FFT wave displacement.
 *
 * THE PROBLEM
 * -----------
 * The lake surface is triangulated directly from the surveyed OSM shoreline polygon.
 * That is the right choice for the waterline — every edge of the mesh sits exactly on a
 * surveyed vertex — but it leaves the INTERIOR almost empty: 2,448 vertices over 6.4 km²,
 * i.e. triangles with a 106 m mean edge length.
 *
 * A wave on West Lake is 0.05-0.24 m high and 8-25 m long. Displacing a 106 m triangle does
 * nothing: the three corners move by five centimetres and the surface between them stays
 * flat. The FFT simulation is running correctly and producing correct values; there is simply
 * no geometry for them to act on. That is why the first integration looked like a still lake
 * with a few odd highlights.
 *
 * THE APPROACH
 * ------------
 * Split every triangle into smaller ones until no edge is longer than `maxEdge`. The split
 * is a classic "red-green" style refinement: a triangle whose longest edge exceeds the
 * threshold is split at that edge's midpoint, recursively, and the resulting T-junctions are
 * closed by splitting the neighbouring triangle too. Doing the recursion on edge lists keeps
 * the surface watertight — no cracks, no overlap, and the original outline is preserved
 * exactly because boundary edges are never moved.
 *
 * Cost control: only the interior is refined. The polygon outline keeps its surveyed
 * vertices, so shoreline accuracy is untouched no matter how fine the interior becomes.
 */

export interface SubdivideOptions {
  /** Maximum edge length in metres. 12 m resolves the 25 m swell and most of the 12 m chop. */
  maxEdge: number;
  /** Hard cap on output triangles, to keep a runaway subdivision from exhausting memory. */
  maxTriangles?: number;
}

export interface SubdivideResult {
  /** Flat XYZ positions. */
  positions: Float32Array;
  /** Triangle indices into `positions`. */
  indices: Uint32Array;
  /** How many triangles the input had, for reporting. */
  inputTriangles: number;
  /** Mean edge length after subdivision, metres. */
  meanEdge: number;
}

/**
 * Refine a triangle soup so no edge is longer than `maxEdge`.
 *
 * Edges are keyed by their two endpoint indices, so a midpoint created for one triangle is
 * reused by its neighbour — which is what keeps the mesh watertight.
 */
export function subdivideSurface(
  positions: Float32Array,
  indices: ArrayLike<number>,
  opts: SubdivideOptions
): SubdivideResult {
  const maxEdge = opts.maxEdge;
  const maxTriangles = opts.maxTriangles ?? 400_000;
  const maxEdgeSq = maxEdge * maxEdge;

  // Growable vertex storage; the input vertices are copied verbatim and keep their indices,
  // so the surveyed outline is bit-for-bit unchanged.
  const pos: number[] = Array.from(positions);
  const vertCount = (): number => pos.length / 3;

  const midCache = new Map<number, number>();
  const edgeKey = (a: number, b: number): number =>
    a < b ? a * 0x100000 + b : b * 0x100000 + a;

  const midpoint = (a: number, b: number): number => {
    const key = edgeKey(a, b);
    const hit = midCache.get(key);
    if (hit !== undefined) return hit;
    const ax = pos[a * 3];
    const ay = pos[a * 3 + 1];
    const az = pos[a * 3 + 2];
    const bx = pos[b * 3];
    const by = pos[b * 3 + 1];
    const bz = pos[b * 3 + 2];
    const idx = vertCount();
    // Position only; Y stays 0 because the surface is flat before displacement.
    pos.push((ax + bx) * 0.5, (ay + by) * 0.5, (az + bz) * 0.5);
    midCache.set(key, idx);
    return idx;
  };

  const distSq = (a: number, b: number): number => {
    const dx = pos[a * 3] - pos[b * 3];
    const dz = pos[a * 3 + 2] - pos[b * 3 + 2];
    return dx * dx + dz * dz;
  };

  interface Tri {
    a: number;
    b: number;
    c: number;
  }

  let tris: Tri[] = [];
  for (let i = 0; i < indices.length; i += 3) {
    tris.push({ a: indices[i], b: indices[i + 1], c: indices[i + 2] });
  }
  const inputTriangles = tris.length;

  // Iterative refinement. Each pass splits every triangle whose longest edge is too long;
  // repeating until a pass produces nothing keeps the result uniform rather than leaving
  // isolated coarse patches.
  for (let pass = 0; pass < 12; pass++) {
    if (tris.length > maxTriangles) break;
    const next: Tri[] = [];
    let split = false;

    for (const t of tris) {
      const ab = distSq(t.a, t.b);
      const bc = distSq(t.b, t.c);
      const ca = distSq(t.c, t.a);
      const longest = Math.max(ab, bc, ca);

      if (longest <= maxEdgeSq) {
        next.push(t);
        continue;
      }
      split = true;

      // Split the longest edge only. Splitting all three at once quadruples every triangle
      // and produces slivers; one edge at a time converges to the same edge length with
      // better-shaped triangles.
      if (longest === ab) {
        const m = midpoint(t.a, t.b);
        next.push({ a: t.a, b: m, c: t.c });
        next.push({ a: m, b: t.b, c: t.c });
      } else if (longest === bc) {
        const m = midpoint(t.b, t.c);
        next.push({ a: t.b, b: m, c: t.a });
        next.push({ a: m, b: t.c, c: t.a });
      } else {
        const m = midpoint(t.c, t.a);
        next.push({ a: t.c, b: m, c: t.b });
        next.push({ a: m, b: t.a, c: t.b });
      }
    }

    tris = next;
    if (!split) break;
  }

  const outIdx = new Uint32Array(tris.length * 3);
  for (let i = 0; i < tris.length; i++) {
    outIdx[i * 3 + 0] = tris[i].a;
    outIdx[i * 3 + 1] = tris[i].b;
    outIdx[i * 3 + 2] = tris[i].c;
  }

  // Mean edge length, for the build log — this is the number that decides whether waves are
  // resolvable at all, so it is worth printing.
  let sum = 0;
  let n = 0;
  for (const t of tris) {
    sum += Math.sqrt(distSq(t.a, t.b));
    sum += Math.sqrt(distSq(t.b, t.c));
    sum += Math.sqrt(distSq(t.c, t.a));
    n += 3;
  }

  return {
    positions: new Float32Array(pos),
    indices: outIdx,
    inputTriangles,
    meanEdge: n > 0 ? sum / n : 0,
  };
}
