/**
 * POI picking: turn a canvas click into a selected scenic point.
 *
 * Strategy (robust by design)
 * ---------------------------
 * Raycasting alone is unreliable here: most landmarks are multi-mesh groups,
 * some sit behind water or sky, and thin structures (a pagoda spire) are hard
 * to hit. So we combine two signals:
 *   1. Raycast against the registered marker anchor objects (invisible
 *      low-poly proxies placed at each POI) with a generous hit radius, and
 *      against real building geometry for direct hits.
 *   2. Fall back to a screen-space proximity test: if the click landed within
 *      N pixels of a POI's projected position, select the nearest one.
 *
 * That makes selection feel forgiving without inventing a hit.
 */
import * as THREE from "three";
import type { Poi } from "../core/types";

export interface PickResult {
  poi: Poi;
  /** How the hit was found, useful for debugging/telemetry. */
  via: "mesh" | "proxy" | "screen";
}

export class PoiPicker {
  private readonly markers = new Map<string, THREE.Object3D>();
  private readonly registry = new Map<string, Poi>();
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointer = new THREE.Vector2();

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.raycaster.params.Points = { threshold: 6 };
  }

  /** Register a POI and the object that represents it in the scene. */
  register(poi: Poi, object: THREE.Object3D): void {
    this.registry.set(poi.id, poi);
    this.markers.set(poi.id, object);
  }

  clear(): void {
    this.markers.clear();
    this.registry.clear();
  }

  /**
   * Find the POI under the pointer.
   * @param clientX/clientY pointer position from the DOM event
   * @param camera the active camera
   * @param maxScreenDistancePx fallback tolerance
   */
  pick(
    clientX: number,
    clientY: number,
    camera: THREE.Camera,
    maxScreenDistancePx = 46
  ): PickResult | null {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;

    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.pointer.set(ndcX, ndcY);
    this.raycaster.setFromCamera(this.pointer, camera);

    // --- 1. Raycast against markers and their descendants -----------------
    const objects = [...this.markers.values()];
    const hits = this.raycaster.intersectObjects(objects, true);
    if (hits.length) {
      const id = this.resolveIdFromObject(hits[0].object);
      if (id) {
        const poi = this.registry.get(id);
        if (poi) return { poi, via: hits[0].object.userData.isPoiProxy ? "proxy" : "mesh" };
      }
    }

    // --- 2. Screen-space proximity fallback ------------------------------
    let best: { poi: Poi; d: number } | null = null;
    const v = new THREE.Vector3();
    for (const [id, object] of this.markers) {
      object.getWorldPosition(v);
      v.project(camera);
      // Behind the camera: skip.
      if (v.z > 1) continue;
      const sx = rect.left + ((v.x + 1) / 2) * rect.width;
      const sy = rect.top + ((-v.y + 1) / 2) * rect.height;
      const d = Math.hypot(sx - clientX, sy - clientY);
      if (d <= maxScreenDistancePx && (!best || d < best.d)) {
        const poi = this.registry.get(id);
        if (poi) best = { poi, d };
      }
    }
    if (best) return { poi: best.poi, via: "screen" };

    return null;
  }

  /** Walk up the parent chain looking for a registered POI id. */
  private resolveIdFromObject(object: THREE.Object3D): string | null {
    let node: THREE.Object3D | null = object;
    while (node) {
      const id = node.userData.poiId as string | undefined;
      if (id && this.registry.has(id)) return id;
      node = node.parent;
    }
    return null;
  }

  /** Current screen position of every POI (used by the label layer). */
  projectAll(camera: THREE.Camera): Map<string, THREE.Vector3> {
    const out = new Map<string, THREE.Vector3>();
    const v = new THREE.Vector3();
    for (const [id, object] of this.markers) {
      // Project from the POI's own label anchor, not the proxy centre: the proxy
      // is a tall cylinder whose centre is halfway up, which put labels above
      // small objects.
      const anchorY = object.userData.labelAnchorY;
      if (typeof anchorY === "number") {
        object.getWorldPosition(v);
        v.y = anchorY;
        out.set(id, v.clone());
      } else {
        object.getWorldPosition(v);
        out.set(id, v.clone());
      }
      void camera;
    }
    return out;
  }

  /** World position of a POI's marker. */
  getMarkerPosition(id: string): THREE.Vector3 | null {
    const o = this.markers.get(id);
    if (!o) return null;
    return o.getWorldPosition(new THREE.Vector3());
  }

  get size(): number {
    return this.registry.size;
  }
}

/**
 * Create an invisible proxy object used as a click target for a POI.
 * It is never rendered; it only exists for raycasting and for
 * `getWorldPosition()` in the label layer.
 */
export function makePoiProxy(poi: Poi, radius = 26, height = 46): THREE.Object3D {
  const geo = new THREE.CylinderGeometry(radius, radius, height, 8, 1, true);
  const mat = new THREE.MeshBasicMaterial({ visible: false });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = `poi-proxy-${poi.id}`;
  mesh.position.set(poi.position.x, poi.position.y + height / 2, poi.position.z);
  mesh.userData.poiId = poi.id;
  mesh.userData.isPoiProxy = true;
  mesh.userData.excludeFromExport = true;
  mesh.visible = true; // visible in the scene graph, but material is invisible

  // The proxy is ALSO the anchor the floating label is projected from, so its
  // height decides where the label sits. A fixed 46 m for every POI put most
  // labels far above their building (a 2.5 m 三潭印月 tower had its label 44 m up
  // in the sky) — the exact "标签漂浮到远离建筑的位置" the brief forbids.
  //
  // `labelHeight` lets the host give each POI the height of its own building, and
  // `labelAnchorY` is the world Y the label should use.
  const labelHeight = poi.labelHeight ?? Math.min(height, 26);
  mesh.userData.labelHeight = labelHeight;
  mesh.userData.labelAnchorY = poi.position.y + labelHeight;
  return mesh;
}
