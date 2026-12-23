/**
 * A tiny non-indexed geometry builder.
 *
 * Why not `three/examples/jsm/utils/BufferGeometryUtils`?
 * ------------------------------------------------------
 * The vegetation layer needs tapered branches, blades, ribbons and blobs merged
 * into ONE geometry per species so a species costs a single draw call per LOD
 * channel. `BufferGeometryUtils.mergeGeometries` requires every input to agree
 * on its attribute set, allocates an intermediate BufferGeometry per part and
 * only keeps position/normal/uv — it silently drops vertex colours. Building the
 * merged buffer directly is both cheaper and more predictable, so this module
 * emits it straight from raw triangle data.
 *
 * SINGLE-SIDED BY DESIGN
 * ----------------------
 * Every vegetation material in `MaterialLibrary` is `THREE.DoubleSide`, so
 * emitting back faces here would draw two coplanar surfaces at identical depth.
 * That z-fights (dark/light speckle all over the canopy) and doubles the
 * triangle count for nothing. Only the front face is emitted; three.js flips the
 * normal for back-facing fragments automatically, and the foliage shader
 * darkens them, which is what a canopy with its undersides in shadow should
 * look like.
 *
 * UVs
 * ---
 * UVs are generated in {@link toGeometry} from a per-TRIANGLE dominant-axis
 * projection. Doing it per face (rather than per vertex) matters: the previous
 * per-vertex version could pick a different projection axis for two vertices of
 * the same triangle, which sheared the texture across the face. Combined with
 * the repeat-wrapped leaf atlas (see Vegetation.ts) the leaf clusters keep a
 * constant physical size on every part of every tree.
 */
import * as THREE from "three";

export interface MeshData {
  positions: number[];
  normals: number[];
  /** Per-vertex base colour (linear RGB), already includes tint and shade. */
  colors: number[];
  /**
   * Explicit per-vertex UVs, or NaN where the automatic face projection should
   * be used. Leaf cards need the whole atlas tile (ragged alpha included), which
   * the projection in `toGeometry` deliberately avoids.
   */
  uvs: number[];
  /** 1 where `uvs` holds a real value for that vertex. */
  uvFlags: number[];
}

export function createMeshData(): MeshData {
  // Reset the shared tint so a builder that forgets `clearTint()` cannot leak
  // its bark colour into the next species' canopy.
  clearTint();
  return { positions: [], normals: [], colors: [], uvs: [], uvFlags: [] };
}

/**
 * Current base colour applied to subsequent triangles.
 * Builders switch this to bark tones while emitting the trunk and back to
 * foliage tones for the canopy. Kept as module state so the ~40 existing
 * builder call sites do not all need an extra parameter.
 */
let curR = 1;
let curG = 1;
let curB = 1;

/** Set the base colour (linear RGB) used by subsequent `tri`/`quad` calls. */
export function setTint(r: number, g: number, b: number): void {
  curR = r;
  curG = g;
  curB = b;
}

/** Set the tint from an sRGB hex, converting to the renderer's linear space. */
export function setTintHex(hex: number, brightness = 1): void {
  const c = new THREE.Color(hex);
  curR = c.r * brightness;
  curG = c.g * brightness;
  curB = c.b * brightness;
}

/** Restore the neutral (white) tint. */
export function clearTint(): void {
  curR = 1;
  curG = 1;
  curB = 1;
}

const V = (x: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3(x, y, z);

/** Cheap deterministic 0..1 hash of a position, for per-vertex colour variation. */
function hash3(x: number, y: number, z: number): number {
  const h = Math.sin(x * 12.9898 + y * 78.233 + z * 37.719) * 43758.5453;
  return h - Math.floor(h);
}

/** Push a triangle with per-vertex normals and per-vertex colour variation. */
function triN(
  m: MeshData,
  a: THREE.Vector3,
  b: THREE.Vector3,
  c: THREE.Vector3,
  na: THREE.Vector3,
  nb: THREE.Vector3,
  nc: THREE.Vector3,
  shade: number
): void {
  m.positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
  m.normals.push(na.x, na.y, na.z, nb.x, nb.y, nb.z, nc.x, nc.y, nc.z);
  const push = (p: THREE.Vector3): void => {
    // ~±14% brightness swing per vertex breaks up flat plates without needing
    // any extra texture work.
    const k = shade * (0.86 + hash3(p.x, p.y, p.z) * 0.28);
    m.colors.push(k * curR, k * curG, k * curB);
  };
  push(a);
  push(b);
  push(c);
  m.uvs.push(NaN, NaN, NaN, NaN, NaN, NaN);
  m.uvFlags.push(0, 0, 0);
}

/** Push a triangle with one shared face normal. */
function tri(m: MeshData, a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, shade: number): void {
  const n = faceNormal(a, b, c);
  triN(m, a, b, c, n, n, n, shade);
}

/** Push a quad as two triangles, with the normal derived from the winding. */
function quad(
  m: MeshData,
  a: THREE.Vector3,
  b: THREE.Vector3,
  c: THREE.Vector3,
  d: THREE.Vector3,
  shade: number
): void {
  const n = faceNormal(a, b, c);
  triN(m, a, b, c, n, n, n, shade);
  triN(m, a, c, d, n, n, n, shade);
}

function faceNormal(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3): THREE.Vector3 {
  const n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a));
  const len = n.length();
  if (len < 1e-9) return new THREE.Vector3(0, 1, 0);
  return n.divideScalar(len);
}

/**
 * Tapered branch: a tube from `from` to `to` with radius r0 -> r1.
 *
 * WHY NOT A VERTICAL CYLINDER FOR LIMBS: the old builder only made vertical
 * columns with a lateral offset, so a slanted limb was a vertical cylinder that
 * did not actually reach the crown it was supposed to carry. That is one of the
 * reasons crowns read as detached from the trunk. Real branch connections need a
 * tube between two arbitrary points, which is what this does.
 */
export function addBranch(
  m: MeshData,
  opts: {
    from: [number, number, number];
    to: [number, number, number];
    r0: number;
    r1?: number;
    sides?: number;
    shade?: number;
    shadeTop?: number;
  }
): void {
  const sides = Math.max(3, opts.sides ?? 5);
  const shade = opts.shade ?? 1;
  const shadeTop = opts.shadeTop ?? shade;
  const from = V(...opts.from);
  const to = V(...opts.to);
  const axis = new THREE.Vector3().subVectors(to, from);
  const len = axis.length();
  if (len < 1e-4) return;
  axis.divideScalar(len);

  // Orthonormal basis around the branch axis.
  const helper = Math.abs(axis.y) < 0.92 ? V(0, 1, 0) : V(1, 0, 0);
  const side = new THREE.Vector3().crossVectors(helper, axis).normalize();
  const up = new THREE.Vector3().crossVectors(axis, side).normalize();

  const r1 = opts.r1 ?? opts.r0;
  const ring = (t: number): THREE.Vector3[] => {
    const r = opts.r0 + (r1 - opts.r0) * t;
    const out: THREE.Vector3[] = [];
    for (let i = 0; i < sides; i++) {
      const a = (i / sides) * Math.PI * 2;
      out.push(
        new THREE.Vector3()
          .copy(from)
          .addScaledVector(axis, len * t)
          .addScaledVector(side, Math.cos(a) * r)
          .addScaledVector(up, Math.sin(a) * r)
      );
    }
    return out;
  };
  const lo = ring(0);
  const hi = ring(1);
  const mid = from.clone().add(to).multiplyScalar(0.5);

  for (let i = 0; i < sides; i++) {
    const j = (i + 1) % sides;
    const outward = lo[i].clone().add(hi[i]).multiplyScalar(0.5).sub(mid).normalize();
    let a = lo[i];
    let b = lo[j];
    let c = hi[j];
    let d = hi[i];
    if (faceNormal(a, b, c).dot(outward) < 0) {
      a = lo[j];
      b = lo[i];
      c = hi[i];
      d = hi[j];
    }
    quad(m, a, b, c, d, shade + (shadeTop - shade) * 0.5);
  }
}

/** Convenience wrapper: a vertical tapered trunk / stalk, optionally offset/leaning. */
export function addTrunk(
  m: MeshData,
  opts: {
    y0: number;
    y1: number;
    r0: number;
    r1?: number;
    sides?: number;
    shade?: number;
    offsetX?: number;
    offsetZ?: number;
    /** Horizontal lean of the TOP of the trunk, metres. */
    leanX?: number;
    leanZ?: number;
    segments?: number;
  }
): void {
  const segs = Math.max(1, opts.segments ?? 1);
  const ox = opts.offsetX ?? 0;
  const oz = opts.offsetZ ?? 0;
  const leanX = opts.leanX ?? 0;
  const leanZ = opts.leanZ ?? 0;
  const r1 = opts.r1 ?? opts.r0;
  for (let s = 0; s < segs; s++) {
    const t0 = s / segs;
    const t1 = (s + 1) / segs;
    addBranch(m, {
      from: [ox + leanX * t0, opts.y0 + (opts.y1 - opts.y0) * t0, oz + leanZ * t0],
      to: [ox + leanX * t1, opts.y0 + (opts.y1 - opts.y0) * t1, oz + leanZ * t1],
      r0: opts.r0 + (r1 - opts.r0) * t0,
      r1: opts.r0 + (r1 - opts.r0) * t1,
      sides: opts.sides,
      shade: opts.shade,
    });
  }
}

/**
 * An irregular canopy blob: a UV-sphere squashed and jittered per vertex.
 *
 * Normals are the analytic ellipsoid normals of the deformed point, so the
 * canopy shades smoothly instead of showing 40 individually-lit facets (the
 * "low-poly card" look in close-ups). The silhouette still breaks up through
 * three coherent noise octaves summed in surface space.
 */
export function addBlob(
  m: MeshData,
  opts: {
    radius: number;
    height: number;
    segments?: number;
    rings?: number;
    /** 0 = perfect sphere, 1 = heavily lumpy. */
    lumpiness?: number;
    seed?: number;
    shade?: number;
    x?: number;
    y?: number;
    z?: number;
  }
): void {
  const segs = Math.max(5, opts.segments ?? 8);
  const rings = Math.max(2, opts.rings ?? 5);
  const lump = opts.lumpiness ?? 0.3;
  const seed = opts.seed ?? 1;
  const shade = opts.shade ?? 1;
  const ox = opts.x ?? 0;
  const oy = opts.y ?? 0;
  const oz = opts.z ?? 0;
  const rx = opts.radius;
  const ry = opts.height;

  const hash = (x: number, y: number, z: number): number => {
    const s = Math.sin(x * 12.9898 + y * 37.719 + z * 78.233 + seed * 3.71) * 43758.5453;
    return s - Math.floor(s);
  };
  const smoothNoise = (x: number, y: number, z: number): number => {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const zi = Math.floor(z);
    const xf = x - xi;
    const yf = y - yi;
    const zf = z - zi;
    const u = xf * xf * (3 - 2 * xf);
    const v = yf * yf * (3 - 2 * yf);
    const w = zf * zf * (3 - 2 * zf);
    const lerp = (p: number, q: number, t: number) => p + (q - p) * t;
    return lerp(
      lerp(
        lerp(hash(xi, yi, zi), hash(xi + 1, yi, zi), u),
        lerp(hash(xi, yi + 1, zi), hash(xi + 1, yi + 1, zi), u),
        v
      ),
      lerp(
        lerp(hash(xi, yi, zi + 1), hash(xi + 1, yi, zi + 1), u),
        lerp(hash(xi, yi + 1, zi + 1), hash(xi + 1, yi + 1, zi + 1), u),
        v
      ),
      w
    );
  };

  const point = (i: number, j: number): THREE.Vector3 => {
    const phi = (j / rings) * Math.PI;
    const theta = (i / segs) * Math.PI * 2;
    const ux = Math.sin(phi) * Math.cos(theta);
    const uy = Math.cos(phi);
    const uz = Math.sin(phi) * Math.sin(theta);

    const n1 = smoothNoise(ux * 1.7 + seed, uy * 1.7, uz * 1.7) - 0.5;
    const n2 = smoothNoise(ux * 3.6, uy * 3.6 + seed, uz * 3.6) - 0.5;
    const n3 = smoothNoise(ux * 7.4, uy * 7.4, uz * 7.4 + seed) - 0.5;
    const k = 1 + (n1 * 0.9 + n2 * 0.5 + n3 * 0.28) * lump * 2;

    return V(ox + ux * rx * k, oy + uy * ry * k, oz + uz * rx * k);
  };

  /** Ellipsoid normal of a deformed surface point. */
  const normalAt = (p: THREE.Vector3): THREE.Vector3 =>
    V((p.x - ox) / (rx * rx), (p.y - oy) / (ry * ry), (p.z - oz) / (rx * rx)).normalize();

  const cache: THREE.Vector3[][] = [];
  for (let j = 0; j <= rings; j++) {
    const row: THREE.Vector3[] = [];
    for (let i = 0; i <= segs; i++) row.push(point(i, j));
    cache.push(row);
  }
  const p = (i: number, j: number): THREE.Vector3 => cache[j][i];

  for (let j = 0; j < rings; j++) {
    for (let i = 0; i < segs; i++) {
      const a = p(i, j);
      const b = p(i + 1, j);
      const c = p(i + 1, j + 1);
      const d = p(i, j + 1);
      const na = normalAt(a);
      const nb = normalAt(b);
      const nc = normalAt(c);
      const nd = normalAt(d);
      // Per-quad brightness variation, using the same coherent noise so the
      // shading clumps line up with the silhouette rather than fighting it.
      const s = shade * (0.9 + 0.2 * smoothNoise(i * 0.35 + seed, j * 0.5, seed * 0.7));
      if (j === 0) {
        // Top pole fan (a is the pole).
        triN(m, a, c, d, na, nc, nd, s);
      } else if (j === rings - 1) {
        // Bottom pole fan (c is the pole).
        triN(m, a, b, c, na, nb, nc, s);
      } else {
        triN(m, a, b, c, na, nb, nc, s);
        triN(m, a, c, d, na, nc, nd, s);
      }
    }
  }
}

/**
 * A shell of small LEAF CARDS wrapping a crown volume — the detailed canopy.
 *
 * Why cards instead of big blobs: the leaf atlas is a single tile of leaf
 * clusters. Stretched over a 3 m blob quad, one atlas leaf becomes ~0.8 m across,
 * which reads as a smooth green lump (exactly the "low-poly card" look the brief
 * calls out). A crown built from ~100 cards of 1.2-1.6 m keeps every leaf at its
 * authored physical size, gives a genuinely ragged silhouette, and lets sky
 * through the gaps. It costs about 2 triangles per card.
 *
 * The cards are placed on a jittered ellipsoid shell and oriented tangentially
 * with a random roll, so the crown has depth rather than looking like a
 * billboard. UVs take a random sub-window of the atlas per card, which is what
 * stops 100 cards from all showing the same leaf cluster.
 */
export function addLeafCards(
  m: MeshData,
  opts: {
    count: number;
    /** Crown horizontal radius. */
    radius: number;
    /** Crown vertical half-height. */
    height: number;
    /** Card edge length in metres. */
    cardSize: number;
    centre: [number, number, number];
    seed?: number;
    shade?: number;
    /** 0 = a thin shell, 1 = cards fill the volume. */
    depth?: number;
    /** Vertical squash of the crown point distribution. */
    flatten?: number;
  }
): void {
  const rng = makeLocal(opts.seed ?? 7);
  const shade = opts.shade ?? 1;
  const depth = opts.depth ?? 0.35;
  const flatten = opts.flatten ?? 1;
  const [cx, cy, cz] = opts.centre;

  const up = new THREE.Vector3(0, 1, 0);
  for (let i = 0; i < opts.count; i++) {
    // Uniform direction on the unit sphere.
    const u = rng() * 2 - 1;
    const theta = rng() * Math.PI * 2;
    const s = Math.sqrt(1 - u * u);
    const dir = new THREE.Vector3(s * Math.cos(theta), u, s * Math.sin(theta));

    // Shell radius with depth jitter: some cards sit inside the crown.
    const k = 1 - depth * rng();
    const pos = new THREE.Vector3(
      cx + dir.x * opts.radius * k,
      cy + dir.y * opts.height * k * flatten,
      cz + dir.z * opts.radius * k
    );

    // Tangential basis around the outward direction.
    const t1 = new THREE.Vector3().crossVectors(Math.abs(dir.y) > 0.92 ? V(1, 0, 0) : up, dir).normalize();
    const t2 = new THREE.Vector3().crossVectors(dir, t1).normalize();
    const roll = rng() * Math.PI * 2;
    const tan = t1.clone().multiplyScalar(Math.cos(roll)).addScaledVector(t2, Math.sin(roll));
    const bit = t1.clone().multiplyScalar(-Math.sin(roll)).addScaledVector(t2, Math.cos(roll));

    const half = opts.cardSize * (0.75 + rng() * 0.5) * 0.5;
    const a = pos.clone().addScaledVector(tan, -half).addScaledVector(bit, -half);
    const b = pos.clone().addScaledVector(tan, half).addScaledVector(bit, -half);
    const c = pos.clone().addScaledVector(tan, half).addScaledVector(bit, half);
    const d = pos.clone().addScaledVector(tan, -half).addScaledVector(bit, half);

    // Nearly-spherical normal: strongly up, slightly outward. With a single
    // directional sun, per-card outward normals put a third of the crown in
    // near-total darkness (no diffuse at all), which reads as black shards.
    // Basing the normal on +Y keeps the canopy lit as one volume, which is what
    // real foliage does through multiple scattering and translucency.
    const n = dir.clone().multiplyScalar(0.2).addScaledVector(up, 0.94).normalize();
    // Random sub-window of the leaf atlas; the atlas border is intentionally
    // included because its ragged alpha is what gives a card a leafy edge.
    const win = 0.55 + rng() * 0.4;
    const ou = rng() * (1 - win);
    const ov = rng() * (1 - win);
    const card: THREE.Vector3[] = [a, b, c, d];
    const uvC: [number, number][] = [
      [ou, ov],
      [ou + win, ov],
      [ou + win, ov + win],
      [ou, ov + win],
    ];
    const s2 = shade * (0.82 + 0.3 * (dir.y * 0.5 + 0.5)) * (0.92 + rng() * 0.16);
    for (const idx of [0, 1, 2, 0, 2, 3]) {
      const p = card[idx];
      m.positions.push(p.x, p.y, p.z);
      m.normals.push(n.x, n.y, n.z);
      const kk = s2 * (0.92 + hash3(p.x, p.y, p.z) * 0.16);
      m.colors.push(kk * curR, kk * curG, kk * curB);
      m.uvs.push(uvC[idx][0], uvC[idx][1]);
      m.uvFlags.push(1);
    }
  }
}

/**
 * A drooping ribbon: a willow strand / branch with foliage. Swept along an arc
 * that starts at (x0, y0, z0), bends outward and then hangs downward — the
 * defining weeping-willow silhouette.
 *
 * `fold` bends the ribbon into a shallow V so it never disappears edge-on. That
 * mattered: a flat single ribbon vanishes at grazing angles, and a whole curtain
 * of them read as gaps instead of as hanging foliage.
 */
export function addStrand(
  m: MeshData,
  opts: {
    x0: number;
    y0: number;
    z0: number;
    dirX: number;
    dirZ: number;
    reach: number;
    drop: number;
    width0: number;
    width1: number;
    segments?: number;
    shade?: number;
    shadeTip?: number;
    fold?: number;
  }
): void {
  const segs = Math.max(2, opts.segments ?? 4);
  const dl = Math.hypot(opts.dirX, opts.dirZ) || 1;
  const dx = opts.dirX / dl;
  const dz = opts.dirZ / dl;
  const px = -dz;
  const pz = dx;
  const fold = opts.fold ?? 0.22;

  const shade = opts.shade ?? 1;
  const shadeTip = opts.shadeTip ?? shade * 0.88;

  let prev: [THREE.Vector3, THREE.Vector3, THREE.Vector3] | null = null;
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    // Outward-then-down profile: fast horizontal growth early, gravity later.
    const hx = opts.reach * (1 - Math.pow(1 - t, 2.2));
    const y = opts.y0 - opts.drop * Math.pow(t, 1.55);
    const halfW = opts.width0 + (opts.width1 - opts.width0) * t;
    const cx = opts.x0 + dx * hx;
    const cz = opts.z0 + dz * hx;
    // Three points across the ribbon: two edges and a folded ridge.
    const e0 = V(cx - px * halfW, y, cz - pz * halfW);
    const ridge = V(cx + dx * halfW * fold, y + halfW * fold * 0.5, cz + dz * halfW * fold);
    const e1 = V(cx + px * halfW, y, cz + pz * halfW);
    if (prev) {
      const s = shade + (shadeTip - shade) * t;
      quad(m, prev[0], prev[1], ridge, e0, s);
      quad(m, prev[1], prev[2], e1, ridge, s);
    }
    prev = [e0, ridge, e1];
  }
}

/** A flat disc lying in the XZ plane at height y (lotus pads). */
export function addDisc(
  m: MeshData,
  opts: {
    x?: number;
    y: number;
    z?: number;
    radius: number;
    segments?: number;
    shade?: number;
    rimLift?: number;
    notch?: number;
  }
): void {
  const segs = Math.max(5, opts.segments ?? 9);
  const cx = opts.x ?? 0;
  const cz = opts.z ?? 0;
  const shade = opts.shade ?? 1;
  const rim = opts.rimLift ?? 0;
  const centre = V(cx, opts.y + rim * 0.25, cz);
  for (let i = 0; i < segs; i++) {
    const a0 = (i / segs) * Math.PI * 2;
    const a1 = ((i + 1) / segs) * Math.PI * 2;
    if (opts.notch && i < Math.max(1, Math.round(segs * opts.notch))) continue;
    const r0 = opts.radius * (0.94 + (0.12 * ((i * 7919) % 13)) / 13);
    const p0 = V(cx + Math.cos(a0) * r0, opts.y + rim, cz + Math.sin(a0) * r0);
    const p1 = V(cx + Math.cos(a1) * r0, opts.y + rim, cz + Math.sin(a1) * r0);
    tri(m, centre, p0, p1, shade);
    // Underside so the pad is visible from below as the water is transparent.
    tri(m, V(centre.x, centre.y - 0.02, centre.z), V(p1.x, p1.y - 0.02, p1.z), V(p0.x, p0.y - 0.02, p0.z), shade * 0.78);
  }
}

/** A cupped lotus leaf: a disc whose rim curls upward, with a radial slit. */
export function addLotusLeaf(m: MeshData, radius: number, cup: number, notch: number, shade = 1): void {
  const segs = 11;
  const rings = 2;
  for (let r = 0; r < rings; r++) {
    const t0 = r / rings;
    const t1 = (r + 1) / rings;
    for (let i = 0; i < segs; i++) {
      if (i < Math.round(segs * notch) && r === rings - 1) continue;
      const a0 = (i / segs) * Math.PI * 2;
      const a1 = ((i + 1) / segs) * Math.PI * 2;
      const rad0 = radius * t0;
      const rad1 = radius * t1;
      const y0 = cup * t0 * t0;
      const y1 = cup * t1 * t1;
      const p00 = V(Math.cos(a0) * rad0, y0, Math.sin(a0) * rad0);
      const p01 = V(Math.cos(a1) * rad0, y0, Math.sin(a1) * rad0);
      const p10 = V(Math.cos(a0) * rad1, y1, Math.sin(a0) * rad1);
      const p11 = V(Math.cos(a1) * rad1, y1, Math.sin(a1) * rad1);
      quad(m, p10, p11, p01, p00, shade);
    }
  }
}

/** A flat, two-sided blade of grass. */
export function addBlade(
  m: MeshData,
  opts: { x: number; z: number; height: number; width: number; lean: number; bend: number; shade?: number }
): void {
  const s = opts.shade ?? 1;
  const dx = Math.cos(opts.lean);
  const dz = Math.sin(opts.lean);
  const px = -dz * opts.width * 0.5;
  const pz = dx * opts.width * 0.5;
  const a = V(opts.x - px, 0, opts.z - pz);
  const b = V(opts.x + px, 0, opts.z + pz);
  const mid = V(opts.x + dx * opts.bend * 0.24, opts.height * 0.69, opts.z + dz * opts.bend * 0.24);
  const c = mid.clone().add(V(px * 0.63, 0, pz * 0.63));
  const d = mid.clone().sub(V(px * 0.63, 0, pz * 0.63));
  const tip = V(opts.x + dx * opts.bend, opts.height, opts.z + dz * opts.bend);
  // The grass material already renders both faces.
  quad(m, a, b, c, d, s * 0.65);
  tri(m, d, c, tip, s);
}

/** Alternating pairs of pointed leaves along a woody stem. */
export function addSprig(m: MeshData, end: THREE.Vector3, seed: number): void {
  const rand = makeLocal(seed);
  const angle = Math.atan2(end.z, end.x);
  for (let i = 0; i < 10; i++) {
    const t = 0.23 + 0.085 * i;
    const a = angle + i * 2.4;
    const length = 0.12 + rand() * 0.19;
    const base = end.clone().multiplyScalar(t);
    const reach = V(Math.cos(a) * length, length * (rand() - 0.24), Math.sin(a) * length);
    const side = V(-Math.sin(a), rand() - 0.5, Math.cos(a)).multiplyScalar(length * 0.29);
    const middle = base.clone().addScaledVector(reach, 0.44);
    middle.y += 0.032;
    const tip = base.clone().add(reach);
    const shade = (0.45 + t * 0.66) * (0.8 + rand() * 0.38);
    tri(m, base, middle.clone().sub(side), tip, shade);
    tri(m, base, tip, middle.clone().add(side), shade * 0.92);
  }
}

/** A triangular stalk for the near-shore reed beds. */
export function addReed(
  m: MeshData,
  opts: { x: number; z: number; height: number; radius: number; bendX: number; bendZ: number; shade?: number }
): void {
  const s = opts.shade ?? 1;
  const r = opts.radius;
  const midY = opts.height * 0.55;
  const tipX = opts.x + opts.bendX;
  const tipZ = opts.z + opts.bendZ;
  const midX = opts.x + opts.bendX * 0.5;
  const midZ = opts.z + opts.bendZ * 0.5;
  const faces = 3;
  for (let i = 0; i < faces; i++) {
    const a0 = (i / faces) * Math.PI * 2;
    const a1 = ((i + 1) / faces) * Math.PI * 2;
    const b0 = V(opts.x + Math.cos(a0) * r, 0, opts.z + Math.sin(a0) * r);
    const b1 = V(opts.x + Math.cos(a1) * r, 0, opts.z + Math.sin(a1) * r);
    const m0 = V(midX + Math.cos(a0) * r * 0.6, midY, midZ + Math.sin(a0) * r * 0.6);
    const m1 = V(midX + Math.cos(a1) * r * 0.6, midY, midZ + Math.sin(a1) * r * 0.6);
    quad(m, b0, b1, m1, m0, s * 0.9);
    const tip = V(tipX, opts.height, tipZ);
    tri(m, m0, m1, tip, s);
    tri(m, m0, tip, m1, s * 0.86);
  }
}

/** Fan of blades forming one grass tuft. */
export function addGrassTuft(
  m: MeshData,
  opts: { blades?: number; height: number; radius: number; seed?: number; shade?: number }
): void {
  const n = opts.blades ?? 4;
  const rng = makeLocal(opts.seed ?? 3);
  for (let i = 0; i < n; i++) {
    const a = rng() * Math.PI * 2;
    const r = opts.radius * Math.sqrt(rng());
    addBlade(m, {
      x: Math.cos(a) * r,
      z: Math.sin(a) * r,
      height: opts.height * (0.6 + rng() * 0.7),
      width: opts.height * (0.023 + rng() * 0.049),
      lean: rng() * Math.PI * 2,
      bend: opts.height * (0.12 + rng() * 0.3),
      shade: (opts.shade ?? 1) * (0.85 + rng() * 0.3),
    });
  }
}

function makeLocal(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * UV projection for the leaf atlas.
 *
 * The atlas is now genuinely TILEABLE (every leaf is drawn at all nine tile
 * offsets, and there is no transparent border), and the texture uses
 * `RepeatWrapping`. UVs may therefore run past 0..1 and still land on leaves.
 *
 * The previous version could not assume that, so it clamped every face into a
 * small "safe window" in the middle of the tile and scaled the UVs down to fit.
 * The consequence was that a canopy quad could never sample more than ~0.29 of
 * the tile, i.e. the leaves were permanently oversized and the crown read as
 * big blocky cards no matter how the geometry was authored.
 */
/** One tile of leaf texture covers about this many metres of surface. */
const UV_TILE_METRES = 0.9;

/**
 * Deterministic per-face UV offset so neighbouring faces sample different parts
 * of the atlas (otherwise a canopy looks like wallpaper).
 */
function faceOffset(px: number, py: number, pz: number): [number, number, number] {
  const qx = Math.round(px * 0.5);
  const qy = Math.round(py * 0.5);
  const qz = Math.round(pz * 0.5);
  const h1 = Math.sin(qx * 12.9898 + qy * 78.233 + qz * 37.719) * 43758.5453;
  const h2 = Math.sin(qx * 39.3467 + qy * 11.135 + qz * 83.155) * 24634.6345;
  const h3 = Math.sin(qx * 21.7013 + qy * 51.317 + qz * 17.173) * 31245.8713;
  return [h1 - Math.floor(h1), h2 - Math.floor(h2), (h3 - Math.floor(h3)) * Math.PI * 2];
}

/**
 * Convert the accumulator into a BufferGeometry.
 *
 * UVs are a per-FACE dominant-axis projection, mapped into the atlas's opaque
 * interior with a per-face offset + rotation (see {@link faceWindow}).
 *
 * Two bugs are avoided here:
 *   * per-VERTEX axis choice could shear the texture inside a triangle, so the
 *     axis is chosen from the face normal instead;
 *   * a naive metre-scale tiling crosses the atlas's transparent rim, which
 *     alpha-tests the geometry away. The face extent therefore clamps the UV
 *     scale so a face never leaves the safe window.
 *
 * Vertices are deliberately NOT welded: the species are low-poly and welding
 * would cost more time than it saves in VRAM at these counts.
 */
export function toGeometry(m: MeshData, withShade: boolean): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(m.positions, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(m.normals, 3));
  if (withShade) {
    g.setAttribute("color", new THREE.Float32BufferAttribute(m.colors, 3));
  }

  const triCount = m.positions.length / 9;
  const uvs = new Float32Array(triCount * 6);
  const baseScale = 1 / UV_TILE_METRES;
  // Leaf cards supply their own atlas window; everything else is projected.
  const hasOverrides = m.uvFlags.length * 3 === m.positions.length;
  const ax = new THREE.Vector3();
  const bx = new THREE.Vector3();
  const cx = new THREE.Vector3();

  for (let t = 0; t < triCount; t++) {
    const o = t * 9;
    if (
      hasOverrides &&
      m.uvFlags[t * 3] === 1 &&
      m.uvFlags[t * 3 + 1] === 1 &&
      m.uvFlags[t * 3 + 2] === 1
    ) {
      for (let k = 0; k < 3; k++) {
        uvs[t * 6 + k * 2] = m.uvs[(t * 3 + k) * 2];
        uvs[t * 6 + k * 2 + 1] = m.uvs[(t * 3 + k) * 2 + 1];
      }
      continue;
    }
    ax.set(m.positions[o], m.positions[o + 1], m.positions[o + 2]);
    bx.set(m.positions[o + 3], m.positions[o + 4], m.positions[o + 5]);
    cx.set(m.positions[o + 6], m.positions[o + 7], m.positions[o + 8]);
    // The geometric face normal drives the projection so all three vertices of
    // a triangle always agree on which plane they are projected on.
    const n = faceNormal(ax, bx, cx);
    const anx = Math.abs(n.x);
    const any = Math.abs(n.y);
    const anz = Math.abs(n.z);
    let axis: 0 | 1 | 2; // 0 = project XZ, 1 = project ZY, 2 = project XY
    if (any >= anx && any >= anz) axis = 0;
    else if (anx >= anz) axis = 1;
    else axis = 2;

    const proj = (p: THREE.Vector3): [number, number] => [
      axis === 1 ? p.z : p.x,
      axis === 0 ? p.z : p.y,
    ];
    const [a0, a1] = proj(ax);
    const [b0, b1] = proj(bx);
    const [c0, c1] = proj(cx);

    const mid0 = (a0 + b0 + c0) / 3;
    const mid1 = (a1 + b1 + c1) / 3;
    const [offU, offV, rot] = faceOffset(mid0, mid1, axis + t * 0.37);
    const cos = Math.cos(rot);
    const sin = Math.sin(rot);

    // Plain metre-scale projection, wrapping allowed (RepeatWrapping atlas).
    const uv = (p0: number, p1: number): [number, number] => {
      const d0 = (p0 - mid0) * baseScale;
      const d1 = (p1 - mid1) * baseScale;
      return [offU + d0 * cos - d1 * sin, offV + d0 * sin + d1 * cos];
    };
    const [ua, va] = uv(a0, a1);
    const [ub, vb] = uv(b0, b1);
    const [uc, vc] = uv(c0, c1);
    uvs[t * 6] = ua;
    uvs[t * 6 + 1] = va;
    uvs[t * 6 + 2] = ub;
    uvs[t * 6 + 3] = vb;
    uvs[t * 6 + 4] = uc;
    uvs[t * 6 + 5] = vc;
  }
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));

  g.computeBoundingSphere();
  g.computeBoundingBox();
  return g;
}


