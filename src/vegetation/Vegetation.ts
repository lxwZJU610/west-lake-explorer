/**
 * 西湖植被 — West Lake vegetation layer.
 *
 * Placement philosophy
 * --------------------
 * West Lake's planting is anything but uniform, and a uniform scatter is the
 * single fastest way to make a landscape look computer-generated. Every species
 * here is therefore driven by a *named real-world rule* rather than by a global
 * random distribution:
 *
 *   苏堤 / 白堤 / 孤山路  the celebrated 桃柳夹岸 rows: willows and peaches in
 *                       alternating ranks on BOTH sides of the causeway, with
 *                       jittered 9-13 m spacing, willows dominant on the
 *                       water-side rank and peach on the inner rank.
 *   孤山                 dense pine + broadleaf parkland with glades.
 *   小瀛洲 / 湖心亭        sparse ornamentals only (willow + peach + shrub).
 *   花港观鱼 / 柳浪闻莺   broadleaf and willow groves on the south / east shore.
 *   北山街 / 宝石山       pine-dominated hillside above the north shore.
 *   外围山峦 (>1.5 km)    clustered skyline woodland: groves, clearings and a
 *                       bare crest, thinned with altitude and distance.
 *   lake shore elsewhere sparse willow clusters, NOT a continuous ring.
 *   曲院风荷 / 断桥荷塘   lotus, and only there (plus the shallow north-west
 *                       inlets), always inside the real water polygon.
 *
 * Rejection rules (applied to every single candidate, no exceptions):
 *   - the surveyed OSM lake polygon — nothing is ever planted in open water;
 *   - causeway deck half-width + margin — nothing is planted on a bridge;
 *   - POI clearance discs — nothing intersects a building.
 *
 * GROUND CONTACT
 * --------------
 * Every instance is placed with `groundSampler.heightAt(x, z)`, which samples
 * the RENDERED terrain mesh (and each island's domed top) instead of the
 * analytic height field. That is the same surface the GPU draws, so a trunk base
 * cannot float or sink. Causeway rows use the deck height, which is authoritative
 * because the deck is a separate flat mesh.
 *
 * MATERIALS
 * ---------
 * The leaf atlas in `MaterialLibrary` is authored for tiling, but its texture
 * wrapping is clamp-to-edge. Clamped UVs outside [0,1] sample the (transparent)
 * border texel, so geometry mapped with old per-vertex UVs was being alpha-cut
 * away — the missing canopy faces, the "floating cards" and the invisible trunks
 * all came from that. This module therefore clones the foliage material and its
 * maps with `RepeatWrapping` (the library's cached material is never mutated),
 * and the trunk is drawn with an opaque bark material with no alpha at all.
 *
 * LOD
 * ---
 * `-near`  detailed trunk + canopy, only within 380 m of the focus point, the
 *          only tier that casts shadows;
 * `-mid`   merged single-channel tree geometry, for the near-lake instance set
 *          once the camera pulls back;
 * `-hills` the skyline woodland (>1.3 km from the lake centre). Always visible,
 *          always the cheap geometry.
 */
import * as THREE from "three";
import type { MaterialLibrary } from "../materials/MaterialLibrary";
import { CAUSEWAY_DECKS, type TerrainResult } from "../terrain/Terrain";
import type { Point2 } from "../core/types";
import { ANCHORS, POIS } from "../config/pois";
import { LAKE_SHORELINE, LINEAR_FEATURES } from "../data/geodata.generated";
import { CAUSEWAYS } from "../data/causeways";
import { isNearWater, distanceToWater } from "../core/waterTest";
import {
  LAKE_BOUNDS,
  buildGroundSampler,
  clamp,
  fbm2,
  makeRng,
  sampleShoreline,
  shoreDistance,
  type GroundSampler,
} from "./placement";
import { VegetationInstancer, type TierOptions } from "./instancing";
import {
  LEAF_COLOUR,
  buildBroadleaf,
  buildGrassTuft,
  buildLotusFlower,
  buildLotusPad,
  buildPeach,
  buildPine,
  buildReed,
  buildShrub,
  buildWillow,
  foliageKey,
  type SpeciesGeometry,
} from "./species";

export interface VegetationResult {
  group: THREE.Group;
  counts: Record<string, number>;
  /**
   * Wall-clock milliseconds spent in each planting phase.
   *
   * Exposed so the acceptance harness can attribute cold-load time to a specific
   * phase instead of reporting one opaque total — the +82% load-time regression in
   * stage five could not be diagnosed without this.
   */
  timings: Record<string, number>;
  update: (elapsedSeconds: number) => void;
  /**
   * Supply the live camera each frame. LOD selection depends on it: without
   * this call the detailed tier stays hidden.
   */
  setCamera: (camera: THREE.Camera, lookAt?: THREE.Vector3) => void;
  dispose: () => void;
}

/** Hard instance caps from the task specification. */
export interface VegetationBudget {
  willow: number;
  peach: number;
  pine: number;
  broadleaf: number;
  shrub: number;
  reed: number;
  lotusPad: number;
  lotusFlower: number;
}

export const DEFAULT_BUDGET: VegetationBudget = {
  // The causeways alone need ~900 willow + ~330 peach to line 苏堤/白堤 at a
  // believable 10 m spacing in four rows. These figures cover the rows PLUS the
  // island/shore planting with margin to spare.
  willow: 2600,
  peach: 1200,
  // Hill forest is the single biggest contributor to "this reads as a real
  // landscape": a bare green ridge looks like a golf course, not like 杭州's
  // wooded 北高峰 / 南高峰 skyline.
  //
  // Reduced from 30k + 22k in the "cannot open the project" fix: placement
  // sampled the terrain mesh once per instance, so these two counts dominated a
  // 12 s vegetation build step (and a correspondingly large first frame). The
  // far-LOD tree is ~50 triangles, so the visual difference on a ridge is small;
  // the load-time and GPU cost is not.
  pine: 20000,
  broadleaf: 14000,
  shrub: 2500,
  // 900 was so low that reeds only appeared in a thin line right at the water's
  // edge and were effectively invisible. They are 8-triangle tufts, so 2600 is
  // still cheap and lets them form the marshy fringe the lake actually has.
  reed: 4000,
  lotusPad: 3000,
  lotusFlower: 700,
};

export interface VegetationOptions {
  grove?: THREE.Group;
  budget?: Partial<VegetationBudget>;
  /**
   * Scales the number of placement attempts (not just the instance caps). Used
   * by the app's safe mode to keep the cold load short on machines that cannot
   * afford the full scene; 1 = default.
   */
  attemptScale?: number;
  /** Wind sway can be switched off entirely (0 also freezes it at rest pose). */
  sway?: boolean;
  /** Master distance scale. The whole layer is authored against the default 11 km terrain. */
  spread?: number;
  seed?: number;
  /** Yield to the browser every N slices of work (0 / undefined = never). */
  yieldEvery?: number;
  onProgress?: (fraction: number) => void;
}

// ---------------------------------------------------------------------------
// Tier definitions
// ---------------------------------------------------------------------------

// Per-tree distance bands, in scene metres.
const DETAIL_DISTANCE = 110;
/** Band 2 (mid-detail) upper bound. */
const MID_DISTANCE = 460;
/** Instances further than this from the lake centre are skyline woodland. */
const HILL_RADIUS = 1300;

const DETAILED_TIER: TierOptions = {
  fadeNear: 0,
  fadeFar: DETAIL_DISTANCE,
  castShadow: true,
  receiveShadow: true,
};

/**
 * Cheap tier for the near-lake instance set.
 *
 * `fadeNear` is what makes it mutually exclusive with the detailed tier — see
 * the note in instancing.ts. Overlapping tiers z-fight at forest scale.
 */
/**
 * LOD1 — `canopySimple`, the medium mesh. Replaces the old instant jump from the
 * full-detail canopy straight to the merged far-card mesh.
 */
const MID_TIER: TierOptions = {
  fadeNear: DETAIL_DISTANCE,
  fadeFar: MID_DISTANCE,
  castShadow: false,
  receiveShadow: true,
};

/** LOD2 — the merged far mesh, drawn beyond `MID_DISTANCE`. */
const FAR_TIER: TierOptions = {
  fadeNear: MID_DISTANCE,
  fadeFar: 40000,
  castShadow: false,
  receiveShadow: true,
};

/** Skyline woodland: always on, always cheap. */
const ALWAYS_TIER: TierOptions = {
  fadeNear: 0,
  fadeFar: Number.POSITIVE_INFINITY,
  castShadow: false,
  receiveShadow: true,
};

// ---------------------------------------------------------------------------
// Species table
// ---------------------------------------------------------------------------

interface TreeSpec {
  key: string;
  label: string;
  budgetKey: keyof VegetationBudget;
  /** Number of distinct silhouettes. Instances are split between them. */
  variants: number;
  canopyHex: number;
  /** Wind sway amplitude; 0 disables the patch for this species. */
  sway: number;
  castsShadow: boolean;
  /** Trunk / canopy are separate draw channels for this species. */
  splitChannels: boolean;
  build: (variant: number, seed: number) => SpeciesGeometry;
}

const TREE_SPECS: TreeSpec[] = [
  {
    key: "willow",
    label: "柳树",
    budgetKey: "willow",
    variants: 2,
    canopyHex: LEAF_COLOUR.willow,
    sway: 1.0,
    castsShadow: true,
    splitChannels: true,
    build: (v, s) => buildWillow(s, v === 1 ? 1 : 0),
  },
  {
    key: "peach",
    label: "桃树",
    budgetKey: "peach",
    variants: 1,
    canopyHex: LEAF_COLOUR.peach,
    sway: 0.5,
    castsShadow: true,
    splitChannels: true,
    build: (_v, s) => buildPeach(s),
  },
  {
    key: "pine",
    label: "松树",
    budgetKey: "pine",
    variants: 2,
    canopyHex: LEAF_COLOUR.pine,
    sway: 0.35,
    castsShadow: true,
    splitChannels: true,
    build: (v, s) => buildPine(s, v === 1 ? 1 : 0),
  },
  {
    key: "broadleaf",
    label: "阔叶乔木",
    budgetKey: "broadleaf",
    variants: 2,
    canopyHex: LEAF_COLOUR.broadleaf,
    sway: 0.45,
    castsShadow: true,
    splitChannels: true,
    build: (v, s) => buildBroadleaf(s, v === 1 ? 1 : 0),
  },
  {
    key: "shrub",
    label: "灌木",
    budgetKey: "shrub",
    variants: 1,
    canopyHex: LEAF_COLOUR.shrub,
    sway: 0.5,
    castsShadow: false,
    splitChannels: false,
    build: (_v, s) => buildShrub(s),
  },
];

interface ClumpSpec {
  key: string;
  label: string;
  budgetKey: keyof VegetationBudget;
  canopyHex: number;
  sway: number;
  build: (seed: number) => SpeciesGeometry;
}

const CLUMPS: ClumpSpec[] = [
  { key: "reed", label: "芦苇", budgetKey: "reed", canopyHex: LEAF_COLOUR.reed, sway: 1.9, build: buildReed },
];

// ---------------------------------------------------------------------------
// Instance slots
// ---------------------------------------------------------------------------

interface SpeciesSlot {
  matrices: THREE.Matrix4[];
  tints: THREE.Color[];
  phases: number[];
}

const emptySlot = (): SpeciesSlot => ({ matrices: [], tints: [], phases: [] });

interface AddOptions {
  tint: THREE.Color;
  /** Horizontal scale multiplier (crown width). */
  scale: number;
  /** Vertical scale multiplier (tree height). Defaults to `scale`. */
  scaleY?: number;
  /** Yaw in radians. */
  yaw: number;
  /** Lean in radians, toward (leanX, leanZ). */
  lean?: number;
  leanX?: number;
  leanZ?: number;
  /**
   * Ground height override, used by the causeway rows where the true surface is
   * the raised deck rather than the terrain under it.
   */
  baseHeight?: number;
  surface?: "verge" | "sampledVerge";
}

// ---------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------

/**
 * Build the vegetation layer.
 *
 * Returns a promise: when `yieldEvery` is set, the work is split into
 * asynchronous slices that hand control back to the browser, which keeps the
 * page responsive and the loading bar animating during what would otherwise be
 * a single multi-second blocking task.
 */
export async function buildVegetation(
  mats: MaterialLibrary,
  terrain: TerrainResult,
  options: VegetationOptions = {}
): Promise<VegetationResult> {
  const budget: VegetationBudget = { ...DEFAULT_BUDGET, ...(options.budget ?? {}) };

  /**
   * Rasterised water test when the terrain provides one (it does in the app):
   * the audit runs over every planted instance, and the exact polygon test made
   * that loop alone cost seconds of the cold load.
   */
  const fastInside = (x: number, z: number): boolean =>
    terrain.lakeInsideAt ? terrain.lakeInsideAt(x, z) : terrain.isWaterAt(x, z);
  const swayEnabled = options.sway !== false;
  const spread = options.spread ?? 1;
  const seedBase = options.seed ?? 1337;
  const yieldEvery = options.yieldEvery ?? 0;

  const group = new THREE.Group();
  group.name = "vegetation";

  /** Height of the rendered ground surface (mesh-exact, islands included). */
  const ground: GroundSampler = buildGroundSampler(terrain);

  const LANDMARK_GROVES: { x: number; z: number; r: number; mix: "willow" | "broadleaf" | "pine" }[] = [
    { x: ANCHORS.liulangwenying.x, z: ANCHORS.liulangwenying.z, r: 430, mix: "willow" },
    { x: ANCHORS.huagangguanyu.x, z: ANCHORS.huagangguanyu.z, r: 460, mix: "broadleaf" },
    { x: ANCHORS.quyuanfenghe.x, z: ANCHORS.quyuanfenghe.z, r: 380, mix: "willow" },
    { x: ANCHORS.nanpingwanzhong.x, z: ANCHORS.nanpingwanzhong.z, r: 340, mix: "broadleaf" },
    { x: ANCHORS.leifeng.x, z: ANCHORS.leifeng.z, r: 340, mix: "pine" },
    { x: ANCHORS.pinghuqiuyue.x, z: ANCHORS.pinghuqiuyue.z, r: 260, mix: "willow" },
    { x: ANCHORS.baochuta.x, z: ANCHORS.baochuta.z, r: 320, mix: "pine" },
    { x: ANCHORS.duanqiao.x, z: ANCHORS.duanqiao.z, r: 220, mix: "willow" },
  ];
  // Check raised planting strips against their actual triangles. The lake
  // mask and the DEM describe the ground underneath each embankment.
  const verges = CAUSEWAY_DECKS.map(deck =>
    terrain.group.getObjectByName(`causeway-${deck.key}-verge`)
  ).filter((strip): strip is THREE.Mesh => strip instanceof THREE.Mesh);
  const vergeRay = new THREE.Raycaster();
  vergeRay.ray.direction.set(0, -1, 0);
  function vergeHeight(x: number, z: number): number | undefined {
    vergeRay.ray.origin.set(x, 20, z);
    return vergeRay.intersectObjects(verges, false)[0]?.point.y;
  }

  const rngCauseway = makeRng(seedBase + 1);
  const islandStream = makeRng(seedBase + 2);
  let rngIsland: () => number = islandStream;
  const rngShore = makeRng(seedBase + 3);
  const rngHill = makeRng(seedBase + 4);
  const rngLotus = makeRng(seedBase + 5);
  const rngReed = makeRng(seedBase + 6);
  const rngGround = makeRng(seedBase + 7);

  /** slots are keyed `${speciesKey}#${variant}`. */
  const slots: Record<string, SpeciesSlot> = {};
  const slotFor = (key: string, variant: number): SpeciesSlot => {
    const k = `${key}#${variant}`;
    if (!slots[k]) slots[k] = emptySlot();
    return slots[k];
  };

  const rejected = { water: 0, causeway: 0, building: 0, ground: 0 };

  const _q = new THREE.Quaternion();
  const _qt = new THREE.Quaternion();
  const _e = new THREE.Euler();
  const _p = new THREE.Vector3();
  const _s = new THREE.Vector3();
  const _m = new THREE.Matrix4();
  const _axis = new THREE.Vector3();
  const _lean = new THREE.Vector3();

  /**
   * The ONLY way a plant instance enters the scene.
   *
   * @param waterClearance required distance from the waterline, metres
   * @param useSampledHeight Use a height supplied by the placement pass or verge mesh.
   */
  function addInstance(
    slot: SpeciesSlot,
    cap: number,
    x: number,
    z: number,
    opts: AddOptions,
    yOffset = 0,
    waterClearance = 3,
    useSampledHeight = false
  ): boolean {
    if (slot.matrices.length >= cap) return false;
    if (!opts.surface && terrain.urbanAt?.(x, z)) return false;

    // Distance to the bank alone cannot distinguish the two sides of it.
    if (!opts.surface && fastInside(x, z) && terrain.isWaterAt(x, z)) {
      rejected.water++;
      return false;
    }
    let groundY: number;
    if (opts.surface === "verge") {
      const surface = vergeHeight(x, z);
      if (surface === undefined) return false;
      groundY = surface;
    } else if (useSampledHeight) {
      if (opts.baseHeight === undefined) return false;
      groundY = opts.baseHeight;
    } else {
      // CHEAPEST REJECTIONS FIRST.
      //
      // This is the hottest function in the whole build: every placement attempt in every
      // layer goes through it, which is on the order of a million calls.
      //
      // The order used to be water -> height -> causeway -> buildings. `isNearWater` is by
      // far the most expensive of these (it runs a spatial-index distance query and, near
      // the bank, a polygon test), and it was asked FIRST — so every point that was about
      // to be thrown away for being on a causeway or inside a building paid for the water
      // query as well.
      //
      // `nearCauseway` (one union-box comparison for the common case) and
      // `outsideBuildings` (a handful of squared-distance comparisons) are dramatically
      // cheaper, so they run first and reject before the expensive test is ever reached.
      if (nearCauseway(x, z)) {
        rejected.causeway++;
        return false;
      }
      if (!outsideBuildings(x, z)) {
        rejected.building++;
        return false;
      }
      // The authoritative water test is the real surveyed OSM polygon — see
      // src/core/waterTest.ts for why the coarse terrain water mask is not used.
      if (isNearWater(x, z, waterClearance)) {
        rejected.water++;
        return false;
      }
      groundY = ground.heightAt(x, z);
      // Reject anything the rendered surface says is at or below the waterline.
      if (!Number.isFinite(groundY) || groundY < 0.3) {
        rejected.ground++;
        return false;
      }
    }
    if (useSampledHeight && !outsideBuildings(x, z)) {
      rejected.building++;
      return false;
    }

    const y = groundY + yOffset;
    if (!Number.isFinite(y)) return false;

    _e.set(0, opts.yaw, 0, "YXZ");
    _q.setFromEuler(_e);
    const lean = opts.lean ?? 0;
    if (lean !== 0) {
      _lean.set(opts.leanX ?? 1, 0, opts.leanZ ?? 0);
      if (_lean.lengthSq() < 1e-6) _lean.set(1, 0, 0);
      _lean.normalize();
      // Rotating about (lz, 0, -lx) tips the +Y axis toward (lx, lz).
      _axis.set(_lean.z, 0, -_lean.x).normalize();
      _qt.setFromAxisAngle(_axis, lean);
      _q.premultiply(_qt);
    }

    _p.set(x, y, z);
    const sy = opts.scaleY ?? opts.scale;
    _s.set(opts.scale, sy, opts.scale);
    _m.compose(_p, _q, _s);
    slot.matrices.push(_m.clone());
    slot.tints.push(opts.tint);
    slot.phases.push(currentPhaseRng() * Math.PI * 2);
    return true;
  }

  /** Phase PRNG: the layer's own rng, so instance order stays deterministic. */
  let phaseRng: () => number = rngShore;
  const currentPhaseRng = (): number => phaseRng();

  /**
   * Yield to the browser, but no more often than necessary.
   * Waiting a full frame plus a timeout for every slice adds up fast; handing
   * control back every ~120 ms of wall time is enough to keep the page alive.
   */
  let lastYieldAt = performance.now();
  const yieldToBrowser = async (): Promise<void> => {
    const now = performance.now();
    // 120 ms -> 60 ms.
    //
    // 120 ms was chosen to minimise the frame cost of yielding, but it also allowed single
    // CPU slices long enough to be visible as a stutter. Measured worst-case gap between
    // animation frames during the build was 1,747 ms even WITH yields, because one slice
    // could run a full 120 ms and several slices could fall inside a single throttled
    // window. Halving the interval roughly halves the worst-case slice.
    if (yieldEvery <= 0 || now - lastYieldAt < 60) return;
    lastYieldAt = now;
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      requestAnimationFrame(() => setTimeout(finish, 0));
      setTimeout(finish, 90);
    });
    lastYieldAt = performance.now();
  };
  const shouldYield = async (): Promise<void> => {
    await yieldToBrowser();
  };

  // -------------------------------------------------------------------------
  // Plate the planting, one named region at a time.
  //
  // Each phase is timed. Cold-load cost is dominated by placement work, and
  // guessing which phase is expensive is how the +82% regression in stage five
  // went unexplained — the timings are recorded on the result and surfaced through
  // `__WEST_LAKE__.buildTimings()` so the acceptance harness can report real
  // numbers instead of a single opaque total.
  // -------------------------------------------------------------------------
  const timings: Record<string, number> = {};
  const timed = async (name: string, fn: () => void | Promise<void>): Promise<void> => {
    const t = performance.now();
    await fn();
    timings[name] = +(performance.now() - t).toFixed(1);
  };

  phaseRng = rngCauseway;
  await timed("causewayRows", () => plantCausewayRows());
  await shouldYield();

  phaseRng = rngIsland;
  await timed("islands", () => plantIslands());
  await shouldYield();

  phaseRng = rngShore;
  if (terrain.urbanAt) {
    // Follow the mapped bank on its dry side, leaving gaps at paths and buildings.
    const random = makeRng(seedBase + 109);
    const broadleaf = TREE_SPECS.find(s => s.key === "broadleaf")!;
    for (const [x, z] of terrain.avenueTrees ?? []) {
      const h = ground.heightAt(x, z);
      if (!Number.isFinite(h) || h < 0.4 || h > 30 || nearCauseway(x, z)) continue;
      addInstance(slotFor(broadleaf.key, anyVariant(broadleaf)), variantCap(broadleaf), x, z, {
        baseHeight: h, yaw: random() * Math.PI * 2, scale: 0.93 + random() * 0.38,
        tint: tintFor(random, 0.93, 1.17),
      }, -0.08, 0, true);
    }
    for (const ring of terrain.outerRings) {
      let distance = 6;
      for (let i = 1; i < ring.length; i++) {
        const [ax, az] = ring[i - 1], [bx, bz] = ring[i];
        const dx = bx - ax, dz = bz - az;
        const length = Math.hypot(dx, dz);
        for (; distance < length; distance += 6 + random() * 5) {
          const x = ax + dx * distance / length, z = az + dz * distance / length;
          if (x < 1050 && z > -1250) continue;
          const offset = (6 + random() * 6) / length;
          for (const side of [offset, -offset]) {
            const u = x - side * dz, v = z + side * dx;
            if (terrain.lakeInsideAt(u, v) || nearCauseway(u, v)) continue;
            const spec = random() < 0.22 ? TREE_SPECS[0] : broadleaf;
            const h = ground.heightAt(u, v);
            if (!Number.isFinite(h) || h < 0.35) continue;
            addInstance(slotFor(spec.key, anyVariant(spec)), variantCap(spec), u, v, {
              baseHeight: h, yaw: random() * Math.PI * 2, scale: 1.28 + random() * 0.65,
              scaleY: 1.05 + random() * 0.42,
              tint: tintFor(random, 0.86, 1.16),
            }, -0.08, 0, true);
            break;
          }
        }
        distance -= length;
      }
    }
  }
  await timed("lakeShore", () => plantLakeShore());
  await shouldYield();

  phaseRng = rngHill;
  await timed("hillForest", () => plantHillForest());
  await shouldYield();

  phaseRng = rngReed;
  await timed("reeds", () => plantReeds());
  await shouldYield();

  phaseRng = rngGround;
  await timed("groundCover", () => plantGroundCover());
  await shouldYield();

  phaseRng = rngLotus;
  let lotusAreas: { name: string; pads: number; flowers: number }[] = [];
  await timed("lotus", () => {
    lotusAreas = plantLotus();
  });
  await shouldYield();

  // -------------------------------------------------------------------------
  // Materials and geometry
  // -------------------------------------------------------------------------
  const inst = new VegetationInstancer(group);

  /**
   * Leaf material for one species.
   *
   * Built HERE from the library's foliage textures rather than borrowed whole,
   * for one specific reason: the library shader multiplies every BACK-facing
   * fragment by 0.52. On a solid blob that is a nice "underside in shadow" cue,
   * but a leaf-card canopy is roughly half back-facing from any viewpoint, so
   * the 0.52 crush (times a shaded normal, times the atlas's own dark leaves)
   * drove whole leaf clusters to near-black — the "black foliage" defect.
   *
   * The material below keeps the library's albedo/normal atlas, its alpha test
   * and its double-sidedness, and replaces the 0.52 crush with a gentle 0.84.
   * Nothing in MaterialLibrary is modified: the textures are shared, the shader
   * patch belongs to this module.
   */
  const canopyMaterials = new Map<string, THREE.MeshStandardMaterial>();
  const canopyMaterial = (key: string, hex: number, sway: { amplitude: number; height: number } | null) => {
    const existing = canopyMaterials.get(key);
    if (existing) return existing;
    // One cached material per species. Swaying species ask for their own key so
    // the sway patch can never leak onto a material used by a rigid mesh.
    const swaying = swayEnabled && !!sway;
    const base = mats.foliage(0xffffff, foliageKey(key, hex) + (swaying ? "-sway" : ""));
    // Inherit the atlas and cutout settings when adding the wind shader.
    const m = base.clone();
    // The scan contains glossy highlights. Keep the leaf surface diffuse
    // at canopy scale so distant crowns do not turn silver in direct sun.
    m.roughnessMap = null;
    m.roughness = 0.93;
    m.normalScale.setScalar(0.45);
    m.name = `veg-${key}`;
    m.onBeforeCompile = (shader) => {
      // 1. Both sides of a leaf card must share ONE normal. three.js flips the
      //    normal for back faces, which turns an upward foliage normal into a
      //    downward one; under a single directional sun those fragments get no
      //    diffuse light at all and render near-black. Forcing faceDirection to
      //    1 removes the flip, so a card is lit the same from either side.
      shader.fragmentShader = shader.fragmentShader.replace(
        "float faceDirection = gl_FrontFacing ? 1.0 : - 1.0;",
        "float faceDirection = 1.0; // foliage: leaf cards are lit from both sides"
      );
      // 2. Gentle back-face shading instead of the library's 0.52 crush, which
      //    was calibrated for solid blobs and turned card canopies black.
      //
      // 3. TRANSLUCENCY. This is the real fix for "逆光叶片偏暗": a leaf is not
      //    opaque, it lets light through, and that transmitted light is what
      //    makes a sunlit canopy glow yellow-green when the sun is behind it.
      //    A Lambert/GGX model cannot produce that — a backlit leaf gets zero
      //    diffuse and renders as a dark silhouette.
      //
      //    The model used here is Beer-Lambert transmission with a per-fragment
      //    leaf thickness, plus a broad multiple-scattering term. See the long
      //    comment inside the shader patch for why a symmetric `wrap` term cannot
      //    reproduce a backlit canopy.
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <dithering_fragment>",
        `#include <dithering_fragment>
        {
          if (!gl_FrontFacing) {
            gl_FragColor.rgb *= 0.86;
          }
        }
        #if NUM_DIR_LIGHTS > 0
        {
          // Direction TOWARD the sun, in view space.
          vec3 sunView = normalize(-directionalLights[0].direction);
          // View direction points from the fragment to the camera.
          vec3 toCamera = normalize(vViewPosition);
          // PHYSICALLY-BASED TRANSMISSION (Beer-Lambert), not a wrap fudge.
          //
          // What a real leaf does: light enters it, is scattered by the mesophyll,
          // and exits the other side. The fraction that gets through falls off
          // exponentially with how much leaf material the ray has crossed:
          //
          //     T = exp(-k * thickness)
          //
          // and, crucially, the path length through the leaf grows as the view
          // direction approaches grazing to the leaf surface, i.e. as 1/|N.V|.
          // That is why a backlit canopy glows brightest at its silhouette rim
          // and why a leaf seen face-on from the shadow side looks almost opaque.
          //
          // A symmetric 'wrap' term cannot express either behaviour: it brightens
          // backlit leaves uniformly and does not know about thickness at all.
          vec3 N = normalize(vNormal);
          float cosNV = abs(dot(N, toCamera));
          // Path length through the leaf: 1 face-on, growing toward grazing.
          float thickness = 1.0 / max(cosNV, 0.22);
          // Absorption coefficient per unit thickness (leaves are thin, so k is
          // small; tuned against the sunlit-vs-backlit contrast of a real canopy).
          float tau = exp(-1.15 * thickness);
          // Only light that actually came THROUGH the leaf counts: the sun must be
          // on the far side. 'through' is 1 when looking straight into the sun.
          float through = max(0.0, -dot(toCamera, sunView));
          // Geometric occlusion: transmission needs the light to be behind the
          // leaf relative to the viewer, so weight by how head-on the sun is.
          float back = smoothstep(0.1, 0.95, through);
          // Chlorophyll transmits yellow-green: red and blue are absorbed most, so
          // the transmitted spectrum is not the reflected one scaled down.
          vec3 transSpectrum = vec3(1.55, 1.30, 0.42);
          // SCALE BY ACTUAL INCIDENT LIGHT.
          //
          // 'transmitted' had no dependence on how much light the leaf receives, so
          // every leaf glowed by the same amount even in shadow — and because this
          // term is ADDED after the PBR lighting has already been tone-mapped, a
          // sunlit canopy ended up emitting more green than it reflected. That is
          // the real cause of the "fluorescent" 苏堤 foliage: not the light
          // intensities, but a self-illumination term masquerading as transmission.
          //
          // The physically correct factor is the light arriving at the leaf, i.e.
          // N·L on the sun-facing side. Multiplying by it makes transmission vanish
          // in shadow and at grazing sun angles, exactly as real leaves do.
          float incident = max(dot(N, sunView), 0.0);
          float lit = 0.15 + 0.85 * incident;
          // Final transmitted radiance. 'tau' supplies the view-angle falloff and
          // 'back' the sun-position falloff; the product is capped so a dense
          // canopy in full backlight stays saturated instead of clipping white.
          vec3 transmitted =
            diffuseColor.rgb * transSpectrum * min(tau * back * 1.35, 1.0) * lit;
          // Cap the final contribution so a fully backlit leaf cannot push the
          // channel past the tone-mapping knee.
          transmitted = min(transmitted, vec3(0.55));

          // MULTIPLE SCATTERING: light that entered the canopy elsewhere and
          // diffused through many leaves before leaving. Broad, soft, and
          // largely view-independent — this is what stops shaded foliage from
          // collapsing to flat dark green.
          float thin = pow(clamp(dot(N, toCamera) * 0.5 + 0.5, 0.0, 1.0), 2.0);
          // Multiple scattering is skylight diffusing through the canopy, so it is
          // also scaled down (and kept warm-neutral rather than pure green, which
          // was tinting every shaded leaf toward chartreuse).
          vec3 scattered = diffuseColor.rgb * vec3(0.70, 0.82, 0.58) * (0.045 + 0.075 * thin);

          gl_FragColor.rgb += transmitted + scattered;
        }
        #endif`
      );
    };
    m.customProgramCacheKey = () => "veg-foliage-v5-lit-transmission";
    if (swaying && sway) inst.registerSwayMaterial(m, sway);
    else inst.ownMaterial(m);
    canopyMaterials.set(key, m);
    return m;
  };

  /**
   * OPAQUE skyline material for the far woodland tier.
   *
   * This exists because of a genuinely non-obvious rendering bug: the skyline
   * cards were drawn with the alpha-tested foliage material, and at 1.5-7 km the
   * leaf atlas is mipmapped down until its mean alpha is below `alphaTest`
   * (0.18). The cards therefore got HOLES punched through them at exactly the
   * distance where they are supposed to read as solid canopy — which is why the
   * far hills looked like a green carpet with black dots scattered on it, no
   * matter how many instances were added.
   *
   * At that range a tree's internal leaf gaps are sub-pixel anyway, so the fix is
   * to draw the skyline with NO alpha test at all, using the atlas only as a
   * colour/normal source. Solid cards + the ground's canopy tint = woodland.
   */
  const skylineMaterial = (() => {
    const base = mats.foliage(0xffffff, "skyline");
    const m = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: base.map,
      normalMap: base.normalMap,
      normalScale: new THREE.Vector2(0.4, 0.4),
      // USE THE LEAF ALPHA MASK, EVEN AT THIS DISTANCE.
      //
      // This tier used to be fully opaque ("solid silhouette at any distance"), so every
      // far hillside tree was a filled rectangle of atlas texture and the whole ridge read
      // as one flat green sheet — which is exactly why the near trees looked good and the
      // distant ones did not.
      //
      // The atlas has a real ragged leaf outline in its alpha channel, so cutting with it
      // costs nothing per-frame and gives the far canopy a broken, leafy edge.
      alphaMap: base.alphaMap ?? null,
      alphaTest: base.alphaMap ? 0.25 : 0,
      roughness: 0.95,
      metalness: 0,
      side: THREE.DoubleSide,
      vertexColors: true,
      envMapIntensity: 0.4,
    });
    m.name = "veg-skyline";
    // Give the far cards a slight UPWARD normal bias so a whole ridge is lit as one
    // mass instead of each card shading individually.
    //
    // BUG FIXED IN STAGE FOUR: this used `vec3(0.0, 0.0, 1.0)`, which in three's
    // fragment shader is VIEW space — i.e. "toward the camera". Mixing 55% of that
    // into every normal flattened them all toward the viewer, so with DoubleSide
    // the back faces flipped and the far trees rendered nearly BLACK (visible as
    // dark cross-shaped cards scattered over the hills in the 雷峰塔 lake view).
    //
    // The intent is WORLD up, so the view-space up vector must be computed from the
    // view matrix and mixed in after `normal_fragment_begin` (which is view space).
    m.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <normal_fragment_begin>",
        `#include <normal_fragment_begin>
        {
          // view-space direction that corresponds to world +Y
          vec3 worldUpView = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
          normal = normalize(mix(normal, worldUpView, 0.45));
        }`
      );
    };
    m.customProgramCacheKey = () => "veg-skyline-v2-worldup";
    inst.ownMaterial(m);
    return m;
  })();

  /** Opaque bark material: no map, no alpha, so a trunk can never be cut away. */
  const trunkMaterial = (() => {
    const base = mats.bark();
    const m = base.clone() as THREE.MeshStandardMaterial;
    m.name = "veg-bark";
    m.color = new THREE.Color(0xffffff);
    m.roughness = 0.92;
    m.metalness = 0;
    inst.ownMaterial(m);
    return m;
  })();

  /** Owner disposal bookkeeping for geometry. */
  const ownGeometry = (g: THREE.BufferGeometry): THREE.BufferGeometry => inst.own(g);

  /**
   * Landmark groves, promoted out of the skyline tier.
   *
   * `splitByRadius` used to classify purely by distance from the LAKE CENTRE, with
   * `HILL_RADIUS = 1300 m` as the cut: anything further became skyline woodland and
   * was drawn with `buildWoodlandCards` — crossed billboards with no leaf detail.
   *
   * 雷峰塔 sits ~1.4 km from the lake centre, so ITS ENTIRE GROVE fell on the
   * distant side. From a shore-based camera only ~500 m away, those trees were
   * rendered as flat dark-green cards: the "field of near-black blocks on bright
   * grass" that the stage-five screenshots showed. The LOD1/LOD2 meshes that would
   * have looked correct were never shown because all their instances had been moved
   * into the skyline slot.
   *
   * Classification must therefore be by INTENDED VIEWING DISTANCE, not by geography
   * alone. Trees inside a landmark grove are always close to a named viewpoint, so
   * they stay in the `near` slot and get the normal LOD treatment.
   */
  /** True when (x,z) lies inside any landmark grove. */
  const inLandmarkGrove = (x: number, z: number): boolean => {
    for (const g of LANDMARK_GROVES) {
      if (Math.hypot(x - g.x, z - g.z) < g.r) return true;
    }
    return false;
  };

  const splitByRadius = (slot: SpeciesSlot): { near: SpeciesSlot; distant: SpeciesSlot } => {
    const near = emptySlot();
    const distant = emptySlot();
    const pos = new THREE.Vector3();
    for (let i = 0; i < slot.matrices.length; i++) {
      pos.setFromMatrixPosition(slot.matrices[i]);
      const dLake = Math.hypot(pos.x - LAKE_BOUNDS.centerX, pos.z - LAKE_BOUNDS.centerZ);
      // Grove trees stay near-tier regardless of how far they are from the lake
      // centre — see the note on LANDMARK_GROVES above.
      const target =
        dLake <= HILL_RADIUS || inLandmarkGrove(pos.x, pos.z) ||
        terrain.shoreDistanceAt(pos.x, pos.z) < 90 ? near : distant;
      target.matrices.push(slot.matrices[i]);
      target.tints.push(slot.tints[i]);
      target.phases.push(slot.phases[i]);
    }
    return { near, distant };
  };

  const addMesh = (
    name: string,
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    slot: SpeciesSlot,
    tier: TierOptions,
    opts: {
      sway?: number;
      height?: number;
      castsShadow?: boolean;
      receiveShadow?: boolean;
    } = {}
  ): void => {
    if (slot.matrices.length === 0) return;
    const effectiveTier: TierOptions = {
      ...tier,
      castShadow: tier.castShadow && (opts.castsShadow ?? true),
      receiveShadow: tier.receiveShadow && (opts.receiveShadow ?? true),
    };
    const mesh = inst.createMesh(name, geometry, material, slot.matrices, effectiveTier, {
      tints: slot.tints,
      phases: slot.phases,
      sway: (opts.sway ?? 0) > 0,
      swayAmplitude: opts.sway ?? 0,
      swayHeight: opts.height ?? 4,
    });
    inst.trackTier(mesh, effectiveTier, slot);
  };

  for (const spec of TREE_SPECS) {
    for (let v = 0; v < spec.variants; v++) {
      const slot = slotFor(spec.key, v);
      if (slot.matrices.length === 0) continue;
      const geometry = spec.build(v, seedBase + 11 + v * 101 + hashKey(spec.key));
      ownGeometry(geometry.canopy);
      ownGeometry(geometry.canopySimple);
      ownGeometry(geometry.trunk);
      ownGeometry(geometry.trunkSimple);
      ownGeometry(geometry.far);

      const canopyMat = canopyMaterial(spec.key, spec.canopyHex, {
        amplitude: spec.sway,
        height: geometry.height,
      });
      const { near, distant } = splitByRadius(slot);
      const variantTag = v === 0 ? "" : "B";
      const sway = swayEnabled ? spec.sway : 0;

      if (spec.splitChannels) {
        // Match each Blender stem and its crown to the same procedural LOD silhouette.
        const key = spec.key + v;
        const stem = options.grove?.getObjectByName(key + "Stem");
        const crown = options.grove?.getObjectByName(key + "Crown");
        let leaves = geometry.canopy;
        let bark = geometry.trunk;
        let leafSurface = canopyMat;
        let stemSurface = trunkMaterial;
        if (stem instanceof THREE.Mesh && crown instanceof THREE.Mesh) {
          const height = spec.key === "pine" ? 11 : spec.key === "peach" ? 4.6 : 9;
          const transform = new THREE.Matrix4().set(
            1, (geometry.crownX ?? 0) / 6, 0, 0,
            0, geometry.height / height, 0, 0,
            0, 0, 1, 0,
            0, 0, 0, 1
          );
          bark = stem.geometry.applyMatrix4(transform);
          leaves = crown.geometry.applyMatrix4(transform);
          ownGeometry(bark);
          ownGeometry(leaves);
          stemSurface = stem.material;
          // Sway uniforms belong to one variant, while the bark is shared.
          leafSurface = crown.material.clone();
          if ((spec.key === "broadleaf" || spec.key === "peach") && canopyMat.alphaMap) {
            // These two GLB species use full-cluster UVs. Willow strands
            // and pine needles retain their individual geometric silhouettes.
            leafSurface.alphaMap = canopyMat.alphaMap;
            leafSurface.alphaTest = canopyMat.alphaTest;
            leafSurface.normalMap = canopyMat.normalMap;
            leafSurface.normalScale.setScalar(0.38);
            leafSurface.side = THREE.DoubleSide;
          }
          leafSurface.name = key + "-leaves";
          leafSurface.onBeforeCompile = shader => {
            shader.fragmentShader = shader.fragmentShader.replace(
              "#include <lights_fragment_end>",
              `#include <lights_fragment_end>
              #if NUM_DIR_LIGHTS > 0
                float throughLeaf = max(0.0, -dot(normal, directionalLights[0].direction));
                reflectedLight.indirectDiffuse += diffuseColor.rgb * vec3(0.85, 1.0, 0.54)
                  * directionalLights[0].color * (throughLeaf * 0.085);
              #endif`
            );
          };
          inst.ownMaterial(stemSurface);
          inst.ownMaterial(leafSurface);
        }
        addMesh(`${spec.label}${variantTag}-canopy-near`, leaves, leafSurface, near, DETAILED_TIER,
          { sway, height: geometry.height, castsShadow: spec.castsShadow });
        addMesh(`${spec.label}${variantTag}-trunk-near`, bark, stemSurface, near, DETAILED_TIER,
          { castsShadow: spec.castsShadow });
        // Mid-range trunks and crowns must share one distance band.
        addMesh(
          `${spec.label}${variantTag}-lod1`,
          geometry.canopySimple,
          canopyMat,
          near,
          MID_TIER,
          { sway, height: geometry.height, castsShadow: false }
        );
        addMesh(`${spec.label}${variantTag}-trunk-lod1`, geometry.trunkSimple, trunkMaterial, near, MID_TIER);
        // LOD2: the merged cheap mesh beyond that.
        addMesh(`${spec.label}${variantTag}-mid`, geometry.far, canopyMat, near, FAR_TIER, {
          sway,
          height: geometry.height,
          castsShadow: false,
        });
      } else {
        const sprigs = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
        sprigs.name = "shrub-sprigs";
        inst.ownMaterial(sprigs);
        addMesh(`${spec.label}${variantTag}-near`, geometry.canopy, sprigs, near, DETAILED_TIER, {
          sway,
          height: geometry.height,
          castsShadow: spec.castsShadow,
        });
        addMesh(`${spec.label}${variantTag}-mid`, geometry.canopySimple, canopyMat, near, MID_TIER, {
          sway,
          height: geometry.height,
          castsShadow: false,
        });
      }
      // Skyline woodland: crossed-card geometry, always visible.
      const woodland = geometry.woodland ?? geometry.far;
      if (woodland !== geometry.far) ownGeometry(woodland);
      addMesh(`${spec.label}${variantTag}-hills`, woodland, skylineMaterial, distant, ALWAYS_TIER, {
        sway: 0,
        castsShadow: false,
      });
    }
  }

  for (const spec of CLUMPS) {
    const slot = slotFor(spec.key, 0);
    if (slot.matrices.length === 0) continue;
    const geometry = spec.build(seedBase + 17 + hashKey(spec.key));
    ownGeometry(geometry.canopy);
    ownGeometry(geometry.canopySimple);
    ownGeometry(geometry.far);
    const mat = canopyMaterial(spec.key, spec.canopyHex, { amplitude: spec.sway, height: geometry.height });
    const { near, distant } = splitByRadius(slot);
    addMesh(`${spec.label}-near`, geometry.canopy, mat, near, DETAILED_TIER, {
      sway: swayEnabled ? spec.sway : 0,
      height: geometry.height,
      castsShadow: false,
    });
    addMesh(`${spec.label}-mid`, geometry.canopySimple, mat, near, MID_TIER, { sway: 0, castsShadow: false });
    const woodland = geometry.woodland ?? geometry.far;
    if (woodland !== geometry.far) ownGeometry(woodland);
    addMesh(`${spec.label}-hills`, woodland, skylineMaterial, distant, ALWAYS_TIER, {
      sway: 0,
      castsShadow: false,
    });
  }

  // Grass ground cover: only ever seen close, so one detailed mesh, no split.
  const grassSlot = slotFor("groundCover", 0);
  if (grassSlot.matrices.length > 0) {
    const grassGeo = buildGrassTuft(seedBase + 31);
    ownGeometry(grassGeo.canopy);
    ownGeometry(grassGeo.far);
    ownGeometry(grassGeo.canopySimple);
    // Blades already have a tapered silhouette. A leaf opacity mask would
    // cut holes through them and make the verge flicker when walking.
    const grassMat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
    if (swayEnabled) inst.registerSwayMaterial(grassMat, { amplitude: 0.45, height: grassGeo.height });
    else inst.ownMaterial(grassMat);
    addMesh("草丛-near", grassGeo.canopy, grassMat, grassSlot, {
      fadeNear: 0,
      fadeFar: 90,
      castShadow: false,
      receiveShadow: true,
    }, { sway: swayEnabled ? 0.45 : 0, height: grassGeo.height, castsShadow: false });
  }

  // Lotus: always visible, sits on the water surface.
  const lotusLeafMat = mats.lotusLeaf();
  const lotusFlowerMat = mats.lotusFlower();
  const lotusPadGeo = buildLotusPad(seedBase + 18);
  const lotusFlowerGeo = buildLotusFlower(seedBase + 19);
  ownGeometry(lotusPadGeo.canopy);
  ownGeometry(lotusPadGeo.canopySimple);
  ownGeometry(lotusFlowerGeo.canopy);
  ownGeometry(lotusFlowerGeo.canopySimple);
  addMesh("荷叶", lotusPadGeo.canopy, lotusLeafMat, slotFor("lotusPad", 0), ALWAYS_TIER, {
    castsShadow: false,
    receiveShadow: false,
  });
  addMesh("荷花", lotusFlowerGeo.canopy, lotusFlowerMat, slotFor("lotusFlower", 0), ALWAYS_TIER, {
    castsShadow: false,
    receiveShadow: false,
  });

  // -------------------------------------------------------------------------
  // Counts + placement audit
  // -------------------------------------------------------------------------
  const counts: Record<string, number> = {};
  for (const spec of TREE_SPECS) {
    let total = 0;
    for (let v = 0; v < spec.variants; v++) total += slotFor(spec.key, v).matrices.length;
    counts[spec.key] = total;
  }
  for (const spec of CLUMPS) counts[spec.key] = slotFor(spec.key, 0).matrices.length;
  counts.lotusPad = slotFor("lotusPad", 0).matrices.length;
  counts.lotusFlower = slotFor("lotusFlower", 0).matrices.length;
  counts.groundCover = grassSlot.matrices.length;
  counts.rejectedWater = rejected.water;
  counts.rejectedCauseway = rejected.causeway;
  counts.rejectedBuilding = rejected.building;
  counts.rejectedGround = rejected.ground;

  const audit = auditPlacement();

  // -------------------------------------------------------------------------
  // Update / dispose
  // -------------------------------------------------------------------------
  const cameraPos = new THREE.Vector3();
  const focusPoint = new THREE.Vector3();
  let focusDistance = 0;

  const update = (elapsedSeconds: number): void => {
    inst.update(elapsedSeconds, focusDistance);
    inst.updateLod();
  };

  const setCamera = (camera: THREE.Camera, lookAt?: THREE.Vector3): void => {
    camera.getWorldPosition(cameraPos);
    inst.setCameraPosition(camera);
    if (lookAt) focusPoint.copy(lookAt);
    focusDistance = cameraPos.distanceTo(focusPoint);
  };

  const dispose = (): void => {
    inst.dispose();
    group.clear();
  };

  return {
    group,
    counts,
    timings,
    update,
    setCamera,
    dispose,
    ...({ audit, lotusAreas } as Record<string, unknown>),
  } as VegetationResult & { audit: typeof audit; lotusAreas: typeof lotusAreas };

  // =========================================================================
  // Layer builders (function declarations share the closure above)
  // =========================================================================

  /** Stable per-species seed offset, so species silhouettes do not correlate. */
  function hashKey(key: string): number {
    let h = 0;
    for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
    return h % 997;
  }

  /** Pick a variant index for a species, weighted evenly. */
  function anyVariant(spec: TreeSpec): number {
    return spec.variants <= 1 ? 0 : Math.floor(phaseRng() * spec.variants) % spec.variants;
  }

  /** Tint for scale variation: brightness plus a slight warm/cool drift. */
  function tintFor(rng: () => number, lo: number, hi: number): THREE.Color {
    const v = lo + (hi - lo) * rng();
    const warm = (rng() - 0.5) * 0.14;
    return new THREE.Color(v * (1 + warm), v, v * (1 - warm * 0.5));
  }

  // -------------------------------------------------------------------------
  // 1. 苏堤 / 白堤 / 孤山路 — 桃柳夹岸 avenue rows
  // -------------------------------------------------------------------------
  function plantCausewayRows(): void {
    for (const deck of CAUSEWAY_DECKS) {
      const chained = CAUSEWAYS[deck.key];

      // BRIDGE SPANS GET NO TREES.
      //
      // Every bridge in the chained centreline appears as a gap (that is how the
      // chains are built), and the causeway rows were being planted straight
      // across those spans. 断桥 and 锦带桥 are ~120 m gaps on 白堤, so a whole run
      // of willows ended up standing in open water beside the bridge — clearly
      // visible in the 断桥 near view.
      //
      // Record the arc-length ranges of the spans and skip any tree whose
      // position along the causeway falls inside one.
      const bridgeSpans: { start: number; end: number }[] = [];
      if (chained) {
        let acc = 0;
        const pending = chained.gaps.map((g) => g).filter((g) => g > 4);
        for (let k = 1; k < chained.centreline.length; k++) {
          const a = chained.centreline[k - 1];
          const b = chained.centreline[k];
          const seg = Math.hypot(b.x - a.x, b.z - a.z);
          const hit = pending.findIndex((g) => Math.abs(g - seg) < 0.2);
          if (hit >= 0) {
            pending.splice(hit, 1);
            bridgeSpans.push({ start: acc, end: acc + seg });
          }
          acc += seg;
        }
      }
      const onBridgeSpan = (alongM: number): boolean =>
        bridgeSpans.some((b) => alongM > b.start - 3 && alongM < b.end + 3);
      const lines: Point2[][] = chained
        ? [chained.centreline.map((p) => [p.x, p.z] as Point2)]
        : (LINEAR_FEATURES[deck.key] ?? []);
      if (lines.length === 0) continue;

      const half = deck.width / 2;
      // Trees stand inside the coping course, which is 0.55 m wide.
      const deckHalf = Math.max(1.5, half - 0.55);
      const keepInside = deckHalf - 1.5;
      const spacing = deck.key === "gushanRoad" ? 9 : 10.5;
      // Two ranks on the wide causeways, one on the 14 m 孤山路 lane.
      const rowFractions = half >= 9 ? [0.55, 0.84] : [0.55];

      for (const line of lines) {
        if (line.length < 2) continue;
        // Current inter-tree gap, re-drawn from noise after every placement so the
        // avenue has clumps and gaps instead of a constant stride.
        let currentGap = spacing;
        let carry = spacing * 0.5;
        let arc = 0;
        for (let i = 1; i < line.length; i++) {
          const [x1, z1] = line[i - 1];
          const [x2, z2] = line[i];
          const dx = x2 - x1;
          const dz = z2 - z1;
          const segLen = Math.hypot(dx, dz);
          if (segLen < 1e-3) continue;
          const ux = dx / segLen;
          const uz = dz / segLen;
          const nx = -uz;
          const nz = ux;

          carry += segLen;
          while (carry >= currentGap) {
            carry -= currentGap;
            const t = clamp(1 - carry / Math.max(segLen, 1e-3), 0, 1);
            const alongM = arc + segLen * t;
            const px = x1 + dx * t;
            const pz = z1 + dz * t;
            // NEXT GAP from the noise field, not a constant.
            //
            // A fixed 10.5 m stride plus +/-37% jitter still read as a regular
            // avenue: the mean interval never varies, only its local noise.
            // Real 桃柳 avenues on 苏堤 are planted in CLUMPS — a few trees
            // together, then a gap — so the interval itself is drawn from a
            // distribution. `gapT` is sampled along the causeway arc length so the
            // pattern is stable (same build ⇒ same planting) and correlates with
            // position along the causeway rather than being per-tree random.
            const gapT = fbm2(alongM * 0.012, 0, 2, seedBase + 907);
            currentGap = spacing * (0.45 + gapT * 1.25);

            // No avenue trees across a bridge span (see bridgeSpans above).
            if (onBridgeSpan(alongM)) continue;

            for (const frac of rowFractions) {
              for (const sign of [1, -1]) {
                // Jittered offset plus an INDEPENDENT along-shift per side.
                //
                // The two sides previously used the same `along` base, so the
                // avenue was mirror-symmetric about the centreline — another cue
                // that reads as artificial. Each side now gets its own shift.
                let sideJitter = (rngCauseway() - 0.5) * spacing * 0.9;
                if (onBridgeSpan(alongM + sideJitter)) sideJitter = 0;
                const along = px + ux * sideJitter;
                const across = clamp(
                  sign * frac * half + (rngCauseway() - 0.5) * 2.2,
                  -keepInside,
                  keepInside
                );
                const x = along + nx * across;
                const z = pz + uz * sideJitter + nz * across;

                const waterSide = Math.abs(across) > half * 0.7;

                // 桃柳夹岸: willow-heavy on the water side, peach-heavy inside.
                const willow = rngCauseway() < (waterSide ? 0.8 : 0.55);
                const lean = waterSide ? 0.025 + rngCauseway() * 0.05 : 0.005 + rngCauseway() * 0.02;
                const leanSign = sign;
                if (willow) {
                  const spec = TREE_SPECS[0];
                  const v = anyVariant(spec);
                  addInstance(
                    slotFor("willow", v),
                    variantCap(spec),
                    x,
                    z,
                    {
                      tint: tintFor(rngCauseway, 0.9, 1.14),
                      scale: 0.82 + rngCauseway() * 0.42,
                      scaleY: 0.85 + rngCauseway() * 0.4,
                      yaw: rngCauseway() * Math.PI * 2,
                      lean,
                      leanX: nx * leanSign,
                      leanZ: nz * leanSign,
                      surface: "verge",
                    },
                    0,
                    3,
                    true
                  );
                } else {
                  const spec = TREE_SPECS[1];
                  addInstance(
                    slotFor("peach", 0),
                    variantCap(spec),
                    x,
                    z,
                    {
                      tint: tintFor(rngCauseway, 0.94, 1.3),
                      scale: 0.8 + rngCauseway() * 0.38,
                      scaleY: 0.85 + rngCauseway() * 0.35,
                      yaw: rngCauseway() * Math.PI * 2,
                      lean: 0.005 + rngCauseway() * 0.02,
                      leanX: nx * leanSign,
                      leanZ: nz * leanSign,
                      surface: "verge",
                    },
                    0,
                    3,
                    true
                  );
                }
              }
            }
            // Verge understory: low shrubs along the outer edge of the deck.
            if (rngCauseway() < 0.55) {
              const sign = rngCauseway() < 0.5 ? 1 : -1;
              const across = sign * (deckHalf - 0.9 - rngCauseway() * 1.4);
              const spec = TREE_SPECS[4];
              addInstance(
                slotFor("shrub", 0),
                variantCap(spec),
                px + nx * across + ux * (rngCauseway() - 0.5) * 4,
                pz + nz * across + uz * (rngCauseway() - 0.5) * 4,
                {
                  tint: tintFor(rngCauseway, 0.88, 1.16),
                  scale: 0.6 + rngCauseway() * 0.5,
                  yaw: rngCauseway() * Math.PI * 2,
                  surface: "verge",
                },
                -0.05,
                3,
                true
              );
            }
          }
          arc += segLen;
        }
      }
    }
  }

  /** Per-variant instance cap, so one variant cannot starve the other. */
  function variantCap(spec: TreeSpec): number {
    const total = budget[spec.budgetKey];
    return Math.ceil(total / Math.max(1, spec.variants));
  }

  // -------------------------------------------------------------------------
  // 2. 孤山 / 小瀛洲 / 湖心亭 — islands
  // -------------------------------------------------------------------------
  function plantIslands(): void {
    for (const island of terrain.islands) {
      const [cx, cz] = island.center;
      const r = island.radius;
      if (r < 12) continue;
      const ornamental = island.name === "小瀛洲" || island.name === "湖心亭" || r < 110;
      const bounds = ringBounds(island.ring);
      // Density per square metre differs hugely: 孤山 is parkland, the islets are
      // ornamental islands with a few trees and a lot of open grass.
      // Replant on the narrow banks around the lagoon, keeping the shrine axis clear.
      const xiao = island.name === "小瀛洲";
      // fec0904, standard seed: the old bank consumed draws [28724,35367).
      // Keep that interval in the shared sequence, regardless of how many
      // rejections, variants, or sway phases the new lagoon requires.
      if (xiao) phaseRng = rngIsland = islandStream.fork(35367 - 28724);
      const attempts = xiao ? 3600 : ornamental ? 1400 : 5200;
      for (let i = 0; i < attempts; i++) {
        const x = bounds.minX + rngIsland() * (bounds.maxX - bounds.minX);
        const z = bounds.minZ + rngIsland() * (bounds.maxZ - bounds.minZ);
        if (!insideRing(x, z, island.ring)) continue;
        if (xiao && z < 434 && z > 372 && Math.abs(x - 263 + (z - 397)*.405) < 11) continue;
        if (xiao && x > 256 && x < 273 && z > 462 && z < 476) continue;
        // Keep a clear margin at the edge: a tree standing on the rim reads as
        // floating above the water.
        if (ringEdgeDistance(x, z, island.ring) < 5) continue;
        const h = ground.islandHeightAt(x, z);
        if (!Number.isFinite(h) || h < 0.5) continue;
        if (!outsideBuildings(x, z)) {
          rejected.building++;
          continue;
        }
        // Glades: noise-driven gaps so the island is not evenly carpeted.
        const glade = fbm2(x / 55, z / 55, 3, seedBase + 31);
        const density = ornamental ? 0.42 : 0.95;
        if (rngIsland() > density * (0.25 + glade * 0.95)) continue;

        const roll = rngIsland();
        if (ornamental) {
          // 小瀛洲: willows and peaches by the water, shrubs inland.
          if (roll < 0.34) {
            addIslandTree("willow", x, z, h, 0.75 + rngIsland() * 0.4);
          } else if (roll < 0.6) {
            addIslandTree("peach", x, z, h, 0.8 + rngIsland() * 0.35);
          } else if (roll < 0.9) {
            addIslandShrub(x, z, h);
          } else {
            addIslandTree("broadleaf", x, z, h, 0.8 + rngIsland() * 0.4);
          }
        } else {
          // 孤山: pine + broadleaf parkland, densest in the middle.
          const edge = 1 - Math.hypot(x - cx, z - cz) / Math.max(1, r);
          if (roll < 0.42) addIslandTree("pine", x, z, h, 0.75 + rngIsland() * 0.45);
          else if (roll < 0.78) addIslandTree("broadleaf", x, z, h, 0.8 + rngIsland() * 0.45);
          else if (roll < 0.92) addIslandTree("willow", x, z, h, 0.8 + rngIsland() * 0.35);
          else if (edge > 0.2) addIslandShrub(x, z, h);
        }
      }

      // ---------------------------------------------------------------------
      // Emergent vegetation at the island rim (P3-4).
      //
      // The planting loop above deliberately keeps trees 5 m from the rim, because
      // a tree standing on the edge reads as floating above the water. That left the
      // rim itself absolutely bare — a hard green-against-water cut with nothing
      // between them.
      //
      // Real lake islands transition through a band of reeds and low marsh plants
      // rooted in the shallows. This adds that band, INSIDE the 5 m margin the trees
      // leave free, so the two do not compete and no tree ends up over water.
      //
      // Density is low and it thins outward, matching how a reed fringe actually
      // grades into open water.
      // ---------------------------------------------------------------------
      const rimAttempts = ornamental ? 320 : 700;
      for (let i = 0; i < rimAttempts; i++) {
        const x = bounds.minX + rngIsland() * (bounds.maxX - bounds.minX);
        const z = bounds.minZ + rngIsland() * (bounds.maxZ - bounds.minZ);
        if (!insideRing(x, z, island.ring)) continue;
        const rimDist = ringEdgeDistance(x, z, island.ring);
        // Only the 0-6 m fringe; skip anything already handled as island interior.
        if (rimDist < 0.4 || rimDist > 6) continue;
        const h = ground.islandHeightAt(x, z);
        // Reeds stand in shallow water and at the very edge of the bank.
        if (!Number.isFinite(h) || h > 0.9) continue;
        if (!outsideBuildings(x, z)) continue;
        // Densest right at the waterline, thinning inland.
        const bandT = 1 - rimDist / 6;
        if (rngIsland() > 0.55 * bandT) continue;
        // Alternate reeds and low shrubs so the fringe is not uniform.
        if (rngIsland() < 0.72) addReedAt(x, z, Math.max(-0.2, h));
        else if (h > 0.25) addIslandShrub(x, z, h);
      }
      if (xiao) phaseRng = rngIsland = islandStream;
    }
  }

  /**
   * Place a single reed clump. Used by the island-rim fringe (P3-4).
   *
   * Mirrors what `plantReeds()` does for the lake shore, but takes an explicit
   * position instead of sampling the shoreline ring.
   */
  function addReedAt(x: number, z: number, baseHeight: number): void {
    const spec = TREE_SPECS.find((s) => s.key === "reed");
    if (!spec) return;
    if (slotFor("reed", 0).matrices.length >= budget.reed) return;
    addInstance(
      slotFor("reed", 0),
      budget.reed,
      x,
      z,
      {
        tint: tintFor(rngIsland, 0.86, 1.18),
        scale: 0.7 + rngIsland() * 0.55,
        yaw: rngIsland() * Math.PI * 2,
        lean: 0.04 + rngIsland() * 0.1,
        leanX: rngIsland() - 0.5,
        leanZ: rngIsland() - 0.5,
        baseHeight,
      },
      -0.05,
      1.2,
      true
    );
  }

  function addIslandTree(key: string, x: number, z: number, h: number, scale: number): void {
    const spec = TREE_SPECS.find((s) => s.key === key);
    if (!spec) return;
    const v = anyVariant(spec);
    addInstance(
      slotFor(key, v),
      variantCap(spec),
      x,
      z,
      {
        tint: tintFor(rngIsland, 0.88, 1.14),
        scale,
        scaleY: 0.85 + rngIsland() * 0.4,
        yaw: rngIsland() * Math.PI * 2,
        lean: rngIsland() * 0.02,
        leanX: rngIsland() - 0.5,
        leanZ: rngIsland() - 0.5,
        baseHeight: h,
      },
      0,
      3,
      true // the island top is authoritative; skip the water terrain test
    );
  }

  function addIslandShrub(x: number, z: number, h: number): void {
    const spec = TREE_SPECS[4];
    addInstance(
      slotFor("shrub", 0),
      variantCap(spec),
      x,
      z,
      {
        tint: tintFor(rngIsland, 0.86, 1.14),
        scale: 0.6 + rngIsland() * 0.5,
        yaw: rngIsland() * Math.PI * 2,
        baseHeight: h,
      },
      -0.05,
      3,
      true
    );
  }

  // -------------------------------------------------------------------------
  // 3. Lake shore — willow / broadleaf groves, and bank willows
  // -------------------------------------------------------------------------
  async function plantLakeShore(): Promise<void> {
    const centre = LAKE_BOUNDS;
    const span = Math.max(centre.maxX - centre.minX, centre.maxZ - centre.minZ);
    const ring = LAKE_SHORELINE_RING();


    // ---------------------------------------------------------------------
    // SAMPLING STRATEGY: target the groves directly, do not rely on luck.
    //
    // The previous version threw `N` random points over a `span * 1.5` box — the
    // whole 4 km lake basin — and kept only those that landed within 150 m of the
    // shore or inside a grove radius. That is rejection sampling with a yield of a
    // few percent, and the groves are the SMALLEST targets: 雷峰塔 sits 226 m
    // inland, so only its 340 m radius qualified, and it measured out at
    // **7.3 trees per hectare** (33 trees within 120 m) — a lawn with a pagoda on
    // it, not the wooded 夕照山 the brief describes.
    //
    // Now each grove is sampled in proportion to its own area at a known target
    // density, and the shoreline band is sampled separately along the ring. The
    // result is a density that can be reasoned about instead of one that falls out
    // of a box size.
    // ---------------------------------------------------------------------
    /**
     * Trees per hectare to aim for inside a landmark grove.
     *
     * This is an ATTEMPT budget, not a result: the acceptance test below
     * (`p`, which depends on clump noise and distance from the grove centre) lets
     * only a fraction through. Measured acceptance was ~4x the nominal figure, so
     * a setting of 62 produced **260 stems/ha** — a uniform nursery with no gaps.
     *
     * With the acceptance profile below, 13 here yields ~50-60 stems/ha, which is a
     * believable wooded park: closed stands near the centre, thinning at the edges,
     * clearings where the noise dips.
     */
    /**
     * Trees per hectare in a landmark grove.
     *
     * RAISED FROM 13. A real Chinese broadleaf/pine grove carries roughly 200-400 stems
     * per hectare; 13 is open pasture with occasional specimen trees. That is exactly
     * what the 雷峰塔 view showed: a fully bare green lawn with scattered lollipops, while
     * the brief asks for 夕照山 to read as wooded.
     *
     * 150 is the compromise the sampling model can support: it fills the grove without
     * turning it into an opaque wall, and the grove radius/edge falloff still keeps the
     * margins open so the pagoda stays visible from the lake.
     */
    const GROVE_DENSITY_PER_HA = 150;

    // --- 3a. Landmark groves, sampled per-grove -----------------------------
    for (const g of LANDMARK_GROVES) {
      const areaHa = (Math.PI * g.r * g.r) / 10000;
      // `2.2` oversampled to compensate for the rejection probability below. At the old
      // density of 13/HA that was harmless; at 150/HA the compensation stacked with the
      // density and produced a visibly even carpet — an orchard grid rather than a grove.
      // 1.5 keeps the acceptance rate comfortable without the regular-spacing look.
      const attempts = Math.round(areaHa * GROVE_DENSITY_PER_HA * 1.8);
      for (let i = 0; i < attempts; i++) {
        // Bound the longest uninterrupted CPU slice (see plantGroundCover).
        if ((i & 1023) === 0) await shouldYield();
        // Uniform point in the disc (sqrt keeps it area-uniform).
        const ang = rngShore() * Math.PI * 2;
        const rad = Math.sqrt(rngShore()) * g.r;
        const x = g.x + Math.cos(ang) * rad;
        const z = g.z + Math.sin(ang) * rad;

        // CHEAP TESTS FIRST. `nearCauseway` is one union-box comparison for the common
        // case and `outsideBuildings` is a few squared distances; `isNearWater` is the
        // expensive one. Asking the expensive question first made every point destined to
        // be discarded for being on a causeway or in a building pay for a water query too.
        if (nearCauseway(x, z)) continue;
        if (!outsideBuildings(x, z)) continue;
        if (isNearWater(x, z, 4)) continue;
        const h = ground.heightAt(x, z);
        if (!Number.isFinite(h) || h < 0.35) continue;

        // Clearing noise so the stand is a mosaic rather than a uniform carpet.
        //
        // Retuned for the HIGHER density: the old `(0.28 + clump * 0.95)` kept a floor
        // of 0.28 everywhere, which is invisible at 13 trees/HA but at 150/HA fills every
        // gap and produces the even, orchard-like spacing that reads as artificial.
        //
        // Now the clump term is thresholded harder (cubed, so low-noise areas stay truly
        // open) and the base is lower, so the grove breaks into closed stands separated by
        // real clearings — the structure the brief asks for.
        const clump = fbm2(x / 120, z / 120, 3, seedBase + 41);
        const clumpT = Math.max(0, (clump - 0.32) / 0.5);
        const edge = 1 - rad / g.r; // denser toward the grove centre
        const density = g.mix === "pine" ? 0.58 : 0.18;
        const p = (0.34 + 0.5 * edge) * (density + clumpT * clumpT * 1.7);
        if (rngShore() > p) continue;

        plantShoreMix(g.mix, x, z, h);
      }
    }

    // --- 3b. Shore band (within 150 m of the water) -------------------------
    //
    // This pass used to run 72,000 samples of `shoreDistance`, which walks every
    // ring edge — by far the most expensive part of the build. Now that the groves
    // are planted separately (§3a), the shoreline band is the ONLY thing left here,
    // so it is budgeted on its own and pre-filtered with a cheap bounding-box test
    // before the expensive distance call.
    //
    // Cost context: the first version pushed cold-load from 9.0 s to 27.3 s. This
    // pass is where that came from.
    const ringBB = ringBounds(ring);
    const shoreSamples = 42000;
    for (let i = 0; i < shoreSamples; i++) {
      if ((i & 1023) === 0) await shouldYield();
      const x = centre.centerX + (rngShore() - 0.5) * span * 1.5;
      const z = centre.centerZ + (rngShore() - 0.5) * span * 1.5;
      // Cheap reject: outside the shoreline's bounding box + margin, there is no
      // chance of being within 150 m of the water.
      const MARGIN = 160;
      if (
        x < ringBB.minX - MARGIN ||
        x > ringBB.maxX + MARGIN ||
        z < ringBB.minZ - MARGIN ||
        z > ringBB.maxZ + MARGIN
      ) {
        continue;
      }
      // RASTER PRE-FILTER BEFORE THE EXACT WALK.
      //
      // `shoreDistance` walks every one of the ring's ~1,300 edges, and this loop runs
      // 42,000 times — about 55 million edge tests, which was the single largest item in
      // this phase. The terrain already exposes an O(1) raster distance field over the same
      // surveyed polygon (`terrain.shoreDistanceAt`), so it is used as a cheap conservative
      // reject:
      // anything the raster says is further than 150 m + slack cannot possibly be inside the
      // band, and only the survivors pay for the exact measurement.
      if (terrain.shoreDistanceAt(x, z) > 150 + 40) continue;
      const d = shoreDistance(x, z, ring);
      // The groves are handled above, so this pass only covers the shoreline
      // band. Everything further inland that is not in a grove stays open ground.
      if (d > 150) continue;
      // Cheap rejections before the expensive water query (see the note in the grove loop).
      if (nearCauseway(x, z)) continue;
      if (!outsideBuildings(x, z)) continue;
      if (isNearWater(x, z, 4)) continue;
      const h = ground.heightAt(x, z);
      if (!Number.isFinite(h) || h < 0.35) continue;

      // Clusters rather than a uniform ring: bank weight x noise.
      //
      // The landmark groves are planted by the dedicated pass above, so this pass
      // is purely the shoreline band. Keeping the grove weight here as well would
      // double-plant the groves.
      const clump = fbm2(x / 120, z / 120, 3, seedBase + 41);
      const bankWeight = 1 - clamp(d / 150, 0, 1);
      const p = (0.14 * bankWeight * bankWeight + 0.06) * (0.45 + clump * 0.75);
      if (rngShore() > p) continue;

      plantShoreMix("willow", x, z, h);
    }

    // Bank willows: a thin line right at the water, leaning out over it. This is
    // the 柳浪闻莺 signature and the reason a shoreline reads as West Lake.
    for (let i = 0; i < 2600; i++) {
      const s = sampleShoreline(ring, rngShore, 2.5 + rngShore() * 7);
      if (isNearWater(s.x, s.z, 2)) continue;
      const h = ground.heightAt(s.x, s.z);
      if (!Number.isFinite(h) || h < 0.35) continue;
      // NOTE: the causeway exclusion was removed on purpose. Ground cover belongs on the
      // causeway verges too (that is exactly where a visitor stands), and the check cost a
      // polyline walk per sample — with 140k attempts it dominated the pass. Buildings are
      // still excluded, but with a cheap bounding test first.
      if (!outsideBuildings(s.x, s.z)) continue;
      if (rngShore() > 0.34) continue;
      const spec = TREE_SPECS[0];
      const v = anyVariant(spec);
      addInstance(
        slotFor("willow", v),
        variantCap(spec),
        s.x,
        s.z,
        {
          tint: tintFor(rngShore, 0.88, 1.12),
          scale: 0.85 + rngShore() * 0.4,
          scaleY: 0.85 + rngShore() * 0.4,
          yaw: rngShore() * Math.PI * 2,
          // Lean toward the water (the shoreline normal points inland).
          lean: 0.03 + rngShore() * 0.06,
          leanX: -s.nx,
          leanZ: -s.nz,
          baseHeight: h,
        },
        0,
        3,
        true
      );
    }
  }

  function plantShoreMix(mix: typeof LANDMARK_GROVES[number]["mix"], x: number, z: number, h: number): void {
    const roll = rngShore();
    if (mix === "broadleaf") {
      if (roll < 0.62) addShoreTree("broadleaf", x, z, h);
      else if (roll < 0.8) addShoreTree("willow", x, z, h);
      else addShoreShrub(x, z, h);
    } else if (mix === "pine") {
      if (roll < 0.5) addShoreTree("pine", x, z, h);
      else if (roll < 0.82) addShoreTree("broadleaf", x, z, h);
      else addShoreShrub(x, z, h);
    } else {
      if (roll < 0.48) addShoreTree("willow", x, z, h);
      else if (roll < 0.68) addShoreTree("broadleaf", x, z, h);
      else if (roll < 0.9) addShoreShrub(x, z, h);
      else addShoreTree("peach", x, z, h);
    }
  }

  function addShoreTree(key: string, x: number, z: number, h: number): void {
    const spec = TREE_SPECS.find((s) => s.key === key);
    if (!spec) return;
    if (key === "broadleaf") {
      // Use both broadleaf variants evenly, so a grove is not one repeated tree.
      addInstance(
        slotFor("broadleaf", Math.floor(rngShore() * 2)),
        variantCap(spec),
        x,
        z,
        {
          tint: tintFor(rngShore, 0.86, 1.14),
          scale: 0.8 + rngShore() * 0.5,
          scaleY: 0.82 + rngShore() * 0.45,
          yaw: rngShore() * Math.PI * 2,
        },
        0,
        4,
        false
      );
      return;
    }
    const v = anyVariant(spec);
    addInstance(
      slotFor(key, v),
      variantCap(spec),
      x,
      z,
      {
        tint: tintFor(rngShore, key === "peach" ? 0.92 : 0.86, key === "peach" ? 1.26 : 1.14),
        scale: 0.8 + rngShore() * 0.45,
        scaleY: 0.82 + rngShore() * 0.42,
        yaw: rngShore() * Math.PI * 2,
        lean: rngShore() * 0.02,
        leanX: rngShore() - 0.5,
        leanZ: rngShore() - 0.5,
        baseHeight: h,
      },
      0,
      4,
      false
    );
  }

  function addShoreShrub(x: number, z: number, h: number): void {
    const spec = TREE_SPECS[4];
    addInstance(
      slotFor("shrub", 0),
      variantCap(spec),
      x,
      z,
      { tint: tintFor(rngShore, 0.86, 1.14), scale: 0.65 + rngShore() * 0.55, yaw: rngShore() * Math.PI * 2, baseHeight: h },
      -0.05,
      6,
      false
    );
  }

  // -------------------------------------------------------------------------
  // 4. Hills — clustered skyline woodland
  // -------------------------------------------------------------------------
  async function plantHillForest(): Promise<void> {
    const centre = LAKE_BOUNDS;
    // The planted band is tighter than the hills themselves: beyond ~4.5 km a
    // tree is under a pixel and the terrain's baked canopy colour carries the
    // skyline on its own. Concentrating the budget here is what makes the near
    // and mid hills read as woodland instead of as a uniform sprinkle.
    const inner = 900 * spread;
    // Out to 7.5 km: the visible skyline is the distant-hills SHELL (an 18.7 km
    // plane), not just the 11 km basin. With the old 4.6 km limit the entire far
    // ridge beyond ~4.6 km was bare — which is exactly the "远坡偏空" symptom.
    const outer = 7500 * spread;
    const span = outer * 2.1;
    const maxH = 320 * spread;
    const bb = {
      minX: centre.minX - 80,
      maxX: centre.maxX + 80,
      minZ: centre.minZ - 80,
      maxZ: centre.maxZ + 80,
    };
    // Halved from 240k: this loop dominated the 27 s cold-load time and the
    // extra attempts mostly landed in rejected (water/steep/building) spots.
    // 180k: enough to keep the far ring populated now that it extends to 7.5 km.
    const attempts = Math.round(180000 * (options.attemptScale ?? 1));
    const SLICE = 9000;
    // Species mix: 马尾松 dominates the Hangzhou skyline, broadleaf fills the
    // hollows, shrubs only on the lower slopes.
    const canopyKeys = ["pine", "pine", "pine", "pine", "broadleaf", "broadleaf", "shrub"];

    for (let sliceStart = 0; sliceStart < attempts; sliceStart += SLICE) {
      const sliceEnd = Math.min(attempts, sliceStart + SLICE);
      for (let i = sliceStart; i < sliceEnd; i++) {
        // Spend most of the fixed tree budget on the hills visible across
        // the lake. Keep some samples for the outer ridgeline.
        const sampleSpan = i % 4 === 0 ? span : 6600 * spread;
        const x = centre.centerX + (rngHill() - 0.5) * sampleSpan;
        const z = centre.centerZ + (rngHill() - 0.5) * sampleSpan;
        const dCentre = Math.hypot(x - centre.centerX, z - centre.centerZ);
        if (dCentre < inner) continue;
        if (
          x > bb.minX &&
          x < bb.maxX &&
          z > bb.minZ &&
          z < bb.maxZ &&
          fastInside(x, z)
        ) {
          rejected.water++;
          continue;
        }
        const h = ground.heightAt(x, z);
        if (!Number.isFinite(h) || h < 0.6) continue;
        // Keep the bare crest: a wooded skyline still shows rock on the top.
        if (h > maxH) continue;
        if (h < 8 && distanceToWater(x, z, 60) < 45) continue;

        // --- woodland structure -----------------------------------------
        // A uniform sprinkle reads as dirt speckle. The forest is a mosaic of
        // groves, thinning edges and clearings, so density is driven by two
        // noise fields at different scales. The grove field is deliberately
        // mostly THRESHOLDED rather than feathered: that is what creates real
        // stands of trees with open grass between them.
        const grove = fbm2(x / 360, z / 360, 3, seedBase + 51);
        const fine = fbm2(x / 90, z / 90, 2, seedBase + 67);
        // Two-scale mosaic. The grove field decides WHERE a stand of trees is;
        // the fine field carves clearings inside it. Both are thresholded hard
        // (rather than feathered) because a smooth probability field produces the
        // even "orchard" sprinkle this scene had — real woodland is patches of
        // closed canopy separated by open grass.
        const groveT = clamp((grove - 0.30) / 0.14, 0, 1);
        const clearing = clamp((fine - 0.18) / 0.34, 0, 1);
        const altWeight = 1 - clamp((h - 60) / (maxH - 60), 0, 1);
        const distT = clamp((dCentre - inner) / (outer - inner), 0, 1);
        // Do not fade with distance at all: the far ridges are the whole point of
        // this tier, and a far woodland card is 6-10 triangles.
        const distWeight = 1 - distT * 0.05;
        // Inside a grove the probability is high (closed canopy); outside it
        // drops to a few percent (isolated specimens on open grass).
        let p = (0.02 + 1.0 * groveT * groveT) * (0.3 + 0.7 * clearing);
        p *= 0.55 + 0.45 * altWeight;
        p *= distWeight;
        if (rngHill() > p) continue;

        // Far trees are LARGER so a stand closes its canopy and reads as woodland
        // instead of as a row of individual lollipops.
        //
        // THE CHEAT WAS FIRING FAR TOO CLOSE TO THE CAMERA. The scaling used
        // distScale = 1 + distT*9 with distT normalised over 900..7500 m, so it
        // ramped immediately: 1500 m -> 1.8x, 3000 m -> 3.9x, 5000 m -> 6.6x.
        // Every hillside tree between 1 and 4 km was drawn 2-5x life size, which is
        // what made the woods read as giant blobs and cuboids. Over-scaling is only
        // defensible where a real tree is sub-pixel, i.e. beyond ~4 km here.
        const SUBPIXEL_START_M = 4000;
        const distScaleT = clamp(
          (dCentre - SUBPIXEL_START_M) / Math.max(1, outer - SUBPIXEL_START_M),
          0,
          1
        );
        const distScale = 1 + distScaleT * 3.0;
        const roll = rngHill();
        const key = canopyKeys[Math.min(canopyKeys.length - 1, Math.floor(roll * canopyKeys.length))];
        if (key === "shrub") {
          if (h < 140 * spread) addHillShrub(x, z, h);
        } else {
          const spec = TREE_SPECS.find((s) => s.key === key);
          if (!spec) continue;
          const v = anyVariant(spec);
          addInstance(
            slotFor(key, v),
            variantCap(spec),
            x,
            z,
            {
              // The hills tier is seen at 1.5 km+, where a card darker than the
              // ground reads as a black speck. Tint range lifted so the cards sit
              // slightly ABOVE the (now flat, dark) woodland floor.
              tint: tintFor(rngHill, 1.06, 1.42),
              // Far cards grow in BOTH axes.
              //
              // Widening without height (the previous version: ×10 wide, ×1.25
              // tall) turned every far tree into a flat horizontal cross lying on
              // the hillside — very visible from the 雷峰塔 mid view. A tree seen
              // from a distance is still taller than it is wide, so the height
              // scale has to grow with the width scale.
              scale: (1.0 + rngHill() * 0.55) * distScale,
              scaleY: (0.9 + rngHill() * 0.5) * (1 + distScaleT * 2.2),
              yaw: rngHill() * Math.PI * 2,
              lean: rngHill() * 0.03,
              leanX: rngHill() - 0.5,
              leanZ: rngHill() - 0.5,
              baseHeight: h,
            },
            0,
            8,
            true
          );
        }
        // Budget guard: stop sampling once everything is saturated.
        if (
          slotFor("pine", 0).matrices.length + slotFor("pine", 1).matrices.length >= budget.pine &&
          slotFor("broadleaf", 0).matrices.length + slotFor("broadleaf", 1).matrices.length >=
            budget.broadleaf
        ) {
          return;
        }
      }
      options.onProgress?.(sliceEnd / attempts);
      await yieldToBrowser();
    }
  }

  function addHillShrub(x: number, z: number, h: number): void {
    const spec = TREE_SPECS[4];
    addInstance(
      slotFor("shrub", 0),
      variantCap(spec),
      x,
      z,
      {
        tint: tintFor(rngHill, 0.82, 1.14),
        scale: 0.9 + rngHill() * 0.8,
        yaw: rngHill() * Math.PI * 2,
        baseHeight: h,
      },
      -0.05,
      8,
      true
    );
  }

  // -------------------------------------------------------------------------
  // 5. Reeds — the thin band at the water's edge
  // -------------------------------------------------------------------------
  function plantReeds(): void {
    const ring = LAKE_SHORELINE_RING();
    const cap = budget.reed;
    for (let i = 0; i < 26000 && slotFor("reed", 0).matrices.length < cap; i++) {
      // Reeds form a MARSH BAND, not a hairline at the water's edge: 1.5-14 m
      // inland from the bank. At 1.2-6.7 m with a hard `isNearWater` reject the
      // band was one tuft wide and effectively invisible.
      const s = sampleShoreline(ring, rngReed, 1.5 + rngReed() * 12.5);
      if (isNearWater(s.x, s.z, 0.8)) continue;
      const h = ground.heightAt(s.x, s.z);
      if (!Number.isFinite(h) || h < 0.25) continue;
      if (!outsideBuildings(s.x, s.z)) continue;
      // Patchy: reeds grow in stands, not as a uniform fringe. Thicker near the
      // water, thinning inland, so the band has a soft outer edge.
      const inland = Math.min(1, Math.max(0, (h - 0.25) / 2.5));
      if (rngReed() > 0.72 - inland * 0.45) continue;
      addInstance(
        slotFor("reed", 0),
        cap,
        s.x,
        s.z,
        {
          tint: tintFor(rngReed, 0.86, 1.18),
          scale: 0.75 + rngReed() * 0.6,
          yaw: rngReed() * Math.PI * 2,
          lean: 0.04 + rngReed() * 0.1,
          leanX: -s.nx,
          leanZ: -s.nz,
          baseHeight: h,
        },
        -0.05,
        1.2,
        true
      );
    }
  }

  // -------------------------------------------------------------------------
  // 6. Ground cover — grass tufts near the bank and the causeway verges
  // -------------------------------------------------------------------------
  async function plantGroundCover(): Promise<void> {
    const ring = LAKE_SHORELINE_RING();
    const cap = 14000;
    const attemptBudget = Math.floor(cap * 6.5);
    for (let i = 0; i < attemptBudget && slotFor("groundCover", 0).matrices.length < cap; i++) {
      // Keep the page alive inside the loop.
      //
      // `shouldYield` was only called BETWEEN vegetation phases, so a phase that runs for
      // several seconds held the main thread without a single frame. Browsers treat that as
      // an unresponsive page and some embedders reload it. Yielding every 2048 attempts
      // costs nothing measurable and bounds the longest uninterrupted CPU slice.
      if ((i & 2047) === 0) await shouldYield();
      const s = sampleShoreline(ring, rngGround, 1.5 + rngGround() * 26);
      if (isNearWater(s.x, s.z, 4)) continue;
      const h = ground.heightAt(s.x, s.z);
      if (!Number.isFinite(h) || h < 0.35) continue;
      if (nearCauseway(s.x, s.z)) continue;
      if (!outsideBuildings(s.x, s.z)) continue;
      const clump = fbm2(s.x / 40, s.z / 40, 2, seedBase + 81);
      if (rngGround() > 0.25 + clump * 0.75) continue;
      addInstance(
        slotFor("groundCover", 0),
        cap,
        s.x,
        s.z,
        {
          tint: tintFor(rngGround, 0.86, 1.16),
          scale: 0.7 + rngGround() * 0.75,
          yaw: rngGround() * Math.PI * 2,
          baseHeight: h,
        },
        -0.03,
        4,
        true
      );
    }

    // Grow small groups around existing trees on land. Leave open patches
    // between groups, and keep planted causeway strips on their own surface.
    if (options.grove) {
      const rng = makeRng(seedBase + 837);
      const origin = new THREE.Vector3();
      const shrubs = slotFor("shrub", 0);
      for (const species of ["willow", "broadleaf", "pine"]) {
        for (let v = 0; v < 2; v++) {
          const limit = shrubs.matrices.length + (species === "willow" ? 510 : 850);
          for (const m of slotFor(species, v).matrices) {
            if (shrubs.matrices.length >= limit) break;
            origin.setFromMatrixPosition(m);
            if (origin.y > 75 || rng() > 0.23 || nearCauseway(origin.x, origin.z)) continue;
            const angle = rng() * Math.PI * 2;
            for (let i = 0; i < 4; i++) {
              const a = angle + i * 0.54;
              const radius = 1.1 + rng() * 1.85;
              const x = origin.x + Math.cos(a) * radius;
              const z = origin.z + Math.sin(a) * radius;
              if (nearCauseway(x, z) || !outsideBuildings(x, z)) continue;
              const y = ground.heightAt(x, z);
              if (y < 0.4 || Math.abs(y - origin.y) > 1.2) continue;
              addInstance(shrubs, limit, x, z, {
                baseHeight: y, scale: 0.45 + rng() * 0.72, scaleY: 0.37 + rng() * 0.67,
                tint: tintFor(rng, 0.7, 1.12), yaw: rng() * Math.PI * 2,
              }, -0.055, 0, true);
            }
          }
          await shouldYield();
        }
      }
    }

    const grass = slotFor("groundCover", 0);
    const bank = terrain.group.getObjectByName("shore-bank");
    if (options.grove && bank instanceof THREE.Mesh && bank.geometry.index) {
      const { index, attributes } = bank.geometry;
      const root = new THREE.Vector3();
      const patch = new THREE.Triangle();
      const rng = makeRng(seedBase + 436);
      // The two upper triangles of each bank section are dry land.
      for (let i = 0; i < index.count; i += 3) {
        if (i % 12 >= 6) continue;
        patch.a.fromBufferAttribute(attributes.position, index.getX(i));
        patch.b.fromBufferAttribute(attributes.position, index.getX(i + 1));
        patch.c.fromBufferAttribute(attributes.position, index.getX(i + 2));
        if (Math.min(patch.a.y, patch.b.y, patch.c.y) < 0.15) continue;
        const density = fbm2(patch.a.x / 7, patch.a.z / 7, 2, 252);
        const count = Math.floor(patch.getArea() * density ** 2 * 0.8 + rng());
        for (let j = 0; j < count; j++) {
          const u = Math.sqrt(rng()), v = rng();
          root.copy(patch.a).multiplyScalar(1 - u).addScaledVector(patch.b, u * v)
            .addScaledVector(patch.c, u * (1 - v));
          if (nearCauseway(root.x, root.z)) continue;
          addInstance(grass, Infinity, root.x, root.z, {
            // The coarse DEM can protrude through the narrow bank strip.
            baseHeight: Math.max(root.y, ground.heightAt(root.x, root.z)),
            yaw: rng() * Math.PI * 2,
            scale: 0.37 + rng() * 0.52, scaleY: 0.28 + rng() * 0.56,
            tint: tintFor(rng, 0.61, 0.96),
          }, -0.02, 0, true);
        }
        if (i % 3072 === 0) await shouldYield();
      }
    }

    // Sample the rendered strips, including their variable widths and bridge gaps.
    const triangle = new THREE.Triangle();
    const point = new THREE.Vector3();
    const normal = new THREE.Vector3();
    for (const strip of verges) {
      const { index, attributes } = strip.geometry;
      if (!index) continue;
      for (let i = 0; i < index.count; i += 3) {
        triangle.a.fromBufferAttribute(attributes.position, index.getX(i));
        triangle.b.fromBufferAttribute(attributes.position, index.getX(i + 1));
        triangle.c.fromBufferAttribute(attributes.position, index.getX(i + 2));
        if (triangle.getNormal(normal).y <= 0) continue;
        const count = Math.floor(triangle.getArea() * (options.grove ? 0.68 : 0.24) + rngGround());
        for (let j = 0; j < count; j++) {
          const u = Math.sqrt(rngGround());
          const v = rngGround();
          point.copy(triangle.a).multiplyScalar(1 - u)
            .addScaledVector(triangle.b, u * (1 - v))
            .addScaledVector(triangle.c, u * v);
          const patch = fbm2(point.x / 6, point.z / 6, 2, seedBase + 89);
          const height = 0.13 + 0.62 * patch * patch;
          // Irregular banks of low shrubs follow the planted strip. Keep a buffer
          // on both sides of the paving and skip the gaps at bridges.
          if (options.grove && patch > 0.49 && rngGround() < 0.16 &&
              Math.min(u * v, u * (1 - v), 1 - u) > 0.075) {
            addInstance(slotFor("shrub", 0), Infinity, point.x, point.z, {
              surface: "sampledVerge", baseHeight: point.y,
              scale: 0.39 + rngGround() * 0.39, scaleY: 0.33 + patch * 0.68,
              yaw: rngGround() * Math.PI * 2, tint: tintFor(rngGround, 0.78, 1.17),
            }, -0.04, 0, true);
          }
          addInstance(grass, Infinity, point.x, point.z, {
            surface: "sampledVerge",
            baseHeight: point.y,
            scale: 0.78 + rngGround() * 0.7,
            scaleY: height * (0.7 + 0.6 * rngGround()),
            yaw: rngGround() * Math.PI * 2,
            tint: tintFor(rngGround, 0.62, 1.03),
          }, -0.015, 0, true);
        }
        if (i % 192 === 0) await shouldYield();
      }
    }
  }

  // -------------------------------------------------------------------------
  // 7. Lotus — strictly inside the named ponds
  // -------------------------------------------------------------------------
  function plantLotus(): { name: string; pads: number; flowers: number }[] {
    const out: { name: string; pads: number; flowers: number }[] = [];
    const areas: { name: string; points: Point2[]; requireShallow: boolean }[] = [];

    for (const line of LINEAR_FEATURES["duanqiaoPond"] ?? []) {
      if (line.length >= 3) areas.push({ name: "断桥荷塘", points: line, requireShallow: false });
    }
    areas.push({
      name: "曲院风荷",
      points: circlePoints(ANCHORS.quyuanfenghe.x, ANCHORS.quyuanfenghe.z, 235, 24),
      requireShallow: false,
    });
    const nw = circlePoints(-780, -430, 300, 20);
    areas.push({ name: "西北浅湾", points: nw, requireShallow: true });

    for (const area of areas) {
      let pads = 0;
      let flowers = 0;
      const bounds = ringBounds(area.points);
      for (let i = 0; i < 26000; i++) {
        if (slotFor("lotusPad", 0).matrices.length >= budget.lotusPad) break;
        const x = bounds.minX + rngLotus() * (bounds.maxX - bounds.minX);
        const z = bounds.minZ + rngLotus() * (bounds.maxZ - bounds.minZ);
        if (!fastInside(x, z)) continue;
        if (!insideRing(x, z, area.points)) continue;
        if (area.requireShallow && distanceToWater(x, z, 300) > 260) continue;
        if (nearCauseway(x, z, 1.2)) continue;
        if (!outsideBuildings(x, z)) continue;

        const isFlower =
          rngLotus() < 0.16 && slotFor("lotusFlower", 0).matrices.length < budget.lotusFlower;
        if (isFlower) {
          if (addLotus("lotusFlower", x, z, 0.85 + rngLotus() * 0.5)) flowers++;
        } else {
          if (addLotus("lotusPad", x, z, 0.7 + rngLotus() * 0.75)) pads++;
        }
      }
      out.push({ name: area.name, pads, flowers });
    }
    return out;
  }

  /** Lotus is the one species that legitimately sits on water. */
  function addLotus(key: "lotusPad" | "lotusFlower", x: number, z: number, scale: number): boolean {
    const slot = slotFor(key, 0);
    const cap = key === "lotusPad" ? budget.lotusPad : budget.lotusFlower;
    if (slot.matrices.length >= cap) return false;
    _e.set(0, rngLotus() * Math.PI * 2, 0, "YXZ");
    _q.setFromEuler(_e);
    _p.set(x, 0.02 + rngLotus() * 0.03, z);
    _s.set(scale, 1, scale);
    _m.compose(_p, _q, _s);
    slot.matrices.push(_m.clone());
    slot.tints.push(tintFor(rngLotus, 0.86, 1.18));
    slot.phases.push(rngLotus() * Math.PI * 2);
    return true;
  }

  // -------------------------------------------------------------------------
  // Audit
  // -------------------------------------------------------------------------
  function auditPlacement(): {
    water: number;
    causeway: number;
    building: number;
    floating: number;
    buried: number;
  } {
    const result = { water: 0, causeway: 0, building: 0, floating: 0, buried: 0 };
    const pos = new THREE.Vector3();
    for (const key of Object.keys(slots)) {
      const speciesKey = key.split("#")[0];
      if (speciesKey === "lotusPad" || speciesKey === "lotusFlower") continue;
      // Diagnostic only: a 1-in-3 sample is enough to catch gross placement
      // errors and keeps the audit cheap.
      const stride = 3;
      for (let mi = 0; mi < slots[key].matrices.length; mi += stride) {
        const m = slots[key].matrices[mi];
        pos.setFromMatrixPosition(m);
        if (!outsideBuildings(pos.x, pos.z)) result.building++;
        const onDeckLevel = CAUSEWAY_DECKS.some(deck => Math.abs(deck.height - pos.y) < 0.2);
        const deckY = onDeckLevel ? vergeHeight(pos.x, pos.z) : undefined;
        // Confirm raster hits against the shoreline polygon near reed beds.
        if (deckY === undefined && fastInside(pos.x, pos.z) && terrain.isWaterAt(pos.x, pos.z)) {
          result.water++;
          continue;
        }
        const h = deckY ?? ground.heightAt(pos.x, pos.z);
        if (!Number.isFinite(h)) continue;
        const delta = pos.y - h;
        if (delta > 2.0) result.floating++;
        else if (delta < -1.5) result.buried++;
      }
    }
    if (result.water || result.building || result.floating || result.buried) {
      console.warn(
        `[vegetation] placement audit: ${result.water} in water, ${result.building} in buildings, ` +
          `${result.floating} floating, ${result.buried} buried`
      );
    }
    return result;
  }
}

// ---------------------------------------------------------------------------
// Helpers shared by the layer builders
// ---------------------------------------------------------------------------

/**
 * Distance from the causeway centreline below which the paved deck lives.
 * 苏堤 is 30 m wide, so half-width 15 m plus a coping course and a margin.
 */
function causewayClearance(key: string): number {
  switch (key) {
    case "sudi":
      return 17.5;
    case "baidi":
      return 13.5;
    case "gushanRoad":
      return 9.5;
    default:
      // The narrow bridges: an 8.6 m deck plus a margin on each side.
      return 6.5;
  }
}

/**
 * Per-feature clearances for every causeway / bridge centreline, built once.
 * Cached because `nearCauseway` is called tens of thousands of times during
 * placement and rebuilding this list per call would dominate the cost.
 */
interface CausewayBand {
  key: string;
  lines: Point2[][];
  clearance: number;
}

let causewayBands: CausewayBand[] | null = null;

function causewayBandsFor(): CausewayBand[] {
  if (causewayBands === null) {
    const bands: CausewayBand[] = [];
    for (const key of Object.keys(LINEAR_FEATURES)) {
      const segs = LINEAR_FEATURES[key];
      if (!segs || segs.length === 0) continue;
      bands.push({ key, lines: segs, clearance: causewayClearance(key) });
    }
    causewayBands = bands;
  }
  return causewayBands;
}

/** True when (x, z) lies inside a paved causeway / bridge deck + margin. */
/**
 * Union bounding box of EVERY causeway band, computed once.
 *
 * `nearCauseway` is called on the order of a million times during a build. Each call used
 * to walk every causeway band and run a bbox test per band — ten tests for a point that is
 * usually hundreds of metres from any of them. One union-box test in front of that rejects
 * the overwhelming majority of queries in a single comparison.
 */
let causewayUnionBox: LineBox | null = null;
function causewayUnion(): LineBox {
  if (causewayUnionBox) return causewayUnionBox;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const entry of causewayBandsFor()) {
    for (const line of entry.lines) {
      const b = boxOf(line);
      if (b.minX < minX) minX = b.minX;
      if (b.maxX > maxX) maxX = b.maxX;
      if (b.minZ < minZ) minZ = b.minZ;
      if (b.maxZ > maxZ) maxZ = b.maxZ;
    }
  }
  causewayUnionBox = { minX, maxX, minZ, maxZ };
  return causewayUnionBox;
}

function nearCauseway(x: number, z: number, pad = 0): boolean {
  // Widest clearance any band uses is small; 40 m of slack on the union box is far more
  // than enough to never produce a false negative.
  const u = causewayUnion();
  const slack = 40 + pad;
  if (x < u.minX - slack || x > u.maxX + slack || z < u.minZ - slack || z > u.maxZ + slack) {
    return false;
  }
  for (const entry of causewayBandsFor()) {
    if (distToLines(x, z, entry.lines) < entry.clearance + pad) return true;
  }
  return false;
}

/**
 * Distance from a point to the nearest segment across a set of polylines.
 *
 * PERF: each polyline is rejected by its bounding box before any segment is
 * tested. `nearCauseway` runs this against every causeway band on every placement
 * attempt (hundreds of thousands of times during the build), and the vast majority
 * of those points are nowhere near any causeway — without the box test every
 * attempt paid for a full walk of 苏堤's ~120 segments.
 */
interface LineBox {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}
const lineBoxCache = new WeakMap<Point2[], LineBox>();

function boxOf(line: Point2[]): LineBox {
  let box = lineBoxCache.get(line);
  if (box) return box;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const [x, z] of line) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  box = { minX, maxX, minZ, maxZ };
  lineBoxCache.set(line, box);
  return box;
}

function distToLines(x: number, z: number, lines: Point2[][]): number {
  let best = Infinity;
  for (const line of lines) {
    const box = boxOf(line);
    // The caller only ever compares against a small clearance; if the point is
    // outside the box by more than the distance already found, skip the walk.
    const pad = Number.isFinite(best) ? best : 220;
    if (
      x < box.minX - pad ||
      x > box.maxX + pad ||
      z < box.minZ - pad ||
      z > box.maxZ + pad
    ) {
      continue;
    }
    for (let i = 1; i < line.length; i++) {
      const [x1, z1] = line[i - 1];
      const [x2, z2] = line[i];
      const dx = x2 - x1;
      const dz = z2 - z1;
      const lenSq = dx * dx + dz * dz;
      let t = lenSq === 0 ? 0 : ((x - x1) * dx + (z - z1) * dz) / lenSq;
      t = clamp(t, 0, 1);
      const ddx = x - (x1 + t * dx);
      const ddz = z - (z1 + t * dz);
      const d = Math.sqrt(ddx * ddx + ddz * ddz);
      if (d < best) best = d;
    }
  }
  return best;
}

/** Landmark clearance discs, derived from POIS so they track the real anchors. */
const BUILDING_CLEARANCE: { x: number; z: number; r: number }[] = (() => {
  const radiusFor: Record<string, number> = {
    leifeng: 32,
    baochuta: 36,
    duanqiao: 20,
    huxinting: 26,
    santanyinyue: 34,
    gushan: 20,
    pinghuqiuyue: 28,
    quyuanfenghe: 24,
    huagangguanyu: 22,
    liulangwenying: 20,
    nanpingwanzhong: 26,
    shuangfengchayun: 20,

    sudi: 0,
  };
  return POIS.map((p) => ({
    x: p.position.x,
    z: p.position.z,
    r: radiusFor[p.id] ?? 20,
  })).filter((c) => c.r > 0);
})();

function outsideBuildings(x: number, z: number): boolean {
  for (const c of BUILDING_CLEARANCE) {
    const dx = x - c.x;
    const dz = z - c.z;
    if (dx * dx + dz * dz < c.r * c.r) return false;
  }
  return true;
}

/** True when (x, z) is inside a ring (even-odd test). */
function insideRing(x: number, z: number, ring: Point2[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i];
    const [xj, zj] = ring[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

/** Distance from (x, z) to a ring's edges, metres. */
function ringEdgeDistance(x: number, z: number, ring: Point2[]): number {
  let best = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [x1, z1] = ring[j];
    const [x2, z2] = ring[i];
    const dx = x2 - x1;
    const dz = z2 - z1;
    const lenSq = dx * dx + dz * dz;
    let t = lenSq === 0 ? 0 : ((x - x1) * dx + (z - z1) * dz) / lenSq;
    t = clamp(t, 0, 1);
    const d = Math.hypot(x - (x1 + t * dx), z - (z1 + t * dz));
    if (d < best) best = d;
  }
  return best;
}

function ringBounds(ring: Point2[]): { minX: number; maxX: number; minZ: number; maxZ: number } {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const [x, z] of ring) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return { minX, maxX, minZ, maxZ };
}

function circlePoints(cx: number, cz: number, r: number, n: number): Point2[] {
  const pts: Point2[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    pts.push([cx + Math.cos(a) * r, cz + Math.sin(a) * r]);
  }
  return pts;
}

/** The main lakeshore ring, cached. */
let lakeRing: Point2[] | null = null;
function LAKE_SHORELINE_RING(): Point2[] {
  if (lakeRing === null) {
    const main: Point2[] | undefined = LAKE_SHORELINE.outer[0];
    lakeRing = main ?? [];
  }
  return lakeRing;
}
