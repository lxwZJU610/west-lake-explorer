/**
 * Stone arch bridges: 断桥 (Broken Bridge) and the 苏堤六桥 (six Su Causeway
 * bridges), plus 锦带桥 and 西泠桥 on the 白堤 / 孤山路.
 *
 * Placement philosophy
 * --------------------
 * Every bridge here is placed from REAL OSM geometry:
 *   - Its XZ position and its facing are taken from the median of the bridge
 *     way's own centreline in `LINEAR_FEATURES` (the ways are only a few metres
 *     long, so their median IS the bridge).
 *   - The deck height rises to meet the causeway decks the terrain actually
 *     builds: `Terrain.ts` extrudes 苏堤 at 2.4 m, 白堤 at 2.9 m and 孤山路 at
 *     3.4 m above lake level. Where a bridge way's ends touch a causeway, the
 *     bridge springing height is lerped to that causeway's deck height so the
 *     deck does not step.
 *   - The arch is a real semicircular opening cut through the mass by building
 *     the spandrel as a segmented slab from the arch ring upward, which leaves
 *     the opening genuinely empty (you can see the water and sky through it)
 *     rather than painted on.
 *
 * Published dimensions used for 断桥: length 8.8 m, single clear span 6.1 m,
 * width 8.6 m. The six Su Causeway bridges are smaller and simpler — the same
 * family, dropped in scale.
 */
import * as THREE from "three";
import { MaterialLibrary } from "../materials/MaterialLibrary";
import { LINEAR_FEATURES, LEIFENG_FOOTPRINT } from "../data/geodata.generated";
import { causewayBridgeSpans } from "../data/causeways";
import type { Point2 } from "../core/types";
import {
  GeoBucket,
  clamp,
  makeMesh,
  mergeAll,
  normalXZ,
  perpXZ,
  railingGeometry,
  shadowed,
} from "./arch";

// ---------------------------------------------------------------------------
// Causeway deck heights, mirrored from Terrain.ts's causewaySpecs so bridge
// decks meet the embankments exactly. Keep in sync if Terrain changes.
// ---------------------------------------------------------------------------
const CAUSEWAY_DECK_HEIGHT: Record<string, number> = {
  sudi: 2.4,
  baidi: 2.9,
  gushanRoad: 3.4,
};

// ---------------------------------------------------------------------------
// Polyline helpers
// ---------------------------------------------------------------------------

/** Median XZ point of a polyline (not the midpoint of its endpoints). */
function polylineMedian(line: Point2[]): Point2 {
  const pts = [...line].sort((a, b) =>
    a[0] - b[0] !== 0 ? a[0] - b[0] : a[1] - b[1]
  );
  const m = pts[(pts.length - 1) >> 1];
  return [m[0], m[1]];
}

/** Principal direction of a polyline, derived from its endpoints. */
function polylineDirection(line: Point2[]): [number, number] {
  const a = line[0];
  const b = line[line.length - 1];
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const len = Math.hypot(dx, dz) || 1;
  return [dx / len, dz / len];
}

function pointToSegment(x: number, z: number, a: Point2, b: Point2): number {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const lenSq = dx * dx + dz * dz;
  const t = lenSq === 0 ? 0 : clamp(((x - a[0]) * dx + (z - a[1]) * dz) / lenSq, 0, 1);
  return Math.hypot(x - (a[0] + t * dx), z - (a[1] + t * dz));
}

/** Distance from a point to a named linear feature, sampled coarsely. */
function distanceToFeature(x: number, z: number, key: string): number {
  const segs = LINEAR_FEATURES[key];
  if (!segs) return Infinity;
  let best = Infinity;
  for (const line of segs) {
    for (let i = 1; i < line.length; i++) {
      const d = pointToSegment(x, z, line[i - 1], line[i]);
      if (d < best) best = d;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Bridge specification
// ---------------------------------------------------------------------------

export interface BridgeSpec {
  /** Stable id, e.g. "duanqiao". */
  id: string;
  /** Chinese name, e.g. "断桥". */
  name: string;
  /** Key into LINEAR_FEATURES holding this bridge's own way. */
  featureKey: string;
  /** Clear span (arch opening width) in metres. */
  span: number;
  /** Deck width (across the direction of travel) in metres. */
  width: number;
  /** Deck rise: how far the crown sits above the springing. */
  rise: number;
  /** Which causeway this bridge belongs to, for deck-height matching. */
  causeway: keyof typeof CAUSEWAY_DECK_HEIGHT | null;
}

/**
 * The seven bridges on the two causeways plus 断桥.
 *
 * `span` / `width` come from published figures for 断桥. For the Su Causeway
 * bridges there is no per-bridge survey in the public data, so they use a
 * uniform causeway-bridge section recorded here as a documented approximation.
 */
export const BRIDGE_SPECS: BridgeSpec[] = [
  // --- 白堤 / 北山街 ---
  {
    id: "duanqiao",
    name: "断桥",
    featureKey: "duanqiao",
    span: 6.1, // published clear span
    width: 8.6, // published width
    rise: 1.45,
    causeway: "baidi",
  },
  // --- 苏堤六桥, north to south ---
  {
    id: "kuahongqiao",
    name: "跨虹桥",
    featureKey: "kuahongqiao",
    span: 7.2,
    width: 6.4,
    rise: 1.5,
    causeway: "sudi",
  },
  {
    id: "dongpuqiao",
    name: "东浦桥",
    featureKey: "dongpuqiao", // derived midpoint (see resolveBridgePlacement)
    span: 6.6,
    width: 6.0,
    rise: 1.4,
    causeway: "sudi",
  },
  {
    id: "yadiqiao",
    name: "压堤桥",
    featureKey: "yadiqiao",
    span: 6.6,
    width: 6.0,
    rise: 1.4,
    causeway: "sudi",
  },
  {
    id: "wangshanqiao",
    name: "望山桥",
    featureKey: "wangshanqiao",
    span: 6.6,
    width: 6.0,
    rise: 1.4,
    causeway: "sudi",
  },
  {
    id: "suolanqiao",
    name: "锁澜桥",
    featureKey: "suolanqiao",
    span: 6.6,
    width: 6.0,
    rise: 1.4,
    causeway: "sudi",
  },
  {
    id: "yingboqiao",
    name: "映波桥",
    featureKey: "yingboqiao",
    span: 6.6,
    width: 6.0,
    rise: 1.4,
    causeway: "sudi",
  },
  // --- 白堤西端 / 孤山路 ---
  {
    id: "jindaiqiao",
    name: "锦带桥",
    featureKey: "jindaiqiao",
    span: 6.4,
    width: 6.8,
    rise: 1.35,
    causeway: "baidi",
  },
  {
    id: "xilingqiao",
    name: "西泠桥",
    featureKey: "xilingqiao",
    span: 7.4,
    width: 7.2,
    rise: 1.5,
    causeway: "gushanRoad",
  },
];

export interface PlacedBridge {
  modelDeck?: (along: number, across: number) => number | undefined;
  spec: BridgeSpec;
  /** Deck centre in scene metres. */
  center: Point2;
  /** Unit direction along the causeway (direction of travel). */
  direction: [number, number];
  /** Springing height: deck level at the bridge approaches, above lake level. */
  springingY: number;
  /** Crown height above lake level (springing + rise). */
  crownY: number;
  /** Ground height used, metres. */
  groundY: number;
}

/**
 * Resolve where each bridge actually goes.
 *
 * Priority:
 *   1. Its own OSM way (median of the centreline) — this is survey data.
 *   2. Already-resolved geographic neighbours — the local causeway direction.
 *   3. The causeway polyline itself: the nearest causeway vertex becomes the
 *      bridge centre and the local tangent its direction.
 *
 * 东浦桥 has no OSM anchor at all, so it is derived as the midpoint between
 * 压堤桥 and 跨虹桥 along the 苏堤 centreline, which is where it really is.
 */
export function resolveBridgePlacements(
  terrain: { heightAt: (x: number, z: number) => number }
): PlacedBridge[] {
  const out: PlacedBridge[] = [];
  const byId = new Map<string, PlacedBridge>();

  /** Nearest vertex of a causeway feature, plus the local tangent there. */
  function nearestCausewayVertex(
    x: number,
    z: number,
    key: string
  ): { point: Point2; dir: [number, number]; dist: number } | null {
    const segs = LINEAR_FEATURES[key];
    if (!segs) return null;
    let best: { point: Point2; dir: [number, number]; dist: number } | null = null;
    for (const line of segs) {
      if (line.length < 2) continue;
      // Skip the bridge ways themselves (they are short) so we sample the
      // causeway run proper.
      const len = Math.hypot(
        line[line.length - 1][0] - line[0][0],
        line[line.length - 1][1] - line[0][1]
      );
      if (len < 40) continue;
      for (let i = 0; i < line.length; i++) {
        const d = Math.hypot(line[i][0] - x, line[i][1] - z);
        if (!best || d < best.dist) {
          const a = line[Math.max(0, i - 1)];
          const b = line[Math.min(line.length - 1, i + 1)];
          const dx = b[0] - a[0];
          const dz = b[1] - a[1];
          const dl = Math.hypot(dx, dz) || 1;
          best = { point: line[i], dir: [dx / dl, dz / dl], dist: d };
        }
      }
    }
    if (best && best.dist > 60) return null;
    return best;
  }


  /**
   * Arch SPRINGING height: the level at which the arch curve starts.
   *
   * This is NOT the deck height. A causeway bridge is a span whose arch springs
   * from just above the waterline and rises to meet the embankment; if you spring
   * it from the deck height instead, the arch opening ends up entirely ABOVE the
   * water and the bridge reads as a solid stone wall — which is exactly what the
   * near view showed (a plain grey slab where 断桥's arch should be).
   *
   * The abutments then carry the deck up from the springing to the causeway level.
   */
  function springingFor(center: Point2, causeway: BridgeSpec["causeway"]): number {
    const groundY = terrain.heightAt(center[0], center[1]);
    // The arch always springs just above the lake surface. For an open-water
    // bridge the lake bed decides; for a causeway bridge the water beside the
    // embankment is what the arch spans.
    if (!causeway) return Math.max(0.55, Math.min(groundY, 1.6));
    return 0.55;
  }

  for (const spec of BRIDGE_SPECS) {
    let center: Point2 | null = null;
    let direction: [number, number] | null = null;

    const own = LINEAR_FEATURES[spec.featureKey];
    if (own && own.length > 0) {
      // Use the longest segment as "the bridge way" (some keys carry the
      // causeway run as well, e.g. duanqiao).
      let longest: Point2[] = own[0];
      for (const line of own) {
        const len =
          Math.hypot(line[line.length - 1][0] - line[0][0], line[line.length - 1][1] - line[0][1]) +
          line.length * 0.01;
        const bestLen =
          Math.hypot(longest[longest.length - 1][0] - longest[0][0], longest[longest.length - 1][1] - longest[0][1]) +
          longest.length * 0.01;
        if (len > bestLen) longest = line;
      }
      const rawLen = Math.hypot(
        longest[longest.length - 1][0] - longest[0][0],
        longest[longest.length - 1][1] - longest[0][1]
      );
      // A real bridge way is short. Long ways are causeway runs that merely
      // share the key: 断桥 and 锦带桥 are tagged as the whole ~120 m span
      // between two OSM causeway ways (bridge plus approaches), not as a small
      // bridge outline. For those, the CORRECT centre is the middle of the
      // causeway gap whose length equals the way's own length — which is
      // exactly what `causewayBridgeSpans()` reports.
      //
      // This branch used to be missing entirely (the comment claimed it
      // existed), so both 白堤 bridges were silently skipped: `duanqiao`'s
      // export group shipped empty and 锦带桥 never reached the scene.
      if (rawLen < 60) {
        center = polylineMedian(longest);
        direction = polylineDirection(longest);
      } else if (spec.causeway) {
        const spans = causewayBridgeSpans(spec.causeway);
        // Match by CLOSEST span length, not "first span within tolerance":
        // 白堤's two spans are 121.43 m and 122.85 m apart by only 1.4 m, so a
        // loose window silently put both bridges on the same one of them.
        let match: (typeof spans)[number] | null = null;
        for (const s2 of spans) {
          if (!match || Math.abs(s2.span - rawLen) < Math.abs(match.span - rawLen)) match = s2;
        }
        if (match && Math.abs(match.span - rawLen) < 1) {
          center = [match.point.x, match.point.z];
          direction = [match.tangent.x, match.tangent.z];
        }
      }
    }

    // 东浦桥: no OSM way. Derive it as the midpoint between 压堤桥 and 跨虹桥
    // projected onto the 苏堤 centreline — its documented real location.
    if (!center && spec.id === "dongpuqiao") {
      const yadi = byId.get("yadiqiao");
      const kuahong = byId.get("kuahongqiao");
      if (yadi && kuahong) {
        const mid: Point2 = [
          (yadi.center[0] + kuahong.center[0]) / 2,
          (yadi.center[1] + kuahong.center[1]) / 2,
        ];
        const snapped = nearestCausewayVertex(mid[0], mid[1], "sudi");
        if (snapped) {
          center = snapped.point;
          direction = snapped.dir;
        } else {
          center = mid;
          direction = [yadi.direction[0], yadi.direction[1]];
        }
      }
    }

    // Fallback: snap to the causeway centreline.
    if (!center && spec.causeway) {
      // Seed from the anchor's bounding position when we have no way at all.
      const seeds: Record<string, Point2> = {
        dongpuqiao: [-560, -300],
      };
      const seed = seeds[spec.id];
      if (seed) {
        const snapped = nearestCausewayVertex(seed[0], seed[1], spec.causeway);
        if (snapped) {
          center = snapped.point;
          direction = snapped.dir;
        }
      }
    }

    if (!center || !direction) continue;

    // Snap the resolved direction onto the causeway tangent: a bridge is
    // always square to the embankment it carries.
    if (spec.causeway) {
      const snapped = nearestCausewayVertex(center[0], center[1], spec.causeway);
      if (snapped) direction = snapped.dir;
      else direction = normaliseDir(direction);
    }

    const springingY = springingFor(center, spec.causeway);
    const groundY = terrain.heightAt(center[0], center[1]);
    const placed: PlacedBridge = {
      spec,
      center,
      direction,
      springingY,
      crownY: springingY + spec.rise,
      groundY,
    };
    out.push(placed);
    byId.set(spec.id, placed);
  }

  return out;
}

function normaliseDir(d: [number, number]): [number, number] {
  const l = Math.hypot(d[0], d[1]) || 1;
  return [d[0] / l, d[1] / l];
}

// ---------------------------------------------------------------------------
// Bridge geometry
// ---------------------------------------------------------------------------

export interface BridgeGeometry {
  /** Local-frame geometry: +X is the crossing axis, +Z along the causeway. */
  mass: THREE.BufferGeometry;
  deck: THREE.BufferGeometry;
  parapets: THREE.BufferGeometry;
  paving: THREE.BufferGeometry;
  /** Triangle count, for budgeting. */
  triangles: number;
}

/**
 * Build one arch bridge geometry in a local frame where:
 *   X = direction of travel (the causeway axis)
 *   Z = across the bridge
 *   Y = up, 0 = springing level
 *
 * The arch opening is left genuinely empty: the spandrel is a slab whose lower
 * boundary is the arch ring, so the void is real geometry-free space.
 */
export function archBridgeGeometry(spec: BridgeSpec): BridgeGeometry {
  const halfSpan = spec.span / 2;
  const rise = spec.rise;
  const halfWidth = spec.width / 2;
  const abutment = spec.span * 0.42; // solid stone either side of the opening
  // Deck height relative to the springing: the abutments have to climb from the
  // arch springing up to the causeway deck, or the bridge ends hang in mid-air.
  // Absolute deck level of the approaches, in the bridge's local frame (local 0 =
  // arch springing at +0.55 m above the lake).
  const approachLevel = spec.causeway
    ? Math.max(0.8, CAUSEWAY_DECK_HEIGHT[spec.causeway] - 0.55)
    : spec.rise * 0.38;
  const deckRise = approachLevel;
  const deckLen = spec.span + abutment * 2;
  const halfDeck = deckLen / 2;
  // Piers must reach below the waterline so the bridge is founded in the bed rather
  // than floating. Springing sits at +0.55 m and the bed beside the causeway is at
  // about -0.95 m, so 2.2 m of pier puts the foot at -1.65 m — buried, without
  // inflating the bridge's overall height (which the scale checks bound at 8 m).
  const springBelow = 2.2;

  const mass: number[] = [];
  const deck: number[] = [];
  const paving: number[] = [];

  const tri = (arr: number[], a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3): void => {
    arr.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
  };
  const quad = (
    arr: number[],
    a: THREE.Vector3,
    b: THREE.Vector3,
    c: THREE.Vector3,
    d: THREE.Vector3
  ): void => {
    tri(arr, a, b, c);
    tri(arr, a, c, d);
  };
  const v = (x: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3(x, y, z);

  /** Deck soffit height along X: a circular arch flanked by flat approaches. */
  const soffitY = (x: number): number => {
    if (Math.abs(x) >= halfSpan) return 0;
    const t = x / halfSpan;
    return rise * Math.sqrt(Math.max(0, 1 - t * t));
  };

  // --- 1. Spandrel slab, built face by face between arch and deck ---------
  // The spandrel runs the WHOLE deck length and its top follows the DECK PROFILE.
  //
  // Two bugs came from the previous version:
  //   1. `top` was a constant (`rise + deckSlab`), so once the deck was raised to
  //      the causeway level the spandrel stopped short of it and the gap showed as
  //      a curved sheet hanging below the arch;
  //   2. it only covered the arch span (|x| <= halfSpan), leaving the approaches
  //      as bare side faces with no connection to the arch.
  //
  // Now the front/back faces are quads between the arch soffit (or the ground
  // line outside the span) and the deck soffit, over the full deck length.
  const spandrelSteps = 36;
  for (let i = 0; i < spandrelSteps; i++) {
    const x0 = -halfDeck + (deckLen * i) / spandrelSteps;
    const x1 = -halfDeck + (deckLen * (i + 1)) / spandrelSteps;
    // Arch soffit is 0 outside the span, so the same expression works throughout.
    const y0 = soffitY(x0);
    const y1 = soffitY(x1);
    const top0 = deckProfile(x0, halfSpan, halfDeck, rise, approachLevel) - 0.07;
    const top1 = deckProfile(x1, halfSpan, halfDeck, rise, approachLevel) - 0.07;
    // Front and back faces of the bridge.
    for (const z of [-halfWidth, halfWidth]) {
      const face =
        z > 0
          ? [v(x1, y1, z), v(x0, y0, z), v(x0, top0, z), v(x1, top1, z)]
          : [v(x0, y0, z), v(x1, y1, z), v(x1, top1, z), v(x0, top0, z)];
      quad(mass, face[0], face[1], face[2], face[3]);
    }
    // Soffit: the visible underside of the arch, seen from a boat.
    //
    // Only emit it where BOTH ends are inside the span. Emitting when either end
    // qualified produced a quad spanning the springing line, half of which has
    // y = 0 — a flat sheet hanging in the air beside the arch (the grey slivers
    // that were still visible under the bridge).
    if (Math.abs(x0) <= halfSpan && Math.abs(x1) <= halfSpan) {
      quad(
        mass,
        v(x0, y0, -halfWidth),
        v(x1, y1, -halfWidth),
        v(x1, y1, halfWidth),
        v(x0, y0, halfWidth)
      );
    }
  }

  // --- 2. Approach boxes beyond the opening -------------------------------
  // Upper sides follow the spandrel; paving supplies the top.
  const approachTop = deckRise - 0.07;
  for (const side of [-1, 1]) {
    const xa = side * halfSpan;
    const xb = side * halfDeck;
    for (const z of [-halfWidth, halfWidth]) {
      quad(mass, v(xa, -springBelow, z), v(xb, -springBelow, z), v(xb, 0, z), v(xa, 0, z));
    }
    quad(
      mass,
      v(xb, -springBelow, -halfWidth),
      v(xb, -springBelow, halfWidth),
      v(xb, approachTop, halfWidth),
      v(xb, approachTop, -halfWidth)
    );
  }

  // --- 3. Piers below the springing, closing the mass to the lake bed ------
  // A solid block under each abutment reaching `springBelow` metres down,
  // so the bridge is not hollow when viewed from the water.
  for (const side of [-1, 1]) {
    const xa = side * halfSpan;
    const xb = side * halfDeck;
    // Bottom face
    quad(mass, v(xa, -springBelow, -halfWidth), v(xb, -springBelow, -halfWidth), v(xb, -springBelow, halfWidth), v(xa, -springBelow, halfWidth));
    // Inner face at the arch springing (the vertical reveal of the opening)
    quad(mass, v(xa, -springBelow, -halfWidth), v(xa, -springBelow, halfWidth), v(xa, 0, halfWidth), v(xa, 0, -halfWidth));
  }

  // --- 4. Deck slab + paving over the arch --------------------------------
  const deckSteps = 24;
  for (let i = 0; i < deckSteps; i++) {
    const x0 = -halfDeck + (deckLen * i) / deckSteps;
    const x1 = -halfDeck + (deckLen * (i + 1)) / deckSteps;
    const y0 = deckProfile(x0, halfSpan, halfDeck, rise, approachLevel);
    const y1 = deckProfile(x1, halfSpan, halfDeck, rise, approachLevel);
    quad(
      deck,
      v(x0, y0 - 0.07, -halfWidth),
      v(x0, y0 - 0.07, halfWidth),
      v(x1, y1 - 0.07, halfWidth),
      v(x1, y1 - 0.07, -halfWidth)
    );
    quad(
      paving,
      v(x0, y0, -halfWidth + 0.02),
      v(x0, y0, halfWidth - 0.02),
      v(x1, y1, halfWidth - 0.02),
      v(x1, y1, -halfWidth + 0.02)
    );
  }

  const mk = (arr: number[]): THREE.BufferGeometry => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(arr, 3));
    g.computeVertexNormals();
    return g;
  };

  const parapets = bridgeParapetGeometry(spec, halfDeck, (x) =>
    deckProfile(x, halfSpan, halfDeck, rise, approachLevel)
  );

  const massGeo = mk(mass);
  const deckGeo = mk(deck);
  const pavingGeo = mk(paving);
  // Project paving UVs in local metres, like the causeway deck.
  const pavingUV: number[] = [];
  for (let i = 0; i < paving.length; i += 3) pavingUV.push(paving[i], paving[i + 2]);
  pavingGeo.setAttribute("uv", new THREE.Float32BufferAttribute(pavingUV, 2));
  const triangles =
    (massGeo.attributes.position.count + deckGeo.attributes.position.count + pavingGeo.attributes.position.count + parapets.attributes.position.count) /
    3;

  return { mass: massGeo, deck: deckGeo, parapets, paving: pavingGeo, triangles };
}

/**
 * Walking profile over the bridge: a raised semicircular crown between the
 * abutments, easing down to the approach level at the ends.
 */
function deckProfile(
  x: number,
  halfSpan: number,
  halfDeck: number,
  rise: number,
  base = 0
): number {
  const ax = Math.abs(x);
  if (ax <= halfSpan) {
    const t = ax / halfSpan;
    // Tuned so the crown (x = 0) is exactly `rise` and the springing point
    // (ax = halfSpan) matches the approach height, giving a continuous walk.
    return base + rise * Math.sqrt(Math.max(0, 1 - t * t)) * 0.62 + rise * 0.38;
  }
  const t = Math.min(1, (ax - halfSpan) / Math.max(0.001, halfDeck - halfSpan));
  const eased = t * t * (3 - 2 * t);
  // At the ends (t = 1) the profile must reach the CAUSEWAY DECK, not zero: the
  // bridge is a hump in an embankment, so its approaches are at deck level.
  return base + rise * 0.38 * (1 - eased);
}
// Sample the same segmented paving surface for the walking camera.
export function sampleBridgeDeckHeight(placed: PlacedBridge, x: number, z: number): number | undefined {
  const spec = placed.spec;
  const dx = x - placed.center[0];
  const dz = z - placed.center[1];
  const along = dx * placed.direction[0] + dz * placed.direction[1];
  const across = -dx * placed.direction[1] + dz * placed.direction[0];
  if (placed.modelDeck) return placed.modelDeck(along, across);
  const halfSpan = spec.span / 2;
  const halfDeck = halfSpan + spec.span * 0.42;
  if (Math.abs(along) > halfDeck || Math.abs(across) > spec.width / 2) return undefined;
  const base = spec.causeway ? Math.max(0.8, CAUSEWAY_DECK_HEIGHT[spec.causeway] - 0.55) : spec.rise * 0.38;
  const steps = 24; // Match the deck tessellation above.
  const segment = ((along + halfDeck) / (2 * halfDeck)) * steps;
  const i = Math.min(steps - 1, Math.floor(segment));
  const x0 = -halfDeck + (2 * halfDeck * i) / steps;
  const x1 = -halfDeck + (2 * halfDeck * (i + 1)) / steps;
  const y0 = deckProfile(x0, halfSpan, halfDeck, spec.rise, base);
  const y1 = deckProfile(x1, halfSpan, halfDeck, spec.rise, base);
  return placed.springingY + y0 + (y1 - y0) * (segment - i);
}

/** 石栏杆 parapet walls along both sides of the bridge. */
function bridgeParapetGeometry(
  spec: BridgeSpec,
  halfDeck: number,
  deckY: (x: number) => number
): THREE.BufferGeometry {
  const geos: THREE.BufferGeometry[] = [];
  const halfWidth = spec.width / 2;
  const steps = 14;
  const wallH = spec.id === "duanqiao" ? 0.92 : 0.78;
  const wallT = 0.3;

  for (const side of [-1, 1]) {
    for (let i = 0; i < steps; i++) {
      const x0 = -halfDeck + (2 * halfDeck * i) / steps;
      const x1 = -halfDeck + (2 * halfDeck * (i + 1)) / steps;
      const y0 = deckY(x0);
      const y1 = deckY(x1);
      const g = new THREE.BufferGeometry();
      const pos: number[] = [];
      const a = new THREE.Vector3(x0, y0, side * halfWidth);
      const b = new THREE.Vector3(x1, y1, side * halfWidth);
      const c = new THREE.Vector3(x1, y1 + wallH, side * halfWidth);
      const d = new THREE.Vector3(x0, y0 + wallH, side * halfWidth);
      const a2 = a.clone();
      const b2 = b.clone();
      const c2 = c.clone();
      const d2 = d.clone();
      const inward = -side * wallT;
      a2.z += inward;
      b2.z += inward;
      c2.z += inward;
      d2.z += inward;
      const t = (p: THREE.Vector3, q: THREE.Vector3, r: THREE.Vector3): void => {
        pos.push(p.x, p.y, p.z, q.x, q.y, q.z, r.x, r.y, r.z);
      };
      // Outer face
      t(a, b, c);
      t(a, c, d);
      // Inner face
      t(b2, a2, d2);
      t(b2, d2, c2);
      // Top
      t(d, c, c2);
      t(d, c2, d2);
      // End caps
      t(a2, a, d);
      t(a2, d, d2);
      t(b, b2, c2);
      t(b, c2, c);
      g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      g.computeVertexNormals();
      geos.push(g);

      // 望柱 newel post at each join.
      if (i % 2 === 0) {
        const postH = wallH + 0.45;
        const post = new THREE.BoxGeometry(0.34, postH, wallT * 1.5);
        post.translate(x0, y0 + postH / 2, side * halfWidth + inward / 2);
        geos.push(post);
        const cap = new THREE.BoxGeometry(0.42, 0.16, wallT * 1.8);
        cap.translate(x0, y0 + postH + 0.08, side * halfWidth + inward / 2);
        geos.push(cap);
      }
    }
  }
  const merged = mergeAll(geos);
  for (const g of geos) if (g !== merged) g.dispose();
  return merged;
}

// ---------------------------------------------------------------------------
// Assembly into the scene
// ---------------------------------------------------------------------------

export interface BridgesResult {
  /** One group per bridge, positioned in the scene. */
  groups: { id: string; name: string; object: THREE.Group; placed: PlacedBridge }[];
  dispose: () => void;
}

/**
 * Build every bridge, positioned and oriented from the real centrelines.
 *
 * Geometry is built ONCE per section size and cloned for the rest, so the six
 * Su Causeway bridges share one geometry set instead of six.
 */
export function buildBridges(
  mats: MaterialLibrary,
  terrain: { heightAt: (x: number, z: number) => number },
  yingbo?: THREE.Group
): BridgesResult {
  const placements = resolveBridgePlacements(terrain);
  const groups: BridgesResult["groups"] = [];
  const disposables: THREE.BufferGeometry[] = [];

  const stoneMat = mats.dressedStone();
  const pavingMat = mats.paving();
  const parapetMat = mats.dressedStone();
  const modelMaterials = new Set<THREE.Material>();
  if (yingbo) {
    const blocks = stoneMat.clone();
    blocks.color.setHex(0x837e74);
    const slabs = stoneMat.clone();
    slabs.color.setHex(0xaaa69a);
    modelMaterials.add(blocks).add(slabs);
    const originals = new Set<THREE.Material>();
    yingbo.traverse(child => {
      if (!(child instanceof THREE.Mesh)) return;
      shadowed(child);
      if (child.name === "Text") {
        modelMaterials.add(child.material);
        return;
      }
      originals.add(child.material);
      if (child.name === "deck-Paving") {
        // Seat the exported pavers on the masonry instead of floating 20 cm above it.
        child.position.y -= 0.21;
        child.material = slabs;
      } else child.material = child.name === "body" ? blocks : stoneMat;
    });
    for (const mat of originals) mat.dispose();
  }

  // Geometry cache keyed by section size so repeated bridges share buffers.
  const cache = new Map<string, BridgeGeometry>();
  const geometryFor = (spec: BridgeSpec): BridgeGeometry => {
    const key = `${spec.span.toFixed(2)}|${spec.width.toFixed(2)}|${spec.rise.toFixed(2)}`;
    let hit = cache.get(key);
    if (!hit) {
      hit = archBridgeGeometry(spec);
      cache.set(key, hit);
    }
    return hit;
  };

  for (const placed of placements) {
    const { spec } = placed;
    const model = spec.id === "yingboqiao" ? yingbo : undefined;
    if (model) {
      const way = LINEAR_FEATURES.yingboqiao[0];
      const a = way[0], b = way[way.length - 1];
      placed.center = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      placed.direction = polylineDirection(way);
      placed.springingY = CAUSEWAY_DECK_HEIGHT.sudi - 3.04;
      placed.crownY = placed.springingY + 4.07;
      placed.groundY = terrain.heightAt(...placed.center);
      // Blender deck climbs 0.9 m to the quarter point, then 0.3 m to the ridge.
      placed.modelDeck = (along, across) => {
        const x = Math.abs(along);
        if (x > 8.5 || Math.abs(across) > 3.5) return undefined;
        return CAUSEWAY_DECK_HEIGHT.sudi + (x <= 4.25
          ? 1.2 - 0.3 * x / 4.25
          : 0.9 * (8.5 - x) / 4.25);
      };
    }

    const group = new THREE.Group();
    group.name = `bridge-${spec.id}`;
    group.userData.poiId = spec.id === "duanqiao" ? "duanqiao" : "sudi";

    // Orient: local +X must point along the causeway direction.
    const yaw = Math.atan2(placed.direction[0], placed.direction[1]) - Math.PI / 2;
    group.rotation.y = yaw;
    // The geometry is built with its SPRINGING at local y = 0 and its piers
    // reaching down to -springBelow. Placing the group at `springingY` therefore
    // lifts the whole bridge — including its piers — by that amount, so the piers
    // end at `springingY - springBelow` and the bridge floats. The group has to be
    // placed so that local y = 0 lands exactly on the intended springing level,
    // which is what `placed.springingY` already is; the piers then descend below
    // the waterline on their own.
    group.position.set(placed.center[0], placed.springingY, placed.center[1]);

    if (model) {
      group.add(model);
      groups.push({ id: spec.id, name: spec.name, object: group, placed });
      continue;
    }
    const geo = geometryFor(spec);
    const massMesh = shadowed(new THREE.Mesh(geo.mass, stoneMat));
    massMesh.name = `${spec.id}-mass`;
    group.add(massMesh);

    const deckMesh = shadowed(new THREE.Mesh(geo.deck, stoneMat));
    deckMesh.name = `${spec.id}-deck`;
    group.add(deckMesh);

    const paveMesh = shadowed(new THREE.Mesh(geo.paving, pavingMat));
    paveMesh.name = `${spec.id}-paving`;
    group.add(paveMesh);

    const parapetMesh = shadowed(new THREE.Mesh(geo.parapets, parapetMat));
    parapetMesh.name = `${spec.id}-parapet`;
    group.add(parapetMesh);

    groups.push({ id: spec.id, name: spec.name, object: group, placed });
  }

  return {
    groups,
    dispose: () => {
      yingbo?.traverse(child => {
        if (child instanceof THREE.Mesh) child.geometry.dispose();
      });
      if (yingbo) for (const mat of modelMaterials) mat.dispose();
      for (const g of cache.values()) {
        g.mass.dispose();
        g.deck.dispose();
        g.paving.dispose();
        g.parapets.dispose();
      }
      cache.clear();
      for (const g of disposables) g.dispose();
    },
  };
}

// ---------------------------------------------------------------------------
// Causeway props: 石阶 landings and railings where a bridge meets the bank
// ---------------------------------------------------------------------------

/**
 * Short flights of 石阶 where each causeway bridge meets the embankment, plus
 * a run of stone kerb. Without these the bridge reads as floating against the
 * flat causeway deck.
 */
export function buildCausewayProps(
  mats: MaterialLibrary,
  bridges: { id: string; object: THREE.Group; placed: PlacedBridge }[]
): { group: THREE.Group; dispose: () => void } {
  const bucket = new GeoBucket();
  const stoneMat = mats.dressedStone();
  const pavingMat = mats.paving();

  for (const b of bridges) {
    const { placed } = b;
    if (placed.modelDeck) continue; // Imported abutments and kerbs already meet the path.
    const spec = b.placed.spec;
    const dir = placed.direction;
    const [nx, nz] = perpXZ(dir[0], dir[1]);
    void normalXZ;
    const halfDeck = (spec.span + spec.span * 0.42 * 2) / 2;

    // Height of the CAUSEWAY DECK this bridge abuts.
    //
    // These props used to be placed at `placed.springingY`, which is the bridge's
    // arch springing (~1.7 m). For 断桥 on 白堤 the deck is at 2.9 m, so every
    // kerb stone and landing slab sat 1.2 m BELOW the deck — out in open water,
    // reading as a row of white blocks floating beside the bridge (a very visible
    // defect in the near view). Everything here must sit on the causeway surface.
    const deckY = spec.causeway
      ? CAUSEWAY_DECK_HEIGHT[spec.causeway]
      : placed.springingY;

    // Kerb stones along the causeway each side of the bridge approach. Only the
    // first few metres actually lie on the embankment; further out the causeway
    // has its own coping, so the run is kept short.
    for (const side of [-1, 1]) {
      for (let i = 0; i < 3; i++) {
        const t = halfDeck + 0.3 + i * 1.3;
        // Keep the run within the deck: beyond ~5 m the causeway's own coping
        // takes over (and on 白堤 the deck is only 22 m wide overall).
        if (t > halfDeck + 4.2) continue;
        for (const s2 of [-1, 1]) {
          const px = placed.center[0] + dir[0] * t * side + nx * (spec.width / 2 + 0.2) * s2;
          const pz = placed.center[1] + dir[1] * t * side + nz * (spec.width / 2 + 0.2) * s2;
          const g = new THREE.BoxGeometry(1.2, 0.3, 0.34);
          g.rotateY(Math.atan2(dir[0], dir[1]) - Math.PI / 2);
          g.translate(px, deckY + 0.15, pz);
          bucket.add(stoneMat, g);
        }
      }
    }

    // Landing slabs at each end so the deck transition is not a hard edge. They
    // sit 2 cm above the causeway deck to avoid coplanar flicker.
    for (const side of [-1, 1]) {
      const px = placed.center[0] + dir[0] * halfDeck * side;
      const pz = placed.center[1] + dir[1] * halfDeck * side;
      const g = new THREE.BoxGeometry(2.2, 0.26, spec.width + 0.8);
      g.rotateY(Math.atan2(dir[0], dir[1]) - Math.PI / 2);
      g.translate(px, deckY - 0.11, pz);
      bucket.add(pavingMat, g);
    }
  }

  const group = new THREE.Group();
  group.name = "causeway-props";
  bucket.flushInto(group, "causeway-");

  return {
    group,
    dispose: () => {
      group.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.geometry) m.geometry.dispose();
      });
      group.clear();
    },
  };
}

// ---------------------------------------------------------------------------
// Keep the pagoda footprint import meaningful for the tree-shaker and document
// that buildings never overlap the real Leifeng outline.
// ---------------------------------------------------------------------------

/** True when an XZ position falls inside the real Leifeng building footprint. */
export function insideLeifengFootprint(x: number, z: number, margin = 0): boolean {
  const ring = LEIFENG_FOOTPRINT;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i];
    const [xj, zj] = ring[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  if (inside) return true;
  if (margin <= 0) return false;
  for (let i = 1; i < ring.length; i++) {
    if (pointToSegment(x, z, ring[i - 1], ring[i]) < margin) return true;
  }
  return false;
}

export { distanceToFeature, railingGeometry, makeMesh };
