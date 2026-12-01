/**
 * Typed view of the generated causeway centrelines.
 *
 * The generated file (`causeways.generated.ts`) holds nothing but plain data, so
 * the verification tools can evaluate it in Node without a TypeScript
 * toolchain. The types live here, in hand-written code, where they belong.
 */
import { CAUSEWAYS as RAW } from "./causeways.generated";

/** One causeway, derived from the raw OSM ways by tools/derive-causeways.mjs. */
export interface CausewayLine {
  /** Number of OSM ways the causeway is split into. */
  pieces: number;
  /** Chained centreline, ordered start -> end, local scene metres. */
  centreline: { x: number; z: number }[];
  /** Chained length in metres (includes the straight bridge spans). */
  length: number;
  /** Arc-length midpoint of `centreline`. */
  midpoint: { x: number; z: number };
  /** Unit tangent at the midpoint, pointing start -> end. */
  tangent: { x: number; z: number };
  start: { x: number; z: number };
  end: { x: number; z: number };
  /** Distance between consecutive OSM ways, metres — i.e. the bridge spans. */
  gaps: number[];
}

export const CAUSEWAYS: Record<string, CausewayLine> = RAW;

/** A bridge span on a causeway: where it is, how long it is, which way it runs. */
export interface CausewayBridgeSpan {
  /** Centre of the span, local scene metres. */
  point: { x: number; z: number };
  /** Unit tangent, pointing along the causeway (start -> end). */
  tangent: { x: number; z: number };
  /** Span length in metres (the closed gap between two OSM causeway ways). */
  span: number;
  /** Index of the gap in `CausewayLine.gaps`. */
  gapIndex: number;
}

/**
 * The bridge spans of a causeway.
 *
 * OSM splits a causeway at every bridge, so each closed gap in the chained
 * centreline is exactly one bridge span. In the merged centreline that span is a
 * single segment whose length equals the gap, which is how a span is located
 * here again without re-deriving the piece boundaries.
 *
 * Used by the bridge placement (to find 断桥/锦带桥, whose own OSM ways are the
 * full ~120 m gap rather than a short bridge outline) and by the debug overlay.
 */
export function causewayBridgeSpans(key: string): CausewayBridgeSpan[] {
  const line = CAUSEWAYS[key];
  if (!line) return [];
  const pts = line.centreline;
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    total += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
  }
  if (total === 0) return [];

  const open = line.gaps
    .map((gap, gapIndex) => ({ gap, gapIndex }))
    .filter((g) => g.gap > 1);
  const spans: CausewayBridgeSpan[] = [];
  for (let i = 1; i < pts.length; i++) {
    const dx = pts[i].x - pts[i - 1].x;
    const dz = pts[i].z - pts[i - 1].z;
    const seg = Math.hypot(dx, dz);
    if (seg > 0 && open.length) {
      const hit = open.findIndex((g) => Math.abs(g.gap - seg) < 0.15);
      if (hit >= 0) {
        const { gap, gapIndex } = open[hit];
        open.splice(hit, 1);
        spans.push({
          point: {
            x: (pts[i - 1].x + pts[i].x) / 2,
            z: (pts[i - 1].z + pts[i].z) / 2,
          },
          tangent: { x: dx / seg, z: dz / seg },
          span: gap,
          gapIndex,
        });
      }
    }
  }
  return spans;
}

/**
 * Measured land half-width of a causeway at each centreline vertex.
 *
 * WHY THIS IS SUBTLER THAN IT LOOKS
 * ---------------------------------
 * The obvious implementation — "march perpendicular until the terrain stops being
 * land" — measures the wrong thing for most of the centreline. A causeway is only a
 * narrow strip where it is SURROUNDED BY WATER. Near its ends it merges into the
 * shore, and there the perpendicular march runs inland for ever.
 *
 * Measured on the real OSM polygon with that naive probe:
 *
 *   白堤    median 53.3 m, p90 160.6 m, max 183.4 m
 *   苏堤    median 33.4 m, p90 150.2 m, max 280.0 m
 *   孤山路  median 149.2 m, p90 163.1 m, max 251.8 m   <- this is a hillside, not a road
 *
 * Those numbers are not noise; they are the probe correctly reporting "the land
 * continues". Feeding them into the embankment width is what previously forced a
 * hard 1.15x cap, which in turn made the modelled causeway systematically too
 * narrow.
 *
 * THE FIX: only accept a measurement where the point is genuinely a causeway — i.e.
 * water is found on BOTH sides within the probe limit. Where a side never reaches
 * water (the ends, 孤山路's hillside), the measurement is DISCARDED (`total: null`)
 * and the caller falls back to the nominal deck width instead of trusting a number
 * that describes a hillside.
 *
 * @param isLand predicate answering "is this scene position dry land?"
 */
export function measureCausewayWidths(
  key: string,
  isLand: (x: number, z: number) => boolean,
  maxProbe = 140
): { index: number; total: number | null; left: number; right: number }[] {
  const line = CAUSEWAYS[key];
  if (!line) return [];
  const pts = line.centreline;
  const out: { index: number; total: number | null; left: number; right: number }[] = [];

  /**
   * Distance to the land/water boundary along one direction, by bisection.
   * Returns `null` when land continues past `maxProbe` (i.e. this is not a
   * causeway edge here — the probe ran inland).
   */
  const probe = (px: number, pz: number, dx: number, dz: number): number | null => {
    const COARSE = 4;
    const BISECT = 5;
    let lastLand = 0;
    let firstWater = -1;
    for (let d = 0; d <= maxProbe; d += COARSE) {
      if (!isLand(px + dx * d, pz + dz * d)) {
        firstWater = d;
        break;
      }
      lastLand = d;
    }
    // Land all the way out: not a water edge in this direction.
    if (firstWater < 0) return null;
    let lo = lastLand;
    let hi = firstWater;
    for (let k = 0; k < BISECT; k++) {
      const mid = (lo + hi) / 2;
      if (isLand(px + dx * mid, pz + dz * mid)) lo = mid;
      else hi = mid;
    }
    return (lo + hi) / 2;
  };

  // Arc-length table of the ORIGINAL centreline, used to resample it.
  const segLen: number[] = [0];
  for (let i = 1; i < pts.length; i++) {
    segLen.push(segLen[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
  }
  const totalLen = segLen[segLen.length - 1];

  /** Point and unit normal on the original centreline at arc length `s`. */
  const frameAt = (s: number): { x: number; z: number; nx: number; nz: number } => {
    const clamped = Math.max(0, Math.min(totalLen, s));
    let i = 1;
    while (i < segLen.length - 1 && segLen[i] < clamped) i++;
    const a = pts[i - 1];
    const b = pts[i];
    const seg = segLen[i] - segLen[i - 1];
    const t = seg > 1e-6 ? (clamped - segLen[i - 1]) / seg : 0;
    const x = a.x + (b.x - a.x) * t;
    const z = a.z + (b.z - a.z) * t;
    let tx = b.x - a.x;
    let tz = b.z - a.z;
    const L = Math.hypot(tx, tz) || 1;
    tx /= L;
    tz /= L;
    return { x, z, nx: -tz, nz: tx };
  };

  // Resample at a fixed interval. SPACING 2 m over 2.8 km = ~1400 samples on 苏堤,
  // which is what makes the measured profile actually follow the bank.
  //
  // The RESULT IS MAPPED BACK ONTO THE ORIGINAL VERTICES, because that is what
  // `ribbonGeometry()` indexes with: it walks `line` and expects one width per
  // vertex. Returning the dense samples directly would silently shift every width
  // by a segment. Each original vertex gets the measured width at its own arc
  // length, which is the same physical location with a much better sampled profile.
  const SPACING = 2;
  const samples = Math.max(2, Math.round(totalLen / SPACING));
  const dense: { s: number; total: number | null; left: number; right: number }[] = [];
  for (let k = 0; k <= samples; k++) {
    const s = (totalLen * k) / samples;
    const f = frameAt(s);
    const left = probe(f.x, f.z, f.nx, f.nz);
    const right = probe(f.x, f.z, -f.nx, -f.nz);
    // A causeway edge only exists where water is found on BOTH sides. If either
    // march ran inland without reaching water, this sample is not a causeway cross
    // section and the measurement is discarded rather than reported as a huge width.
    const total = left !== null && right !== null ? left + right : null;
    dense.push({ s, total, left: left ?? 0, right: right ?? 0 });
  }

  for (let i = 0; i < pts.length; i++) {
    const s = segLen[i];
    // Nearest dense sample (the array is sorted by arc length).
    let lo = 0;
    let hi = dense.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (dense[mid].s < s) lo = mid + 1;
      else hi = mid;
    }
    let pick = dense[lo];
    if (lo > 0 && Math.abs(dense[lo - 1].s - s) < Math.abs(pick.s - s)) pick = dense[lo - 1];
    // If the nearest sample was rejected, look for the closest VALID one within a
    // short window; beyond that report null so the caller uses the nominal width.
    if (pick.total === null) {
      const WINDOW = 40; // metres of arc length to search either side
      let best: { s: number; total: number } | null = null;
      for (const d of dense) {
        if (d.total === null) continue;
        if (Math.abs(d.s - s) > WINDOW) continue;
        if (!best || Math.abs(d.s - s) < Math.abs(best.s - s)) best = { s: d.s, total: d.total };
      }
      if (best) {
        out.push({ index: i, total: best.total, left: pick.left, right: pick.right });
      } else {
        out.push({ index: i, total: null, left: 0, right: 0 });
      }
      continue;
    }
    out.push({ index: i, total: pick.total, left: pick.left, right: pick.right });
  }
  return out;
}