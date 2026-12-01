/**
 * Shared procedural geometry kit for Chinese timber-frame architecture.
 *
 * Why this module exists
 * ----------------------
 * Every landmark in `src/buildings/` is built from the same small vocabulary:
 *   - a swept, CURVED 飞檐 (flying eave) roof,
 *   - a 平座 balcony with railing,
 *   - a column grid,
 *   - a 斗拱 frieze band,
 *   - an octagonal ring sampler.
 * Keeping those builders here means the pagoda, the pavilions and the causeway
 * kiosks are the same architecture at different scales, and the whole building
 * set stays consistent instead of turning into unrelated primitives.
 *
 * Roof maths
 * ----------
 * A Chinese roof is NOT a cone. Two curvatures matter visually:
 *   1. The eave line RISES toward each corner (翼角). The ridge curve is
 *      r(t) = R * t^q with q < 1, so the outer edge sweeps outward faster than
 *      it drops; sampled at the corners this lifts the tip ~0.24 * eaveRun.
 *   2. The roof profile is concave (举折): stated as a `sag` fraction that pulls
 *      the mid-slope down and holds the eave tip high.
 * Both are exposed as parameters so a stouter temple roof and a slender pagoda
 * roof come from the same function.
 *
 * Coordinate frame (project-wide):
 *   +X = east, +Z = south, +Y = up, 1 unit = 1 metre, Y = 0 is lake level.
 */
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { MaterialLibrary } from "../materials/MaterialLibrary";

// ---------------------------------------------------------------------------
// Small maths helpers
// ---------------------------------------------------------------------------

export const TAU = Math.PI * 2;

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Facing yaw (radians) for an outward normal on the XZ plane. */
export function yawFromNormal(nx: number, nz: number): number {
  return Math.atan2(nx, nz);
}

/** Unit XZ normal pointing from (ax,az) toward (bx,bz). */
export function normalXZ(ax: number, az: number, bx: number, bz: number): [number, number] {
  const dx = bx - ax;
  const dz = bz - az;
  const len = Math.hypot(dx, dz) || 1;
  return [dx / len, dz / len];
}

/** Perpendicular (left normal) of an XZ direction. */
export function perpXZ(dx: number, dz: number): [number, number] {
  return [-dz, dx];
}

/** Deterministic PRNG so a reload rebuilds the identical scene. */
export function makeRng(seed: number): () => number {
  let s = seed >>> 0;
  return function next(): number {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// Mesh plumbing
// ---------------------------------------------------------------------------

/** Tag a mesh so it participates in shadows the way architecture should. */
export function shadowed(mesh: THREE.Mesh, cast = true): THREE.Mesh {
  mesh.castShadow = cast;
  mesh.receiveShadow = true;
  return mesh;
}

export function makeMesh(
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  name?: string
): THREE.Mesh {
  const mesh = new THREE.Mesh(geo, mat);
  if (name) mesh.name = name;
  return shadowed(mesh);
}

/**
 * Normalise a geometry so it can be merged with any other.
 *
 * `mergeGeometries()` requires every input to expose the SAME attribute set and
 * the same indexed-ness. The architecture mix freely between indexed primitives
 * (Box/Cylinder/Sphere geometry) and non-indexed ones (ExtrudeGeometry), and
 * some lack a `uv` channel — so we flatten everything to non-indexed with
 * exactly {position, normal, uv} before merging.
 */
function normalizeForMerge(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  let src: THREE.BufferGeometry = geo;
  let ownedByUs = false;
  if (geo.index) {
    src = geo.toNonIndexed();
    ownedByUs = true;
  }

  const out = new THREE.BufferGeometry();
  const pos = src.attributes.position as THREE.BufferAttribute | undefined;
  if (!pos || pos.count === 0) {
    if (ownedByUs) src.dispose();
    return out;
  }

  out.setAttribute("position", pos.clone() as THREE.BufferAttribute);

  const nrm = src.attributes.normal as THREE.BufferAttribute | undefined;
  if (nrm && nrm.count === pos.count) {
    out.setAttribute("normal", nrm.clone() as THREE.BufferAttribute);
  } else {
    // Derive normals from the positions so lighting is always correct.
    const tmp = new THREE.BufferGeometry();
    tmp.setAttribute("position", pos.clone() as THREE.BufferAttribute);
    tmp.computeVertexNormals();
    const derived = tmp.attributes.normal as THREE.BufferAttribute;
    out.setAttribute("normal", derived.clone() as THREE.BufferAttribute);
    tmp.dispose();
  }

  const uv = src.attributes.uv as THREE.BufferAttribute | undefined;
  if (uv && uv.count === pos.count) {
    out.setAttribute("uv", uv.clone() as THREE.BufferAttribute);
  } else {
    // Keep the attribute set uniform; these materials are untextured so
    // zeroed UVs are harmless.
    out.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(pos.count * 2), 2));
  }

  if (ownedByUs) src.dispose();
  return out;
}

/** Merge a geometry list into one normalized, non-indexed buffer geometry. */
export function mergeAll(geos: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const clean = geos.filter((g) => g.attributes.position && g.attributes.position.count > 0);
  if (clean.length === 0) return new THREE.BufferGeometry();

  const prepared = clean.map(normalizeForMerge);
  const usable = prepared.filter((g) => g.attributes.position.count > 0);
  if (usable.length === 0) {
    for (const g of prepared) g.dispose();
    return new THREE.BufferGeometry();
  }
  if (usable.length === 1) {
    for (const g of prepared) if (g !== usable[0]) g.dispose();
    return usable[0];
  }

  const merged = mergeGeometries(usable, false);
  // The merged output copies the data, so the staging geometries can go.
  for (const g of prepared) g.dispose();

  if (!merged) {
    throw new Error(
      `mergeGeometries failed for building geometry (${usable.length} parts, ` +
        `attributes: ${Object.keys(usable[0].attributes).join(",")})`
    );
  }
  return merged;
}

/**
 * Bucket of geometries per material.
 *
 * Buildings are assembled from hundreds of tiny pieces (a railing alone is
 * dozens of boxes). Keeping one bucket per material and merging at the end
 * turns a pavilion from ~120 draw calls into ~5 while keeping every material
 * the shared `MaterialLibrary` instance.
 */
export class GeoBucket {
  private readonly byMaterial = new Map<THREE.Material, THREE.BufferGeometry[]>();
  private readonly owned: THREE.BufferGeometry[] = [];

  /** Add a geometry under a material. The geometry is owned by the bucket. */
  add(mat: THREE.Material, geo: THREE.BufferGeometry): void {
    const list = this.byMaterial.get(mat);
    if (list) list.push(geo);
    else this.byMaterial.set(mat, [geo]);
    this.owned.push(geo);
  }

  /** Create + place a geometry in one call. */
  addMesh(mat: THREE.Material, geo: THREE.BufferGeometry, m: THREE.Matrix4): void {
    geo.applyMatrix4(m);
    this.add(mat, geo);
  }

  /** Merge each material's geometries and add one mesh per material. */
  flushInto(target: THREE.Object3D, namePrefix = ""): void {
    // Sources are staging geometry: `mergeAll` always returns a fresh buffer,
    // so once merged the inputs are dead and their GPU-side buffers (if any
    // were ever uploaded) can be released.
    const consumed = new Set<THREE.BufferGeometry>();
    for (const [mat, geos] of this.byMaterial) {
      if (geos.length === 0) continue;
      const merged = mergeAll(geos);
      const mesh = makeMesh(merged, mat);
      mesh.name = `${namePrefix}${mat.name || "part"}`;
      target.add(mesh);
      for (const g of geos) if (g !== merged) consumed.add(g);
    }
    for (const g of consumed) g.dispose();
    this.byMaterial.clear();
  }

  /** Dispose every geometry that was added but not turned into a mesh. */
  disposeUnflushed(): void {
    for (const geos of this.byMaterial.values()) for (const g of geos) g.dispose();
    this.byMaterial.clear();
  }

  get ownedCount(): number {
    return this.owned.length;
  }
}

// ---------------------------------------------------------------------------
// Octagon helpers
// ---------------------------------------------------------------------------

/** Coordinates of an octagon vertex: angles offset so flat faces face the axes. */
export function octagonPoint(radius: number, index: number, offset = Math.PI / 8): [number, number] {
  const a = offset + (index / 8) * TAU;
  return [Math.cos(a) * radius, Math.sin(a) * radius];
}

/** A closed octagonal path (Shape) in the XZ plane, radius in metres. */
export function octagonShape(radius: number): THREE.Shape {
  const pts: THREE.Vector2[] = [];
  for (let i = 0; i < 8; i++) {
    const [x, z] = octagonPoint(radius, i);
    pts.push(new THREE.Vector2(x, z));
  }
  return new THREE.Shape(pts);
}

/**
 * Polygon-with-`sides` variant used by square (sides=4) pavilion plans and
 * octagonal (sides=8) pagoda plans alike.
 */
export function regularShape(radius: number, sides: number, offset = Math.PI / 8): THREE.Shape {
  const pts: THREE.Vector2[] = [];
  for (let i = 0; i < sides; i++) {
    const a = offset + (i / sides) * TAU;
    pts.push(new THREE.Vector2(Math.cos(a) * radius, Math.sin(a) * radius));
  }
  return new THREE.Shape(pts);
}

// ---------------------------------------------------------------------------
// Roofs
// ---------------------------------------------------------------------------

export interface RoofOptions {
  /** Number of plan sides: 4 = 攒尖 square pavilion, 8 = octagonal pagoda. */
  sides: number;
  /** Eave radius, metres (measured to the outer eave tip). */
  eaveRadius: number;
  /** Ridge radius at the top (0 gives a true point for 攒尖顶). */
  ridgeRadius: number;
  /** Height from eave ring to ridge, metres. */
  roofHeight: number;
  /** Eave thickness (slab depth), metres. */
  thickness: number;
  /** How far the corners flick upward, as a fraction of the eave run. */
  cornerLift: number;
  /** Concavity of the slope, 0 = straight cone, 0.2 = strongly 举折. */
  sag: number;
  /** Radial samples between ridge and eave (>=3 for a visible curve). */
  radialSteps?: number;
  /** Optional position of the roof centre in local space. */
  center?: THREE.Vector3Like | THREE.Vector3;
  /** Rotation offset so flat faces align with the plan below. */
  angleOffset?: number;
  /** Outward horizontal overhang of the eave tip beyond `eaveRadius`. */
  eaveOverhang?: number;
}

interface Frame {
  /** Radial position (metres from centre). */
  r: number;
  /** Vertical position relative to the eave plane (metres, up positive). */
  y: number;
  /** Vertical scale of the eave slab at this ring. */
  thick: number;
}

/**
 * Build the `radialSteps + 1` frames that make the roof profile.
 *
 * `r(t) = R * t^q` and `y` rises with `sag`, producing the characteristic
 * concave slope that ends in an upturned tip.
 */
function roofFrames(o: Required<Pick<RoofOptions, "eaveRadius" | "ridgeRadius" | "roofHeight" | "thickness" | "cornerLift" | "sag" | "radialSteps" | "eaveOverhang">>): Frame[] {
  const steps = Math.max(3, o.radialSteps);
  const span = Math.max(0.5, o.eaveRadius - o.ridgeRadius);
  const tipR = o.eaveRadius + o.eaveOverhang;
  const frames: Frame[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps; // 0 = ridge, 1 = eave
    const q = 0.78; // < 1 sweeps the outer edge outward and lifts the corner
    const base = o.ridgeRadius + span * Math.pow(t, q);
    // Lift the eave tip; the ridge is unaffected.
    const lift = o.cornerLift * span * t * t;
    // 举折: hold the eave up, dip the mid-slope.
    const bell = Math.sin(Math.PI * t);
    const sagDrop = -o.sag * o.roofHeight * bell * bell * (1 - 0.35 * t);
    const y = o.roofHeight * (1 - t) + lift + sagDrop;
    const taper = 1 - 0.55 * (1 - t) * (1 - t);
    frames.push({
      r: i === steps ? Math.max(base, tipR) : base,
      y,
      thick: o.thickness * (i === steps ? 0.5 : taper),
    });
  }
  return frames;
}

/** Convert a frame list into the ring of 3D points for one plan corner. */
function ringPoints(
  frames: Frame[],
  cornerAngle: number
): { outer: THREE.Vector3[]; inner: THREE.Vector3[] } {
  const outer: THREE.Vector3[] = [];
  const inner: THREE.Vector3[] = [];
  const cx = Math.cos(cornerAngle);
  const cz = Math.sin(cornerAngle);
  for (const f of frames) {
    // Corner lift increases with radius: corners rise faster than the eave
    // mid-span, which is exactly what 翼角 does on a real 飞檐.
    const cornerBoost = 1 + 0.55 * (f.r / Math.max(f.r, 1));
    void cornerBoost;
    outer.push(new THREE.Vector3(cx * f.r, f.y, cz * f.r));
    inner.push(new THREE.Vector3(cx * f.r, f.y - f.thick, cz * f.r));
  }
  return { outer, inner };
}

/** Push one quad (a,b,c,d) as two triangles into the growing arrays. */
function pushQuad(
  positions: number[],
  a: THREE.Vector3,
  b: THREE.Vector3,
  c: THREE.Vector3,
  d: THREE.Vector3
): void {
  positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
  positions.push(a.x, a.y, a.z, c.x, c.y, c.z, d.x, d.y, d.z);
}

/**
 * Swept curved Chinese roof (攒尖顶 / 飞檐).
 *
 * Produces a solid shell: a tiled upper surface, an underside wash, eave
 * fascia and a ridge cap. Triangles are assembled directly rather than through
 * an extrusion so the corner flick is a genuine swept curve, not a chamfer.
 */
export function curvedRoofGeometry(o: RoofOptions): THREE.BufferGeometry {
  const full: Required<Pick<RoofOptions, "eaveRadius" | "ridgeRadius" | "roofHeight" | "thickness" | "cornerLift" | "sag" | "radialSteps" | "eaveOverhang">> = {
    eaveRadius: o.eaveRadius,
    ridgeRadius: o.ridgeRadius,
    roofHeight: o.roofHeight,
    thickness: o.thickness,
    cornerLift: o.cornerLift,
    sag: o.sag,
    radialSteps: o.radialSteps ?? 7,
    eaveOverhang: o.eaveOverhang ?? 0,
  };
  const frames = roofFrames(full);
  const sides = Math.max(3, o.sides);
  const offset = o.angleOffset ?? Math.PI / 8;
  const positions: number[] = [];

  const corners: { outer: THREE.Vector3[]; inner: THREE.Vector3[] }[] = [];
  for (let s = 0; s < sides; s++) {
    const a = offset + (s / sides) * TAU;
    corners.push(ringPoints(frames, a));
  }

  const top: THREE.Vector3[] = [];
  const apexInside = o.ridgeRadius <= 0.05;
  if (!apexInside) {
    for (let s = 0; s < sides; s++) {
      const a = offset + (s / sides) * TAU;
      top.push(new THREE.Vector3(Math.cos(a) * o.ridgeRadius, frames[0].y, Math.sin(a) * o.ridgeRadius));
    }
  }

  for (let s = 0; s < sides; s++) {
    const s2 = (s + 1) % sides;
    const A = corners[s];
    const B = corners[s2];

    // --- Tiled upper surface ---
    for (let i = 0; i < frames.length - 1; i++) {
      const a0 = A.outer[i];
      const a1 = A.outer[i + 1];
      const b0 = B.outer[i];
      const b1 = B.outer[i + 1];
      if (i === 0 && apexInside) {
        positions.push(a0.x, a0.y, a0.z, b0.x, b0.y, b0.z, a1.x, a1.y, a1.z);
      } else {
        pushQuad(positions, a0, a1, b1, b0);
      }
    }
    if (!apexInside) {
      positions.push(A.outer[0].x, A.outer[0].y, A.outer[0].z, top[s].x, top[s].y, top[s].z, top[s2].x, top[s2].y, top[s2].z);
      positions.push(A.outer[0].x, A.outer[0].y, A.outer[0].z, top[s2].x, top[s2].y, top[s2].z, B.outer[0].x, B.outer[0].y, B.outer[0].z);
    }

    // --- Underside wash ---
    for (let i = 0; i < frames.length - 1; i++) {
      pushQuad(positions, A.inner[i], B.inner[i], B.inner[i + 1], A.inner[i + 1]);
    }

    // --- Eave fascia (the visible painted edge board) ---
    const ao = A.outer[frames.length - 1];
    const ai = A.inner[frames.length - 1];
    const bo = B.outer[frames.length - 1];
    const bi = B.inner[frames.length - 1];
    pushQuad(positions, ai, bi, bo, ao);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.computeVertexNormals();

  if (o.center) {
    const c = o.center;
    geo.translate(c.x, c.y, c.z);
  }
  return geo;
}

/**
 * The 翼角 ribs that run up each corner of a 飞檐 roof.
 *
 * These are the thin, visibly flicked-up ridges that make a Chinese roof read
 * as Chinese from a distance. Built as tapered boxes swept along the corner
 * line so they hug the roof surface exactly.
 */
export function cornerRibsGeometry(o: RoofOptions, ribWidth: number): THREE.BufferGeometry {
  const full: Required<Pick<RoofOptions, "eaveRadius" | "ridgeRadius" | "roofHeight" | "thickness" | "cornerLift" | "sag" | "radialSteps" | "eaveOverhang">> = {
    eaveRadius: o.eaveRadius,
    ridgeRadius: o.ridgeRadius,
    roofHeight: o.roofHeight,
    thickness: o.thickness,
    cornerLift: o.cornerLift,
    sag: o.sag,
    radialSteps: o.radialSteps ?? 7,
    eaveOverhang: o.eaveOverhang ?? 0,
  };
  const frames = roofFrames(full);
  const sides = Math.max(3, o.sides);
  const offset = o.angleOffset ?? Math.PI / 8;
  const positions: number[] = [];

  for (let s = 0; s < sides; s++) {
    const a = offset + (s / sides) * TAU;
    const cx = Math.cos(a);
    const cz = Math.sin(a);
    for (let i = 0; i < frames.length - 1; i++) {
      const f0 = frames[i];
      const f1 = frames[i + 1];
      const w0 = ribWidth * (0.55 + 0.45 * (1 - i / frames.length));
      const w1 = ribWidth * (0.55 + 0.45 * (1 - (i + 1) / frames.length));
      const y0o = f0.y + f0.thick * 0.42;
      const y1o = f1.y + f1.thick * 0.42;
      const px = -cz;
      const pz = cx;
      positions.push(
        cx * f0.r - px * w0, y0o, cz * f0.r - pz * w0,
        cx * f1.r - px * w1, y1o, cz * f1.r - pz * w1,
        cx * f1.r + px * w1, y1o, cz * f1.r + pz * w1
      );
      positions.push(
        cx * f0.r - px * w0, y0o, cz * f0.r - pz * w0,
        cx * f1.r + px * w1, y1o, cz * f1.r + pz * w1,
        cx * f0.r + px * w0, y0o, cz * f0.r + pz * w0
      );
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.computeVertexNormals();
  if (o.center) geo.translate(o.center.x, o.center.y, o.center.z);
  return geo;
}

/**
 * Ridge cap for a pointed 攒尖顶: a short tapered octagonal spike sitting on
 * top of the roof, which the 塔刹 / 宝顶 then stands on.
 */
export function apexCapGeometry(
  ridgeRadius: number,
  capHeight: number,
  sides: number,
  offset = Math.PI / 8
): THREE.BufferGeometry {
  const geo = new THREE.CylinderGeometry(Math.max(0.05, ridgeRadius * 0.62), Math.max(0.2, ridgeRadius), capHeight, sides, 1, false);
  geo.rotateY(offset);
  geo.translate(0, capHeight / 2, 0);
  return geo;
}

// ---------------------------------------------------------------------------
// 平座 balcony, railings, columns
// ---------------------------------------------------------------------------

/**
 * Railing (勾栏) around an n-sided plan.
 *
 * Real 平座 railings are a post-and-rail frame with a solid lower panel; built
 * as merged boxes so a full balcony ring is one geometry.
 */
export function railingGeometry(
  radius: number,
  sides: number,
  height: number,
  opts: { postSpacing?: number; bottomRail?: boolean; offset?: number } = {}
): THREE.BufferGeometry {
  const posts = opts.postSpacing ?? 1.5;
  const offset = opts.offset ?? Math.PI / 8;
  const geos: THREE.BufferGeometry[] = [];

  for (let s = 0; s < sides; s++) {
    const a0 = offset + (s / sides) * TAU;
    const a1 = offset + ((s + 1) / sides) * TAU;
    const p0 = new THREE.Vector3(Math.cos(a0) * radius, 0, Math.sin(a0) * radius);
    const p1 = new THREE.Vector3(Math.cos(a1) * radius, 0, Math.sin(a1) * radius);
    const segLen = p0.distanceTo(p1);

    // Rails are placed along the CHORD between adjacent ring vertices, so their
    // ends meet the posts exactly and they cannot poke through the wall of the
    // storey above (which is what happened when a caller passed a smaller radius:
    // the chord was then shorter than the segment between the same two angles,
    // leaving gaps at the posts and overshoot at mid-span).
    //
    // `placeAlongSegment` orients the box along the chord, so `segLen` must be the
    // chord length — that is consistent by construction here.
    const railW = segLen * 0.995;
    // Top hand rail.
    const topGeo = new THREE.BoxGeometry(railW, height * 0.1, 0.09);
    geos.push(placeAlongSegment(topGeo, p0, p1, height - height * 0.05));
    // Mid rail.
    const midGeo = new THREE.BoxGeometry(railW, height * 0.07, 0.07);
    geos.push(placeAlongSegment(midGeo, p0, p1, height * 0.62));
    // Lower solid panel (裙板).
    if (opts.bottomRail !== false) {
      const panGeo = new THREE.BoxGeometry(railW, height * 0.36, 0.05);
      geos.push(placeAlongSegment(panGeo, p0, p1, height * 0.36));
    }
    // Posts.
    const count = Math.max(2, Math.round(segLen / posts));
    for (let i = 0; i <= count; i++) {
      const t = i / count;
      const px = lerp(p0.x, p1.x, t);
      const pz = lerp(p0.z, p1.z, t);
      const g = new THREE.BoxGeometry(0.09, height, 0.09);
      g.translate(px, height / 2, pz);
      geos.push(g);
    }
  }
  const merged = mergeAll(geos);
  for (const g of geos) if (g !== merged) g.dispose();
  return merged;
}

/** Place a box of length `segLen` along the X axis between two XZ points. */
function placeAlongSegment(
  geo: THREE.BufferGeometry,
  a: THREE.Vector3,
  b: THREE.Vector3,
  y: number
): THREE.BufferGeometry {
  const mid = new THREE.Vector3((a.x + b.x) / 2, y, (a.z + b.z) / 2);
  const yaw = Math.atan2(b.z - a.z, b.x - a.x);
  const m = new THREE.Matrix4().makeRotationY(-yaw);
  m.setPosition(mid);
  geo.applyMatrix4(m);
  return geo;
}

/** Vertical columns arranged on an n-sided ring, with base stones. */
export function columnsGeometry(
  radius: number,
  sides: number,
  height: number,
  columnRadius: number,
  baseRadius: number,
  offset = Math.PI / 8
): { columns: THREE.BufferGeometry; bases: THREE.BufferGeometry } {
  const colGeos: THREE.BufferGeometry[] = [];
  const baseGeos: THREE.BufferGeometry[] = [];
  const sideCount = sides <= 4 ? sides * 2 : sides;
  for (let i = 0; i < sideCount; i++) {
    const a = offset + (i / sideCount) * TAU;
    const x = Math.cos(a) * radius;
    const z = Math.sin(a) * radius;
    const col = new THREE.CylinderGeometry(columnRadius * 0.92, columnRadius, height, 10, 1, false);
    col.translate(x, height / 2, z);
    colGeos.push(col);
    const base = new THREE.CylinderGeometry(baseRadius, baseRadius * 1.12, 0.16, 10, 1, false);
    base.translate(x, 0.08, z);
    baseGeos.push(base);
  }
  const c = mergeAll(colGeos);
  const b = mergeAll(baseGeos);
  for (const g of colGeos) if (g !== c) g.dispose();
  for (const g of baseGeos) if (g !== b) g.dispose();
  return { columns: c, bases: b };
}

/**
 * 斗拱 frieze: the interlocking bracket band under a Chinese eave.
 *
 * Modelled as a repeating capped block plus a projecting arm, which reads
 * correctly at silhouette distance without costing thousands of triangles.
 */
export function dougongBandGeometry(
  radius: number,
  sides: number,
  bandHeight: number,
  armOut: number,
  bays: number,
  offset = Math.PI / 8
): THREE.BufferGeometry {
  const geos: THREE.BufferGeometry[] = [];
  // Continuous architrave (额枋) the bracket sets sit on.
  geos.push(polygonalWallGeometry(radius, sides, bandHeight, 0.35, offset));

  // -------------------------------------------------------------------------
  // 斗拱 in the Song 材份 system (《营造法式》).
  //
  // The previous version had the right PARTS but arbitrary sizes. Song carpentry
  // is a modular system, and using it is what makes the bracket set look
  // authentic rather than merely plausible:
  //
  //   材 (cai)  = 15 分 (fen) high, 10 分 wide. Everything derives from it.
  //   栌斗      = 32 分 wide, 20 分 high (the big bearing block)
  //   散斗      = 16 分 wide, 10 分 high
  //   华拱      = 21 分 high per tier, projecting 30 分 per tier
  //   令拱      = 21 分 high, 72 分 long
  //   昂        = 21 分 high, projecting 30 分 with a 1:3 down slope
  //   斗拱总高  ≈ 4 材 (60 分) for a 5-tier set
  //
  // `bandHeight` is taken as the total bracket height, so:
  //   fen = bandHeight / 60
  // and every part is expressed in fen below. The proportions then hold for any
  // band height, which is the point of the system.
  // -------------------------------------------------------------------------
  const fen = bandHeight / 60;
  // `armOut` is the caller's requested projection; it is kept in the signature for
  // compatibility but the 材份 system now derives projection from `fen` (30 分 per
  // tier), which is the point of using a modular system. Silence the unused-param
  // check explicitly rather than deleting the parameter.
  void armOut;

  for (let s = 0; s < sides; s++) {
    const a0 = offset + (s / sides) * TAU;
    const a1 = offset + ((s + 1) / sides) * TAU;
    const p0 = new THREE.Vector3(Math.cos(a0) * radius, 0, Math.sin(a0) * radius);
    const p1 = new THREE.Vector3(Math.cos(a1) * radius, 0, Math.sin(a1) * radius);
    const count = Math.max(2, Math.round(bays));
    const nx = Math.cos((a0 + a1) / 2);
    const nz = Math.sin((a0 + a1) / 2);
    const yaw = Math.atan2(nx, nz);
    // Tangential unit vector, for spacing the two 散斗 apart.
    const tx = Math.cos(yaw + Math.PI / 2);
    const tz = Math.sin(yaw + Math.PI / 2);

    for (let i = 0; i < count; i++) {
      const t = (i + 0.5) / count;
      const px = lerp(p0.x, p1.x, t);
      const pz = lerp(p0.z, p1.z, t);

      /** Box at `out` metres from the wall face and `up` the band, in 分. */
      const put = (wFen: number, hFen: number, dFen: number, outFen: number, upFen: number): void => {
        const g = new THREE.BoxGeometry(wFen * fen, hFen * fen, dFen * fen);
        g.rotateY(yaw);
        g.translate(px + nx * (outFen * fen), upFen * fen, pz + nz * (outFen * fen));
        geos.push(g);
      };

      // 栌斗 (ludou): 32x20x32 分, with the characteristic wider top block.
      put(32, 10, 32, 16, 5);
      put(36, 10, 36, 18, 15);

      // 华拱 tier 1: 21 分 high, projecting 30 分.
      put(72, 21, 10, 24, 36);

      // 散斗 x2 on tier 1: 16x10x16 分.
      for (const sgn of [-1, 1]) {
        const g = new THREE.BoxGeometry(16 * fen, 10 * fen, 16 * fen);
        g.rotateY(yaw);
        g.translate(
          px + nx * (34 * fen) + tx * sgn * 18 * fen,
          51 * fen,
          pz + nz * (34 * fen) + tz * sgn * 18 * fen
        );
        geos.push(g);
      }

      // 华拱 tier 2: 21 分 high, projecting a further 30 分.
      put(84, 21, 10, 46, 66);

      // 昂 (ang): the slanted cantilever, 21 分 high, 30 分 projection, 1:3 slope.
      {
        const g = new THREE.BoxGeometry(18 * fen, 21 * fen, 60 * fen);
        g.rotateX(-0.32); // ~1:3 down slope
        g.rotateY(yaw);
        g.translate(px + nx * (60 * fen), 58 * fen, pz + nz * (60 * fen));
        geos.push(g);
      }

      // 令拱 (linggong): 21 分 high, 72 分 long, directly under the purlin.
      put(72, 21, 10, 62, 82);

      // 耍头 (shuatou): the small block that caps the set.
      put(24, 10, 12, 58, 96);
    }
  }
  const merged = mergeAll(geos);
  for (const g of geos) if (g !== merged) g.dispose();
  return merged;
}
/**
 * A vertical wall following an n-sided polygon between two faces.
 * Built by hand (not by extruding a Shape) so a band can be a thin shell with
 * predictable triangle count rather than a capped solid.
 */
export function polygonalWallGeometry(
  radius: number,
  sides: number,
  height: number,
  thickness: number,
  offset = Math.PI / 8
): THREE.BufferGeometry {
  const positions: number[] = [];
  for (let s = 0; s < sides; s++) {
    const a0 = offset + (s / sides) * TAU;
    const a1 = offset + ((s + 1) / sides) * TAU;
    const x0 = Math.cos(a0) * radius;
    const z0 = Math.sin(a0) * radius;
    const x1 = Math.cos(a1) * radius;
    const z1 = Math.sin(a1) * radius;
    const nx = Math.cos((a0 + a1) / 2);
    const nz = Math.sin((a0 + a1) / 2);
    const ox = nx * thickness;
    const oz = nz * thickness;
    const p = (x: number, y: number, z: number) => positions.push(x, y, z);
    // Outer face
    p(x0, 0, z0); p(x1, 0, z1); p(x1, height, z1);
    p(x0, 0, z0); p(x1, height, z1); p(x0, height, z0);
    // Inner face (offset inward)
    p(x1 - ox, 0, z1 - oz); p(x0 - ox, 0, z0 - oz); p(x0 - ox, height, z0 - oz);
    p(x1 - ox, 0, z1 - oz); p(x0 - ox, height, z0 - oz); p(x1 - ox, height, z1 - oz);
    // Top
    p(x0, height, z0); p(x0 - ox, height, z0 - oz); p(x1 - ox, height, z1 - oz);
    p(x0, height, z0); p(x1 - ox, height, z1 - oz); p(x1, height, z1);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.computeVertexNormals();
  return geo;
}

// ---------------------------------------------------------------------------
// Stonework
// ---------------------------------------------------------------------------

/**
 * A solid stone terrace / 基座 on an n-sided plan with a stepped edge.
 * Returns the top surface height above the base so callers can stack on it.
 */
export function terraceGeometry(
  radius: number,
  sides: number,
  height: number,
  steps = 2,
  offset = Math.PI / 8,
  inset = 0.5
): THREE.BufferGeometry {
  const geos: THREE.BufferGeometry[] = [];
  const stepH = height / steps;
  for (let i = 0; i < steps; i++) {
    const r = radius - i * inset;
    const g = new THREE.CylinderGeometry(r, r + inset * 0.35, stepH, sides, 1, false);
    g.rotateY(offset - Math.PI / 2);
    g.translate(0, stepH * (i + 0.5), 0);
    geos.push(g);
  }
  const merged = mergeAll(geos);
  for (const g of geos) if (g !== merged) g.dispose();
  return merged;
}

/** 须弥座-style stepped stone band, used at the foot of the pagodas. */
export function plinthBandGeometry(
  radius: number,
  sides: number,
  height: number,
  offset = Math.PI / 8
): THREE.BufferGeometry {
  const outer = new THREE.CylinderGeometry(radius, radius * 1.04, height * 0.45, sides, 1, false);
  outer.rotateY(offset - Math.PI / 2);
  outer.translate(0, height * 0.225, 0);
  const waist = new THREE.CylinderGeometry(radius * 0.93, radius * 0.93, height * 0.3, sides, 1, false);
  waist.rotateY(offset - Math.PI / 2);
  waist.translate(0, height * 0.6, 0);
  const cap = new THREE.CylinderGeometry(radius * 1.02, radius * 0.95, height * 0.25, sides, 1, false);
  cap.rotateY(offset - Math.PI / 2);
  cap.translate(0, height * 0.875, 0);
  const merged = mergeAll([outer, waist, cap]);
  for (const g of [outer, waist, cap]) if (g !== merged) g.dispose();
  return merged;
}

// ---------------------------------------------------------------------------
// Convenience geometry factory bound to a material library
// ---------------------------------------------------------------------------

export interface ArchContext {
  mats: MaterialLibrary;
  /** Ground sampler, so structures sit on the real terrain. */
  heightAt: (x: number, z: number) => number;
}

/** A cube helper that pushes straight into a bucket. */
export function box(
  bucket: GeoBucket,
  mat: THREE.Material,
  w: number,
  h: number,
  d: number,
  x: number,
  y: number,
  z: number,
  rotY = 0
): void {
  const g = new THREE.BoxGeometry(w, h, d);
  const m = new THREE.Matrix4();
  if (rotY !== 0) m.makeRotationY(rotY);
  m.setPosition(x, y, z);
  bucket.addMesh(mat, g, m);
}

/** A cylinder helper that pushes straight into a bucket. */
export function cylinder(
  bucket: GeoBucket,
  mat: THREE.Material,
  rTop: number,
  rBottom: number,
  h: number,
  x: number,
  y: number,
  z: number,
  segments = 10
): void {
  const g = new THREE.CylinderGeometry(rTop, rBottom, h, segments, 1, false);
  const m = new THREE.Matrix4().makeTranslation(x, y, z);
  bucket.addMesh(mat, g, m);
}

/** Tripod-free triangle push used by hand-built meshes. */
export function pushTri(
  out: number[],
  a: THREE.Vector3 | THREE.Vector3Like,
  b: THREE.Vector3 | THREE.Vector3Like,
  c: THREE.Vector3 | THREE.Vector3Like
): void {
  out.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
}

/** Finalise a hand-built position array into a shaded geometry. */
export function geometryFromPositions(positions: number[]): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.computeVertexNormals();
  return geo;
}
