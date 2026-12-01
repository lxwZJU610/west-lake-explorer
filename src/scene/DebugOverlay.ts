/**
 * Debug overlay — toggleable geographic markers used to verify the scene
 * against the real world.
 *
 * Stage one of the project is judged on geography: is the lake really the shape
 * of West Lake, are 苏堤/白堤 really where they are on the map, are the
 * landmarks on the right bank at the right scale? Eyeballing a pretty render
 * cannot answer that, so this module draws the *reference geometry* into the
 * 3D scene itself, on top of the rendered world:
 *
 *   shoreline   the OSM lake polygon (outer ring + island holes) at lake level,
 *               drawn with depth testing off so it stays visible even where the
 *               terrain covers it — which is exactly the comparison you want.
 *   causeways   the chained 苏堤 / 白堤 / 孤山路 centrelines, a cross bar over
 *               every bridge span, and a marker at each scenic anchor.
 *   landmarks   a pin at every scenic point.
 *   grid        500 m reference grid over the lake basin for reading distances.
 *
 * All of it is off by default, excluded from GLB export, and cheap (a few
 * thousand unlit triangles at most). Toggle from the browser console via
 * `__WEST_LAKE__.debug.setLayer("shoreline", true)`, or press Shift+M to cycle
 * the layers.
 */
import * as THREE from "three";

import { LAKE_SHORELINE } from "../data/geodata.generated";
import { CAUSEWAYS } from "../data/causeways";
import { CAUSEWAY_DECKS } from "../terrain/Terrain";
import { POIS } from "../config/pois";
import type { Point2 } from "../core/types";

export type DebugLayerName = "shoreline" | "causeways" | "landmarks" | "grid";

export const DEBUG_LAYER_NAMES: DebugLayerName[] = [
  "shoreline",
  "causeways",
  "landmarks",
  "grid",
];

/** Human labels for the console / acceptance report. */
export const DEBUG_LAYER_LABELS: Record<DebugLayerName, string> = {
  shoreline: "湖岸线（OSM relation 2308774）",
  causeways: "苏堤/白堤中心线与桥位",
  landmarks: "景点锚点",
  grid: "500 米网格",
};

export interface DebugOverlayResult {
  /** Add once to the scene. Carries `excludeFromExport`. */
  group: THREE.Group;
  /** Turn one layer on/off. */
  setLayer: (name: DebugLayerName, visible: boolean) => void;
  /** Turn every layer on/off. */
  setAll: (visible: boolean) => void;
  /** Whether a layer is currently drawn. */
  isVisible: (name: DebugLayerName) => boolean;
  /** Names of the layers currently on. */
  visibleLayers: () => DebugLayerName[];
  /** Marker counts per layer, for the acceptance report. */
  counts: () => Record<string, number>;
  dispose: () => void;
}

/** Colours are deliberately far outside the natural palette so they read as UI. */
const COLOURS: Record<DebugLayerName, number> = {
  shoreline: 0x00e5ff,
  causeways: 0xff9a00,
  landmarks: 0xff2d6f,
  grid: 0x9aa7b4,
};

/**
 * Build a flat ribbon mesh along a horizontal polyline.
 *
 * `LineBasicMaterial` ignores `linewidth` on virtually every WebGL
 * implementation, so a "line" is one pixel wide and disappears in a screenshot.
 * A ribbon keeps a constant world-space width, which is what the acceptance
 * renders need.
 */
function ribbonGeometry(points: Point2[], width: number, y: number): THREE.BufferGeometry | null {
  if (points.length < 2) return null;
  const half = width / 2;
  const positions: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i < points.length; i++) {
    const prev = points[Math.max(0, i - 1)];
    const next = points[Math.min(points.length - 1, i + 1)];
    let dx = next[0] - prev[0];
    let dz = next[1] - prev[1];
    const len = Math.hypot(dx, dz) || 1;
    dx /= len;
    dz /= len;
    // Perpendicular in the ground plane.
    const nx = -dz * half;
    const nz = dx * half;
    positions.push(points[i][0] + nx, y, points[i][1] + nz);
    positions.push(points[i][0] - nx, y, points[i][1] - nz);
    if (i > 0) {
      const a = (i - 1) * 2;
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}

/**
 * A vertical pin with a cross bar at the top: two crossed quads, so the marker
 * is visible from every horizontal azimuth without billboarding.
 */
function pinGeometry(
  x: number,
  z: number,
  baseY: number,
  height: number,
  size: number
): THREE.BufferGeometry {
  const top = baseY + height;
  const positions = [
    // Vertical quad facing along Z.
    x - size, baseY, z, x + size, baseY, z, x - size, top, z, x + size, top, z,
    // Crossing vertical quad, facing along X.
    x, baseY, z - size, x, baseY, z + size, x, top, z - size, x, top, z + size,
    // Horizontal cross bar at the top (makes the pin visible from above).
    x - size * 2, top, z, x + size * 2, top, z, x, top, z - size * 2, x, top, z + size * 2,
  ];
  const indices = [0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 8, 11, 10, 8, 9, 11];
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}

/** Shared material setup: unlit, always on top, unaffected by fog. */
function markerMaterial(colour: number, opacity: number): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({
    color: colour,
    transparent: true,
    opacity,
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: false,
    toneMapped: false,
  });
}

/**
 * Minimal position-only geometry merge. The project already uses
 * `BufferGeometryUtils` elsewhere, but every geometry here is indexed and
 * position-only, so merging locally avoids pulling the util into the module.
 */
function mergeAll(geos: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const positions: number[] = [];
  const indices: number[] = [];
  let offset = 0;
  for (const g of geos) {
    const pos = g.getAttribute("position") as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      positions.push(pos.getX(i), pos.getY(i), pos.getZ(i));
    }
    const index = g.getIndex();
    if (index) {
      for (let i = 0; i < index.count; i++) indices.push(index.getX(i) + offset);
    } else {
      for (let i = 0; i < pos.count; i++) indices.push(i + offset);
    }
    offset += pos.count;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}

/** Merge a list of geometries into one mesh, disposing the inputs. */
function mergedMesh(
  name: string,
  geos: THREE.BufferGeometry[],
  material: THREE.Material,
  renderOrder = 1000
): THREE.Mesh {
  const merged = mergeAll(geos);
  for (const g of geos) g.dispose();
  const mesh = new THREE.Mesh(merged, material);
  mesh.name = name;
  mesh.renderOrder = renderOrder;
  // The overlay is drawn on top of everything and must never be culled by a
  // stale bounding sphere after the camera moves.
  mesh.frustumCulled = false;
  // START HIDDEN.
  //
  // `group.visible` is false while no layer is enabled, so these meshes were not
  // actually drawn — but their own `visible` flag said `true`, disagreeing with
  // `isVisible()` (which reads the `state` map, initialised to false). Two sources
  // of truth that disagreed is a defect in itself: any future code that renders or
  // inspects the overlay without consulting `state` would see the wrong answer.
  //
  // It is also what broke the stage-one acceptance assertion: it counts children
  // whose `visible` is true and expects the 3 layers the test just enabled, but
  // `debug-grid` was counted as a 4th.
  mesh.visible = false;
  return mesh;
}

/** Point at a fraction of a polyline's arc length. */
function pointAtFraction(line: Point2[], fraction: number): Point2 {
  let total = 0;
  for (let i = 1; i < line.length; i++) {
    total += Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]);
  }
  let want = Math.min(1, Math.max(0, fraction)) * total;
  for (let i = 1; i < line.length; i++) {
    const seg = Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]);
    if (want <= seg || i === line.length - 1) {
      const t = seg === 0 ? 0 : want / seg;
      return [
        line[i - 1][0] + (line[i][0] - line[i - 1][0]) * t,
        line[i - 1][1] + (line[i][1] - line[i - 1][1]) * t,
      ];
    }
    want -= seg;
  }
  return line[line.length - 1];
}

/** Unit tangent and normal of a polyline at a fraction of its arc length. */
function localFrame(pts: Point2[], fraction: number): [Point2, Point2] {
  const p = pointAtFraction(pts, fraction);
  const q = pointAtFraction(pts, Math.min(1, fraction + 0.01));
  let tx = q[0] - p[0];
  let tz = q[1] - p[1];
  const len = Math.hypot(tx, tz) || 1;
  tx /= len;
  tz /= len;
  return [
    [tx, tz],
    [-tz, tx],
  ];
}

/**
 * Fractions along the chained centreline where a bridge span crosses.
 *
 * The gaps recorded by `tools/derive-causeways.mjs` are the bridge spans, and
 * in the merged centreline each one is exactly one segment whose length equals
 * the gap. Matching segments back to gaps therefore locates every bridge
 * precisely, without re-deriving the piece boundaries.
 */
function bridgeSpanFractions(line: {
  centreline: { x: number; z: number }[];
  gaps: number[];
}): number[] {
  const pts: Point2[] = line.centreline.map((p) => [p.x, p.z]);
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  }
  if (total === 0) return [];

  const open = line.gaps.map((g, i) => ({ gap: g, index: i })).filter((g) => g.gap > 1);
  const fractions: number[] = [];
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const seg = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    if (open.length) {
      const hit = open.findIndex((g) => Math.abs(g.gap - seg) < 0.15);
      if (hit >= 0) {
        open.splice(hit, 1);
        fractions.push((acc + seg * 0.5) / total);
      }
    }
    acc += seg;
  }
  return fractions;
}

/**
 * Build the overlay.
 *
 * @param opts.shorelineHeight Y of the shoreline ribbon (just above the water).
 */
export function buildDebugOverlay(opts: { shorelineHeight?: number } = {}): DebugOverlayResult {
  const shorelineY = opts.shorelineHeight ?? 0.9;
  const group = new THREE.Group();
  group.name = "debug-overlay";
  group.visible = false;
  // Helpers must never end up in an exported GLB.
  group.userData.excludeFromExport = true;

  const materials: THREE.Material[] = [];
  const layers = new Map<DebugLayerName, THREE.Object3D>();
  const counts: Record<string, number> = {};

  // -------------------------------------------------------------------------
  // 1. Shoreline — the real OSM lake polygon.
  // -------------------------------------------------------------------------
  {
    const geos: THREE.BufferGeometry[] = [];
    const rings = [...LAKE_SHORELINE.outer, ...LAKE_SHORELINE.holes];
    for (const ring of rings) {
      const closed: Point2[] = [...ring, ring[0]];
      const g = ribbonGeometry(closed, 9, shorelineY);
      if (g) geos.push(g);
    }
    const mat = markerMaterial(COLOURS.shoreline, 0.85);
    materials.push(mat);
    const mesh = mergedMesh("debug-shoreline", geos, mat);
    group.add(mesh);
    layers.set("shoreline", mesh);
    counts.shoreline = rings.length;
  }

  // -------------------------------------------------------------------------
  // 2. Causeways — chained centrelines from OSM, bridge spans, scenic anchors.
  // -------------------------------------------------------------------------
  {
    const geos: THREE.BufferGeometry[] = [];
    let bridges = 0;
    for (const deck of CAUSEWAY_DECKS) {
      const line = CAUSEWAYS[deck.key];
      if (!line) continue;
      const pts: Point2[] = line.centreline.map((p) => [p.x, p.z]);
      const deckY = deck.height + 0.6;

      // Centreline, drawn just above the deck surface.
      const centre = ribbonGeometry(pts, 4, deckY);
      if (centre) geos.push(centre);

      // A cross bar across the causeway over every closed bridge span.
      for (const fraction of bridgeSpanFractions(line)) {
        const [bx, bz] = pointAtFraction(pts, fraction);
        const [, normal] = localFrame(pts, fraction);
        const cross = ribbonGeometry(
          [
            [bx - normal[0] * 36, bz - normal[1] * 36],
            [bx + normal[0] * 36, bz + normal[1] * 36],
          ],
          3.5,
          deckY + 0.3
        );
        if (cross) {
          geos.push(cross);
          bridges++;
        }
      }

      // Scenic anchor marker: a fat square at the arc-length midpoint.
      const mid = ribbonGeometry(
        [
          [line.midpoint.x - 24, line.midpoint.z],
          [line.midpoint.x + 24, line.midpoint.z],
        ],
        18,
        deckY + 0.6
      );
      if (mid) geos.push(mid);
    }
    const mat = markerMaterial(COLOURS.causeways, 0.95);
    materials.push(mat);
    const mesh = mergedMesh("debug-causeways", geos, mat);
    group.add(mesh);
    layers.set("causeways", mesh);
    counts.causeways = bridges;
  }

  // -------------------------------------------------------------------------
  // 3. Landmarks — one pin per scenic point.
  // -------------------------------------------------------------------------
  {
    const geos: THREE.BufferGeometry[] = [];
    for (const poi of POIS) {
      geos.push(pinGeometry(poi.position.x, poi.position.z, poi.position.y, 70, 5));
    }
    const mat = markerMaterial(COLOURS.landmarks, 0.95);
    materials.push(mat);
    const mesh = mergedMesh("debug-landmarks", geos, mat);
    group.add(mesh);
    layers.set("landmarks", mesh);
    counts.landmarks = POIS.length;
  }

  // -------------------------------------------------------------------------
  // 4. 500 m reference grid.
  // -------------------------------------------------------------------------
  {
    const half = 4000;
    const step = 500;
    const geos: THREE.BufferGeometry[] = [];
    let lines = 0;
    for (let v = -half; v <= half; v += step) {
      const a = ribbonGeometry(
        [
          [-half, v],
          [half, v],
        ],
        2.5,
        0.6
      );
      const b = ribbonGeometry(
        [
          [v, -half],
          [v, half],
        ],
        2.5,
        0.6
      );
      if (a) {
        geos.push(a);
        lines++;
      }
      if (b) {
        geos.push(b);
        lines++;
      }
    }
    const mat = markerMaterial(COLOURS.grid, 0.22);
    materials.push(mat);
    const mesh = mergedMesh("debug-grid", geos, mat, 999);
    group.add(mesh);
    layers.set("grid", mesh);
    counts.grid = lines;
  }

  const state = new Map<DebugLayerName, boolean>(DEBUG_LAYER_NAMES.map((n) => [n, false]));

  const api: DebugOverlayResult = {
    group,
    setLayer(name, visible) {
      const obj = layers.get(name);
      if (!obj) return;
      obj.visible = visible;
      state.set(name, visible);
      group.visible = DEBUG_LAYER_NAMES.some((n) => state.get(n) === true);
    },
    setAll(visible) {
      for (const name of DEBUG_LAYER_NAMES) api.setLayer(name, visible);
    },
    isVisible(name) {
      return state.get(name) === true;
    },
    visibleLayers() {
      return DEBUG_LAYER_NAMES.filter((n) => state.get(n) === true);
    },
    counts: () => ({ ...counts }),
    dispose() {
      group.traverse((o) => {
        if (o instanceof THREE.Mesh) o.geometry.dispose();
      });
      for (const m of materials) m.dispose();
    },
  };
  return api;
}
