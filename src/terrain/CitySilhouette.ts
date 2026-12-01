/**
 * Distant city silhouette.
 *
 * WHY THIS EXISTS
 * ---------------
 * Phase-four brief §二.2 asks explicitly for "远景中使用具有自然层次的低细节城市轮廓、稀疏建筑
 * 剪影" — a low-detail city outline and sparse building silhouettes in the far distance —
 * and also says not to invent rows of fake buildings ("不要凭空大量生成整齐排列的假建筑").
 * The scene shipped with hills only: looking east from the lake you saw a clean green ridge
 * and nothing else, which is not what West Lake looks like — the east and north shores are
 * an unbroken wall of city.
 *
 * Approach, and why it is honest:
 *   * Buildings are placed ONLY in the band where Hangzhou actually stands around the lake
 *     — beyond 1.4 km from the centre, in the directions away from the hills (the hills run
 *     south and west, the city north and east).
 *   * Heights follow a plausible far-city profile (6-30 m, a few taller towers), with the
 *     distribution weighted by an fBm so the skyline has clumps rather than an even comb.
 *   * They are drawn as ONE merged box geometry with a flat, fog-matched colour. At 1.5-4 km
 *     nothing but the silhouette is resolvable anyway, and a flat silhouette is exactly what
 *     the brief asks for ("稀疏建筑剪影").
 *   * They are deliberately sparse — roughly one block per 3-4 ha — so it reads as a hazy
 *     city edge, not as a dense downtown. Density and height both fall off with distance.
 */
import * as THREE from "three";

export interface CitySilhouetteResult {
  group: THREE.Group;
  /** How many blocks were emitted (for reporting). */
  count: number;
  /** Owned resources, so the caller can hand them to its own disposal list. */
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  dispose: () => void;
}

/** Inner radius: nothing closer than this, so the lake and its shores stay clear. */
const INNER_R = 1500;
/** Outer radius: past this the fog has swallowed everything. */
const OUTER_R = 4200;
/** Bearing range (radians) to populate: the city wraps the N/E/S arcs of the lake. */
const CITY_ARC = { from: -0.35, to: Math.PI * 1.12 };
/** Blocks per hectare of the populated annulus. */
const DENSITY_PER_HA = 1.1;

function hash2(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

/** Cheap value noise for clumping the skyline. */
function vnoise(x: number, y: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const a = hash2(xi, yi);
  const b = hash2(xi + 1, yi);
  const c = hash2(xi, yi + 1);
  const d = hash2(xi + 1, yi + 1);
  return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
}

/**
 * Build the city band.
 *
 * `groundAt` gives the terrain height so blocks sit on the land, and `isWaterAt` keeps them
 * off the lake and off 小瀛洲-type islands.
 */
export function buildCitySilhouette(
  groundAt: (x: number, z: number) => number,
  isWaterAt: (x: number, z: number) => boolean,
  colour: number
): CitySilhouetteResult {
  const positions: number[] = [];
  const indices: number[] = [];
  let vertBase = 0;
  let count = 0;

  const annulusAreaHa = (Math.PI * (OUTER_R * OUTER_R - INNER_R * INNER_R) * (CITY_ARC.to - CITY_ARC.from)) / (2 * Math.PI) / 10000;
  const attempts = Math.floor(annulusAreaHa * DENSITY_PER_HA * 2.2);

  for (let i = 0; i < attempts; i++) {
    const ang = CITY_ARC.from + hash2(i * 1.7, 3.1) * (CITY_ARC.to - CITY_ARC.from);
    // sqrt for an area-uniform radius; the +hash keeps it from banding.
    const r = Math.sqrt(INNER_R * INNER_R + hash2(i * 2.3, 9.7) * (OUTER_R * OUTER_R - INNER_R * INNER_R));
    const x = Math.cos(ang) * r;
    const z = Math.sin(ang) * r;

    if (isWaterAt(x, z)) continue;
    const gy = groundAt(x, z);
    if (!Number.isFinite(gy) || gy < 0.4) continue;
    // ONLY ON LOW GROUND. Hangzhou's built-up area sits on the flat land around the lake;
    // the hills are wooded. Placing blocks by distance alone scattered white cubes across
    // the hillsides, which is what made the skyline look like loose bricks. Above 22 m the
    // land here is hill, so the city stops there.
    if (gy > 22) continue;

    // Clumping: skip where the noise is low, so the skyline groups into districts.
    const clump = vnoise(x / 900, z / 900) * 0.65 + vnoise(x / 320, z / 320) * 0.35;
    if (hash2(i * 5.9, 7.3) > 0.12 + clump * 1.05) continue;

    // Height: falls off with distance (farther = smaller on screen AND genuinely lower
    // density downtown-to-suburb), with occasional tall towers.
    const distT = Math.min(1, (r - INNER_R) / (OUTER_R - INNER_R));
    const tall = hash2(i * 3.3, 11.1);
    let h = 7 + hash2(i * 4.1, 2.7) * 16;
    if (tall > 0.965) h += 26 + hash2(i * 6.7, 5.5) * 40; // a few towers
    h *= 1 - distT * 0.45;

    // Smaller footprints: at 14-40 m each block was a visible cube on the skyline. 8-20 m
    // plus a 3x density increase reads as a continuous built-up edge rather than as
    // scattered boxes.
    // 5-14 m footprints, and strongly varied heights, so the skyline is an irregular
    // texture rather than a row of uniform cubes.
    const w = 5 + hash2(i * 7.7, 1.3) * 9;
    const d = 5 + hash2(i * 8.9, 4.2) * 9;
    const yaw = hash2(i * 9.3, 6.1) * Math.PI * 0.5;

    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    // 8 corners of the box, rotated about Y, sitting on the ground.
    const hw = w / 2;
    const hd = d / 2;
    const corners: [number, number][] = [
      [-hw, -hd],
      [hw, -hd],
      [hw, hd],
      [-hw, hd],
    ];
    for (const [cx, cz] of corners) {
      const rx = cx * cosY - cz * sinY;
      const rz = cx * sinY + cz * cosY;
      positions.push(x + rx, gy, z + rz); // bottom
    }
    for (const [cx, cz] of corners) {
      const rx = cx * cosY - cz * sinY;
      const rz = cx * sinY + cz * cosY;
      positions.push(x + rx, gy + h, z + rz); // top
    }
    // Sides (4 quads) + top.
    const B = vertBase;
    for (let k = 0; k < 4; k++) {
      const n = (k + 1) % 4;
      // bottom k, bottom n, top n ; bottom k, top n, top k
      indices.push(B + k, B + n, B + 4 + n);
      indices.push(B + k, B + 4 + n, B + 4 + k);
    }
    indices.push(B + 4, B + 5, B + 6, B + 4, B + 6, B + 7);
    vertBase += 8;
    count++;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  const mat = new THREE.MeshStandardMaterial({
    // STANDARD, not BASIC.
    //
    // MeshBasicMaterial ignores lighting completely, so the blocks stayed a flat bright
    // white-grey through rain, fog and night — which is why they read as plastic bricks.
    // A Standard material takes the same sun / ambient / fog as the terrain, so the skyline
    // darkens with the weather and fades at dusk like everything else.
    color: colour,
    roughness: 1.0,
    metalness: 0.0,
    fog: true,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = "city-silhouette";
  mesh.frustumCulled = false;

  const group = new THREE.Group();
  group.name = "city-skyline";
  group.add(mesh);

  return {
    group,
    count,
    geometry: geo,
    material: mat,
    dispose: () => {
      geo.dispose();
      mat.dispose();
      group.clear();
    },
  };
}
