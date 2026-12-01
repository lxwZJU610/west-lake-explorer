/**
 * PoiLabels — floating HTML labels projected from world space.
 *
 * Why not CSS2DRenderer?
 * ---------------------
 * `three/examples/jsm/renderers/CSS2DRenderer.js` would drag in another
 * examples import and its own render pass. We already own an overlay layer, so
 * a small manual projection is both lighter and easier to control: we can
 * clamp to the viewport, fade near the edges and dim labels behind the camera.
 *
 * Per-frame contract
 * ------------------
 * `update()` is called once per rendered frame. It must be allocation-light;
 * only the transform/opacity of existing nodes changes, never the DOM shape.
 */

import {
  Matrix4,
  Vector3,
  type Camera,
} from "three";

/** Minimal POI shape this module needs. */
export interface LabelPoi {
  id: string;
  name: string;
}

/** Tuning constants for the projection. */
const FADE_IN_PX = 46; // Fully transparent at the screen edge, opaque past this.
const MIN_SCALE = 0.86;
const MAX_SCALE = 1.06;
const NEAR_CLIP = 0.1; // Don't fight the camera's near plane.

interface LabelEntry {
  id: string;
  /** The outer node carrying the transform. */
  node: HTMLDivElement;
  /** Cached world position supplied by the host. */
  position: Vector3;
  /** Last applied opacity, so we can skip redundant style writes. */
  lastOpacity: number;
  lastTransform: string;
}

/** Approximate rendered label size in css pixels, used for collision avoidance. */
const LABEL_BOX_W = 96;
const LABEL_BOX_H = 22;

export class PoiLabels {
  private readonly container: HTMLElement;
  private readonly entries: LabelEntry[] = [];
  private readonly byId = new Map<string, LabelEntry>();

  private visible = true;
  private activeId: string | null = null;

  /** Scratch objects — reused every frame to avoid GC churn. */
  private readonly projScreen = new Matrix4();
  private readonly clipVec = new Vector3();
  private readonly viewVec = new Vector3();

  /** Last viewport size, used to skip layout reads on unchanged frames. */
  private lastWidth = 0;
  private lastHeight = 0;

  /**
   * Far-plane distance in view space, refreshed each frame from the camera.
   * Points at or beyond it are treated as off-screen.
   */
  private farDistance = 1e6;

  constructor(container: HTMLElement) {
    this.container = container;
  }

  /**
   * (Re)build the label nodes. Any previous labels are removed.
   * `positions` is filled by the host through `update()`.
   */
  setPois(pois: LabelPoi[]): void {
    this.dispose();
    this.byId.clear();

    const fragment = document.createDocumentFragment();

    for (const poi of pois) {
      const node = document.createElement("div");
      node.className = "poi-label";
      node.dataset.poiId = poi.id;
      node.textContent = poi.name;
      // Start hidden; the first `update()` positions and reveals it.
      node.style.opacity = "0";

      const entry: LabelEntry = {
        id: poi.id,
        node,
        position: new Vector3(),
        lastOpacity: -1,
        lastTransform: "",
      };

      this.entries.push(entry);
      this.byId.set(poi.id, entry);
      fragment.appendChild(node);
    }

    this.container.appendChild(fragment);
  }

  /**
   * Project every POI into screen space and place its label.
   *
   * `positions` maps POI id -> world position. Ids without a position are
   * hidden rather than left at a stale location.
   */
  update(
    camera: Camera,
    canvas: HTMLCanvasElement,
    positions: Map<string, Vector3>,
    /**
     * Optional occlusion test: return false to hide a label whose landmark is
     * behind terrain or a building. Stage four requires labels to respond to
     * occlusion, and without this a pagoda hidden behind a hill still had a
     * label floating over the ridge.
     */
    isVisibleAt?: (id: string, world: Vector3) => boolean
  ): void {
    if (this.entries.length === 0) return;

    // The label layer spans the whole viewport, so clientWidth is the right
    // measure (the canvas may be a fraction smaller under CSS letterboxing).
    const width = this.container.clientWidth || canvas.clientWidth;
    const height = this.container.clientHeight || canvas.clientHeight;
    if (width === 0 || height === 0) return;

    if (width !== this.lastWidth || height !== this.lastHeight) {
      this.lastWidth = width;
      this.lastHeight = height;
    }

    this.projScreen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);

    // Track the camera's far plane so distant POIs are culled rather than
    // clamped to the viewport edge. Falls back to a large default for cameras
    // without a `far` property (e.g. a plain Camera).
    const far = (camera as Camera & { far?: number }).far;
    this.farDistance = typeof far === "number" && Number.isFinite(far) && far > 0 ? far : 1e6;

    const halfW = width * 0.5;
    const halfH = height * 0.5;

    /** Labels that survived culling, for the collision pass afterwards. */
    const placed: { entry: LabelEntry; x: number; y: number; scale: number; opacity: number }[] = [];

    for (const entry of this.entries) {
      const world = positions.get(entry.id);

      if (!this.visible || !world) {
        this.apply(entry, 0, null);
        continue;
      }

      // Cache so hovering/clicking can reuse the last known point if needed.
      entry.position.copy(world);

      // View-space depth first: a point behind the eye must be rejected before
      // the perspective divide, otherwise it mirrors back into the frame.
      const viewZ = this.viewVec.copy(world).applyMatrix4(camera.matrixWorldInverse).z;
      if (viewZ > -NEAR_CLIP) {
        this.apply(entry, 0, null);
        continue;
      }

      // Far-plane rejection is done in view space, NOT on clip z: three.js
      // clamps clip z to exactly 1.0 at and beyond the far plane, so a `> 1`
      // test would let every distant point through. `Math.abs(viewZ)` is the
      // true distance from the camera along its forward axis.
      if (-viewZ >= this.farDistance) {
        this.apply(entry, 0, null);
        continue;
      }

      this.clipVec.copy(world).applyMatrix4(this.projScreen);

      const ndcX = this.clipVec.x;
      const ndcY = this.clipVec.y;

      // Guard against a degenerate projection producing non-finite coordinates.
      if (!Number.isFinite(ndcX) || !Number.isFinite(ndcY)) {
        this.apply(entry, 0, null);
        continue;
      }

      let x = ndcX * halfW + halfW;
      let y = -ndcY * halfH + halfH;

      // Clamp to the viewport with a small inset, and record whether we had to.
      const inset = 34;
      const clampedX = Math.min(width - inset, Math.max(inset, x));
      const clampedY = Math.min(height - inset, Math.max(inset + 18, y));
      const clamped = clampedX !== x || clampedY !== y;
      x = clampedX;
      y = clampedY;

      // Fade out as a label approaches the screen edge, so the clamp reads as
      // "off-screen" rather than as a label glued to the border.
      const edgeDist = Math.min(x, width - x, y, height - y);
      let opacity = Math.min(1, edgeDist / FADE_IN_PX);
      if (clamped) opacity *= 0.55;

      // Occlusion: a landmark behind a hill must not keep a label over the ridge.
      if (isVisibleAt && !isVisibleAt(entry.id, world)) {
        this.apply(entry, 0, null);
        continue;
      }

      // Distance scaling: nearer labels read slightly larger, far ones smaller.
      const distance = camera.position.distanceTo(world);
      const scale = Math.min(
        MAX_SCALE,
        Math.max(MIN_SCALE, 1.06 - Math.min(distance, 4000) / 4000 * 0.2)
      );

      this.apply(entry, opacity, { x, y, scale, clamped });
      placed.push({ entry, x, y, scale, opacity });
    }

    // COLLISION-AVOIDANCE PASS.
    //
    // Labels were previously placed independently, so two landmarks in the same
    // part of the screen overlapped and became unreadable (very visible at the
    // north-west corner of the default panorama, where 平湖秋月 and 曲院风荷
    // collided). Nearer labels keep their slot; a colliding farther label is
    // pushed vertically to the first free gap.
    const boxes: { x: number; y: number; w: number; h: number }[] = [];
    placed.sort((a, b) => a.scale - b.scale); // nearest first (scale is inverse-distance)
    for (const p of placed) {
      const w = LABEL_BOX_W * p.scale;
      const h = LABEL_BOX_H * p.scale;
      const overlaps = (yy: number): boolean =>
        boxes.some((b) => Math.abs(b.x - p.x) < (b.w + w) / 2 && Math.abs(b.y - yy) < (b.h + h) / 2);
      let yy = p.y;
      let tries = 0;
      while (overlaps(yy) && tries < 6) {
        yy += h + 2;
        tries++;
      }
      if (tries >= 6) {
        // No room: hide rather than pile up.
        this.apply(p.entry, 0, null);
        continue;
      }
      if (yy !== p.y) {
        // Re-place the node itself; `apply` already wrote the un-collided
        // transform, so write the adjusted one directly and reset the cache so
        // the next frame recomputes rather than skipping.
        p.entry.node.style.transform =
          `translate(-50%, -50%) translate(${p.x}px, ${yy}px) scale(${p.scale})`;
        p.entry.lastTransform = "";
      }
      boxes.push({ x: p.x, y: yy, w, h });
    }
  }

  /** Write a computed placement onto one label, skipping redundant style work. */
  private apply(
    entry: LabelEntry,
    opacity: number,
    placement: { x: number; y: number; scale: number; clamped: boolean } | null
  ): void {
    const node = entry.node;

    // Round to whole pixels: sub-pixel transforms make text blurry.
    const transform = placement
      ? `translate3d(${Math.round(placement.x)}px, ${Math.round(placement.y)}px, 0) translate(-50%, -100%) scale(${placement.scale.toFixed(3)})`
      : entry.lastTransform;

    if (transform !== entry.lastTransform && placement) {
      node.style.transform = transform;
      entry.lastTransform = transform;
    }

    // Snap tiny opacities to zero so the compositor can drop the layer.
    const finalOpacity = opacity < 0.02 ? 0 : opacity;
    if (Math.abs(finalOpacity - entry.lastOpacity) > 0.01) {
      node.style.opacity = finalOpacity.toFixed(2);
      entry.lastOpacity = finalOpacity;
    }

    if (placement) {
      // `visibility` keeps fully faded labels out of hit-testing.
      node.style.visibility = finalOpacity > 0 ? "visible" : "hidden";
      if (placement.clamped) node.classList.add("is-clamped");
      else node.classList.remove("is-clamped");
    } else {
      node.style.visibility = "hidden";
      node.classList.remove("is-clamped");
    }
  }

  /** Show or hide every label without rebuilding the nodes. */
  setVisible(v: boolean): void {
    if (this.visible === v) return;
    this.visible = v;
    if (!v) {
      for (const entry of this.entries) {
        entry.node.style.visibility = "hidden";
        entry.node.style.opacity = "0";
        entry.lastOpacity = 0;
      }
    }
  }

  isVisible(): boolean {
    return this.visible;
  }

  /** Highlight one label, or clear the highlight with `null`. */
  setActive(id: string | null): void {
    if (this.activeId === id) return;

    if (this.activeId !== null) {
      this.byId.get(this.activeId)?.node.classList.remove("is-active");
    }

    this.activeId = id;

    if (id !== null) {
      this.byId.get(id)?.node.classList.add("is-active");
    }
  }

  /** The element for one POI, so the host can attach a click handler. */
  getElement(id: string): HTMLElement | undefined {
    return this.byId.get(id)?.node;
  }

  /** Invoke `handler` when a label is clicked; returns an unsubscribe function. */
  onLabelClick(handler: (id: string) => void): () => void {
    const listeners: Array<[HTMLDivElement, (ev: Event) => void]> = [];

    for (const entry of this.entries) {
      const listener = (ev: Event): void => {
        ev.stopPropagation();
        handler(entry.id);
      };
      entry.node.addEventListener("click", listener);
      listeners.push([entry.node, listener]);
    }

    return () => {
      for (const [node, listener] of listeners) {
        node.removeEventListener("click", listener);
      }
      listeners.length = 0;
    };
  }

  /** Number of labels currently managed. */
  get count(): number {
    return this.entries.length;
  }

  /** Remove every label node and drop all state. */
  dispose(): void {
    for (const entry of this.entries) {
      entry.node.remove();
    }
    this.entries.length = 0;
    this.byId.clear();
    this.activeId = null;
    this.lastWidth = 0;
    this.lastHeight = 0;
  }
}
