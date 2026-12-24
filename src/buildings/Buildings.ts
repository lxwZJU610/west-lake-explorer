/**
 * Landmark architecture for West Lake Explorer.
 *
 * `buildBuildings(mats, terrain)` is the single entry point the app calls. It
 * returns one root group, the sub-groups the GLB exporter can export
 * individually, and a `dispose()` that releases every geometry it created.
 *
 * Contents
 * --------
 * | id             | label          | what it is                                              | height |
 * |----------------|----------------|---------------------------------------------------------|--------|
 * | `leifeng`      | 雷峰塔          | octagonal 5-storey 楼阁式塔 on the real OSM footprint   | 71.7 m |
 * | `baochuta`     | 保俶塔          | slender 7-storey solid 密檐 brick tower                 | 45.3 m |
 * | `duanqiao`     | 断桥            | single-arch stone bridge on the 白堤                    | —      |
 * | `sudi-bridges` | 苏堤六桥        | six stone arch bridges on the 苏堤                       | —      |
 * | `santan`       | 三潭印月石塔    | three 2.5 m stone lantern pagodas, 62 m apart           | 2.5 m  |
 * | `huxinting`    | 湖心亭          | square double-eave 重檐攒尖顶 pavilion                   | 10.7 m |
 * | `pavilions`    | 亭台            | 亭 at 平湖秋月/曲院风荷/花港观鱼 + causeway furniture    | ~6 m   |
 *
 * Placement is never invented: every structure is positioned from
 * `ANCHORS` (real OSM anchors reprojected into scene metres) and oriented from
 * the real centrelines in `LINEAR_FEATURES`. See the per-module headers for
 * the dimensions and the documented approximations.
 *
 * Coordinate frame: +X = east, +Z = south, +Y = up, 1 unit = 1 metre,
 * Y = 0 is the lake water surface.
 */
import * as THREE from "three";
import { MaterialLibrary } from "../materials/MaterialLibrary";
import { ANCHORS } from "../config/pois";
import { LINEAR_FEATURES } from "../data/geodata.generated";
import type { Point2 } from "../core/types";
import { buildLeifengPagoda, LEIFENG_TOTAL_HEIGHT } from "./LeifengPagoda";
import { buildBaochuPagoda, BAOCHU_TOTAL_HEIGHT } from "./BaochuPagoda";
import { buildLakesidePromenade } from "./Promenade";
import { buildBridges, buildCausewayProps, type PlacedBridge } from "./Bridges";
import { buildThreePools, SANTAN_SPACING, SANTAN_TOWER_HEIGHT } from "./ThreePools";
import {
  buildCausewayFurniture,
  buildHuxinting,
  buildPavilion,
  type CausewayProp,
  type PavilionSpec,
} from "./Pavilions";
import { perpXZ } from "./arch";

// ---------------------------------------------------------------------------
// Public contract
// ---------------------------------------------------------------------------

export interface BuildingExportable {
  id: string;
  label: string;
  object: THREE.Object3D;
}

export interface BuildingsResult {
  bridgePlacements: PlacedBridge[];
  group: THREE.Group;
  exportables: BuildingExportable[];
  /**
   * Drive the 三潭印月 candle glow: point-light intensity and paper emissive.
   * Called by the atmosphere preset so the lanterns are unlit by day and lit at
   * night, which is the whole point of the scene (中秋夜 塔内点烛、孔口蒙纸).
   */
  setSantanGlow: (lightIntensity: number, paperIntensity: number) => void;
  /**
   * Night floodlighting on the two pagodas (phase four).
   *
   * Takes a 0..1 night factor and drives the emissive term of the shared lacquer/timber
   * materials. Only the pagodas are registered — the brief explicitly forbids making every
   * building glow, so this is a deliberately short list.
   */
  setLandmarkNight: (night: number) => void;
  dispose: () => void;
}

export interface BuildingsOptions {
  tower?: THREE.Group;
  yingbo?: THREE.Group;
  /** Skip the two big pagodas (useful for the low quality tier). */
  skipPagodas?: boolean;
  /** Skip causeway furniture, which is many small merged meshes. */
  skipFurniture?: boolean;
}

// ---------------------------------------------------------------------------
// Exportable grouping
// ---------------------------------------------------------------------------

/**
 * A group whose children can be freely re-parented between the scene root and
 * an export bundle without touching the geometry.
 */
function makeExportGroup(id: string, label: string): THREE.Group {
  const g = new THREE.Group();
  g.name = id;
  g.userData.exportId = id;
  g.userData.exportLabel = label;
  return g;
}

// ---------------------------------------------------------------------------

/**
 * Nearest dry-land position to a point.
 *
 * Some OSM anchors for shoreline scenic spots sit a few metres OUT over the
 * water (they mark the view, not the building), and a pavilion placed exactly
 * on such an anchor used to end up standing ON the lake surface: its base was
 * lifted to y = 0 while the terrain beneath it was the lake bed at -6.5 m.
 * That is precisely the "buildings floating on the water" the stage-one brief
 * forbids, so the anchors are snapped to the nearest dry, above-water ground.
 */
function dryLandNear(
  terrain: { heightAt: (x: number, z: number) => number; isWaterAt?: (x: number, z: number) => boolean },
  x: number,
  z: number,
  maxSearch = 90
): { x: number; z: number; snapped: number } {
  const dry = (px: number, pz: number): boolean => {
    if (terrain.isWaterAt?.(px, pz)) return false;
    return terrain.heightAt(px, pz) > 0.5;
  };
  if (dry(x, z)) return { x, z, snapped: 0 };
  for (let r = 4; r <= maxSearch; r += 4) {
    for (let k = 0; k < 32; k++) {
      const a = (k / 32) * Math.PI * 2;
      const px = x + Math.cos(a) * r;
      const pz = z + Math.sin(a) * r;
      if (dry(px, pz)) return { x: px, z: pz, snapped: r };
    }
  }
  return { x, z, snapped: -1 };
}

// Causeway sampling helpers (for furniture and generic pavilions)
// ---------------------------------------------------------------------------

/** Causeway deck heights, mirrored from Terrain.ts. */
const DECK_HEIGHT: Record<string, number> = { sudi: 2.4, baidi: 2.9, gushanRoad: 3.4 };

interface CausewaySample {
  x: number;
  z: number;
  dir: [number, number];
  width: number;
  deckY: number;
}

/**
 * Walk a causeway centreline and return evenly spaced samples with the local
 * direction and the deck height Terrain builds there.
 */
function sampleCauseway(key: string, spacing: number, offset = 0): CausewaySample[] {
  const segs = LINEAR_FEATURES[key];
  if (!segs) return [];
  const out: CausewaySample[] = [];
  const width = key === "sudi" ? 30 : key === "baidi" ? 22 : 14;
  const deckY = DECK_HEIGHT[key] ?? 2.4;

  for (const line of segs) {
    if (line.length < 2) continue;
    const len = Math.hypot(
      line[line.length - 1][0] - line[0][0],
      line[line.length - 1][1] - line[0][1]
    );
    // Only follow the long causeway runs, not the tiny bridge ways.
    if (len < 80) continue;
    let acc = offset;
    for (let i = 1; i < line.length; i++) {
      const [x0, z0] = line[i - 1];
      const [x1, z1] = line[i];
      const segLen = Math.hypot(x1 - x0, z1 - z0);
      if (segLen < 0.001) continue;
      const dir: [number, number] = [(x1 - x0) / segLen, (z1 - z0) / segLen];
      acc += segLen;
      while (acc >= spacing) {
        acc -= spacing;
        const t = 1 - acc / segLen;
        out.push({
          x: x0 + (x1 - x0) * t,
          z: z0 + (z1 - z0) * t,
          dir,
          width,
          deckY,
        });
      }
    }
  }
  return out;
}

/** Distance from a point to a causeway, coarse but enough to keep props off it. */
function distanceToCauseways(x: number, z: number): number {
  let best = Infinity;
  for (const key of ["sudi", "baidi", "gushanRoad"]) {
    const segs = LINEAR_FEATURES[key];
    if (!segs) continue;
    for (const line of segs) {
      if (line.length < 2) continue;
      const len = Math.hypot(
        line[line.length - 1][0] - line[0][0],
        line[line.length - 1][1] - line[0][1]
      );
      if (len < 80) continue;
      for (let i = 0; i < line.length - 1; i++) {
        const [ax, az] = line[i];
        const [bx, bz] = line[i + 1];
        const dx = bx - ax;
        const dz = bz - az;
        const l2 = dx * dx + dz * dz;
        let t = l2 === 0 ? 0 : ((x - ax) * dx + (z - az) * dz) / l2;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const d = Math.hypot(x - (ax + t * dx), z - (az + t * dz));
        if (d < best) best = d;
      }
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// The builder
// ---------------------------------------------------------------------------

export function buildBuildings(
  mats: MaterialLibrary,
  terrain: {
    heightAt: (x: number, z: number) => number;
    isWaterAt?: (x: number, z: number) => boolean;
    group?: THREE.Group;
    /** Surveyed outer shoreline rings, for the lakeside promenade. */
    outerRings?: [number, number][][];
  },
  opts: BuildingsOptions = {}
): BuildingsResult {
  const group = new THREE.Group();
  group.name = "buildings";

  const exportables: BuildingExportable[] = [];
  const disposers: (() => void)[] = [];
  // Pagoda roots and the set of materials touched by night floodlighting (see
  // setLandmarkNight). The set prevents re-walking and double-touching the same material.
  const pagodaRoots: THREE.Object3D[] = [];
  // Pagoda materials that receive night floodlighting; collected lazily on first call.
  const pagodaNightMaterials: THREE.MeshStandardMaterial[] = [];
  // Causeway lamp panels, lit by the night system (see setLandmarkNight).
  const lampMaterials: THREE.MeshStandardMaterial[] = [];
  // Pagoda eave LED strips (phase-five: the tower is lit by strips, not by making its
  // masonry self-illuminate).
  const pagodaStrips: THREE.Mesh[] = [];

  // =========================================================================
  // 1. 雷峰塔 — Leifeng Pagoda
  // =========================================================================
  const leifengGroup = makeExportGroup("leifeng", "雷峰塔");
  group.add(leifengGroup);
  if (!opts.skipPagodas) {
    const leifeng = buildLeifengPagoda(mats, terrain, opts.tower);
    leifengGroup.add(leifeng.object);
    pagodaRoots.push(leifeng.object);
    pagodaStrips.push(...leifeng.strips);
    leifengGroup.userData.height = leifeng.totalHeight;
    leifengGroup.userData.anchor = ANCHORS.leifeng;
    disposers.push(leifeng.dispose);
  }
  exportables.push({ id: "leifeng", label: "雷峰塔", object: leifengGroup });

  // =========================================================================
  // 2. 保俶塔 — Baochu Pagoda
  // =========================================================================
  const baochuGroup = makeExportGroup("baochuta", "保俶塔");
  group.add(baochuGroup);
  if (!opts.skipPagodas) {
    const baochu = buildBaochuPagoda(mats, terrain, ANCHORS.baochuta);
    baochuGroup.add(baochu.object);
    pagodaRoots.push(baochu.object);
    baochuGroup.userData.height = baochu.totalHeight;
    baochuGroup.userData.anchor = ANCHORS.baochuta;
    disposers.push(baochu.dispose);
  }
  exportables.push({ id: "baochuta", label: "保俶塔", object: baochuGroup });

  // =========================================================================
  // 3. Bridges — 断桥 + 苏堤六桥 + 锦带桥 + 西泠桥
  // =========================================================================
  const duanqiaoGroup = makeExportGroup("duanqiao", "断桥");
  const sudiGroup = makeExportGroup("sudi-bridges", "苏堤六桥");
  const otherBridgesGroup = makeExportGroup("other-bridges", "锦带桥·西泠桥");
  group.add(duanqiaoGroup, sudiGroup, otherBridgesGroup);

  const bridges = buildBridges(mats, terrain, opts.yingbo);
  const bridgePlacements = bridges.groups.map(b => b.placed);
  disposers.push(bridges.dispose);
  const sudiBridgePlacements: { id: string; object: THREE.Group }[] = [];

  for (const b of bridges.groups) {
    if (b.id === "duanqiao") {
      duanqiaoGroup.add(b.object);
      duanqiaoGroup.userData.anchor = ANCHORS.duanqiao;
    } else if (
      b.id === "kuahongqiao" ||
      b.id === "dongpuqiao" ||
      b.id === "yadiqiao" ||
      b.id === "wangshanqiao" ||
      b.id === "suolanqiao" ||
      b.id === "yingboqiao"
    ) {
      sudiGroup.add(b.object);
      sudiBridgePlacements.push({ id: b.id, object: b.object });
    } else {
      otherBridgesGroup.add(b.object);
    }
  }
  // Per-bridge metadata so the UI can label each of the six.
  sudiGroup.userData.bridgeNames = sudiBridgePlacements.map((b) => b.id);
  exportables.push({ id: "duanqiao", label: "断桥", object: duanqiaoGroup });
  exportables.push({ id: "sudi-bridges", label: "苏堤六桥", object: sudiGroup });

  // Causeway props that key off the bridge placements.
  if (!opts.skipFurniture) {
    const props = buildCausewayProps(
      mats,
      bridges.groups.map((b) => ({ id: b.id, object: b.object, placed: b.placed }))
    );
    group.add(props.group);
    disposers.push(props.dispose);
  }

  // =========================================================================
  // 4. 三潭印月石塔 — the three stone lantern pagodas
  // =========================================================================
  const santanGroup = makeExportGroup("santan", "三潭印月石塔");
  group.add(santanGroup);
  /** Captured so the result can drive the candle glow from the atmosphere. */
  let santanGlow: ((l: number, p: number) => void) | null = null;
  {
    // The towers stand in open water south of 小瀛洲, so they sit at lake
    // level: `terrain.heightAt` would return the submerged lake bed there.
    const center = { x: ANCHORS.santanyinyue.x, z: ANCHORS.santanyinyue.z };
    // Orient the triangle so one tower lies due east of the centre, which is
    // the arrangement seen from the island's south shore.
    const santan = buildThreePools(mats, center, { spacing: SANTAN_SPACING, rotation: 0 });
    santanGroup.add(santan.object);
    santanGroup.userData.positions = santan.positions;
    santanGroup.userData.height = SANTAN_TOWER_HEIGHT;
    santanGroup.userData.spacing = SANTAN_SPACING;
    santanGroup.userData.anchor = ANCHORS.santanyinyue;
    santanGlow = santan.setGlow;
    disposers.push(santan.dispose);
  }
  exportables.push({ id: "santan", label: "三潭印月石塔", object: santanGroup });

  // =========================================================================
  // 5. 湖心亭 — Mid-Lake Pavilion
  // =========================================================================
  const huxintingGroup = makeExportGroup("huxinting", "湖心亭");
  group.add(huxintingGroup);
  {
    const huxinting = buildHuxinting(mats, terrain, ANCHORS.huxinting);
    huxintingGroup.add(huxinting.object);
    huxintingGroup.userData.height = huxinting.totalHeight;
    huxintingGroup.userData.anchor = ANCHORS.huxinting;
    disposers.push(huxinting.dispose);
  }
  exportables.push({ id: "huxinting", label: "湖心亭", object: huxintingGroup });

  // =========================================================================
  // 6. 亭台 — generic pavilions on the real anchor sites + causeway furniture
  // =========================================================================
  const pavilionGroup = makeExportGroup("pavilions", "亭台");
  group.add(pavilionGroup);
  {
    const specs: PavilionSpec[] = [
      // 平湖秋月: the 八角亭 at the head of the 白堤 on 孤山's south-east foot.
      {
        id: "pinghuqiuyue",
        name: "平湖秋月八角亭",
        x: ANCHORS.pinghuqiuyue.x,
        z: ANCHORS.pinghuqiuyue.z,
        sides: 6,
        radius: 2.8,
        columnH: 3.2,
        eaveR: 4.8,
        roofH: 2.5,
        rotation: 0.4,
        roofForm: "double",
        trim: "lacquer",
        baysPerSide: 3,
        eaveLift: 0.55,
      },
      // 曲院风荷: a garden 亭 set back from the 苏堤's north end.
      {
        id: "quyuanfenghe",
        name: "曲院风荷亭",
        x: ANCHORS.quyuanfenghe.x,
        z: ANCHORS.quyuanfenghe.z,
        sides: 4,
        radius: 2.6,
        columnH: 3.0,
        eaveR: 4.4,
        roofH: 2.3,
        rotation: -0.6,
        roofForm: "single",
        trim: "warm",
        baysPerSide: 2,
        eaveLift: 0.2,
      },
      // 花港观鱼: a square 亭 by the red-fish pond.
      {
        id: "huagangguanyu",
        name: "花港观鱼亭",
        x: ANCHORS.huagangguanyu.x,
        z: ANCHORS.huagangguanyu.z,
        sides: 4,
        radius: 2.4,
        columnH: 2.9,
        eaveR: 4.1,
        roofH: 2.2,
        rotation: 0.9,
        roofForm: "single",
        trim: "lacquer",
        baysPerSide: 1,
        eaveLift: 0,
      },
      // 孤山: a small 亭 on the island's ridge, near 西泠印社.
      {
        id: "gushan",
        name: "孤山亭",
        x: ANCHORS.gushan.x + 26,
        z: ANCHORS.gushan.z - 14,
        sides: 6,
        radius: 2.2,
        columnH: 2.8,
        eaveR: 3.7,
        roofH: 2.0,
        rotation: 1.2,
        roofForm: "single",
        trim: "warm",
        baysPerSide: 1,
        eaveLift: 0.35,
      },
      // 柳浪闻莺: a lakeside 亭 on the east shore.
      {
        id: "liulangwenying",
        name: "柳浪闻莺亭",
        x: ANCHORS.liulangwenying.x,
        z: ANCHORS.liulangwenying.z,
        sides: 6,
        radius: 2.6,
        columnH: 3.0,
        eaveR: 4.3,
        roofH: 2.3,
        rotation: -0.3,
        roofForm: "double",
        trim: "lacquer",
        baysPerSide: 2,
        eaveLift: 0.3,
      },
    ];

    const pavils: { object: THREE.Group; dispose: () => void }[] = [];
    for (const spec of specs) {
      // Snap shoreline anchors to dry ground so no pavilion stands on the water.
      const dry = dryLandNear(terrain, spec.x, spec.z);
      const placedSpec: PavilionSpec = { ...spec, x: dry.x, z: dry.z };
      const p = buildPavilion(mats, terrain, placedSpec);
      pavilionGroup.add(p.object);
      pavils.push({ object: p.object, dispose: p.dispose });
      // Record the height on the pavilion for the UI/stats layer.
      p.object.userData.height = p.totalHeight;
      p.object.userData.snappedToLandBy = dry.snapped;
      p.object.userData.label = spec.name;
    }
    disposers.push(() => {
      for (const p of pavils) p.dispose();
    });

    // --- causeway furniture (石阶 / 石灯 / 石刻) -------------------------
    if (!opts.skipFurniture) {
      const props: CausewayProp[] = [];

      // 石阶 down to the water: choose samples away from bridges so a stair
      // never lands inside a bridge abutment.
      const bridgeDist = (x: number, z: number): number => {
        let best = Infinity;
        for (const b of bridgePlacements) {
          const d = Math.hypot(x - b.center[0], z - b.center[1]);
          if (d < best) best = d;
        }
        return best;
      };

      for (const key of ["sudi", "baidi"] as const) {
        const samples = sampleCauseway(key, 78, 22);
        samples.forEach((s, i) => {
          if (bridgeDist(s.x, s.z) < 22) return;
          // Alternate the side the prop sits on, and the prop kind.
          const [nx, nz] = perpXZ(s.dir[0], s.dir[1]);
          const side = i % 2 === 0 ? 1 : -1;
          const px = s.x + nx * side * (s.width / 2 - 1.2);
          const pz = s.z + nz * side * (s.width / 2 - 1.2);
          const kindRoll = i % 3;
          // Bank steps and rails use a fixed width and an already-offset origin.
          // Omit them on Su Causeway until they can follow the surveyed bank.
          if (key === "sudi" && kindRoll !== 1) return;
          props.push({
            kind: kindRoll === 0 ? "steps" : kindRoll === 1 ? "lamp" : "rail",
            x: px,
            z: pz,
            dir: s.dir,
            deckY: s.deckY,
            width: s.width * 0.5,
          });
        });
      }

      // 石刻 markers on the 白堤 near 锦带桥 and at the 苏堤's two ends.
      const markerSites: { x: number; z: number }[] = [
        { x: ANCHORS.jindaiqiao.x + 14, z: ANCHORS.jindaiqiao.z - 8 },
        { x: ANCHORS.yingboqiao.x + 16, z: ANCHORS.yingboqiao.z + 10 },
        { x: ANCHORS.kuahongqiao.x - 18, z: ANCHORS.kuahongqiao.z - 12 },
      ];
      for (const m of markerSites) {
        const near = distanceToCauseways(m.x, m.z);
        props.push({
          kind: "marker",
          x: m.x,
          z: m.z,
          dir: near < 200 ? [0, 1] : [1, 0],
          deckY: Math.max(2.0, terrain.heightAt(m.x, m.z)),
          width: 6,
        });
      }

      const furniture = buildCausewayFurniture(mats, props);
      pavilionGroup.add(furniture.group);
      lampMaterials.push(furniture.lampMaterial);
      pavilionGroup.userData.propCount = furniture.count;
      disposers.push(furniture.dispose);
    }
  }
  exportables.push({ id: "pavilions", label: "亭台", object: pavilionGroup });

  // =========================================================================
  // 5. Lakeside promenade — the paved walking path that rings the lake
  // =========================================================================
  //
  // Real West Lake has a continuous pedestrian walk along the bank (湖滨路, 北山街 and the
  // park paths). The scene only had the three causeway decks, which is why walking felt
  // like wandering on grass. This lays a paved strip along the surveyed shoreline.
  if (terrain.outerRings && terrain.outerRings.length && !opts.skipFurniture) {
    const promGroup = makeExportGroup("promenade", "环湖步道");
    group.add(promGroup);
    let totalLen = 0;
    let totalSeg = 0;
    for (const ring of terrain.outerRings) {
      const prom = buildLakesidePromenade(
        mats,
        ring,
        terrain.heightAt,
        terrain.isWaterAt ?? (() => false)
      );
      promGroup.add(prom.group);
      disposers.push(prom.dispose);
      totalLen += prom.lengthM;
      totalSeg += prom.segments;
    }
    promGroup.userData.lengthM = totalLen;
    promGroup.userData.segments = totalSeg;
    exportables.push({ id: "promenade", label: "环湖步道", object: promGroup });
  }

  // =========================================================================
  // Summary metadata for the Lead / UI layer
  // =========================================================================
  group.userData.heights = {
    leifeng: LEIFENG_TOTAL_HEIGHT,
    baochuta: BAOCHU_TOTAL_HEIGHT,
    santan: SANTAN_TOWER_HEIGHT,
  };
  group.userData.santan = {
    spacing: SANTAN_SPACING,
    anchor: ANCHORS.santanyinyue as Point2 | { x: number; y: number; z: number },
  };

  // =========================================================================
  // SHADOWS for every building.
  //
  // Nothing in this module ever set `castShadow`, and three.js defaults it to FALSE.
  // Measured on the live scene: 雷峰塔 had 12 meshes and **0 of them cast a shadow**,
  // even with `shadowMap.enabled` true and the sun configured to cast. Every landmark
  // stood on the hillside throwing no shade, which is a large part of why they read as
  // "pasted on" rather than sitting in the terrain.
  //
  // Done once here rather than in each builder, so a newly added sub-mesh cannot
  // silently miss it. `receiveShadow` is already set by the individual builders where
  // it matters.
  //
  // The 三潭印月 lantern membranes are excluded: they are thin translucent cards, and
  // casting from them puts a hard blob under a 2.5 m object.
  // =========================================================================
  group.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    if (/paper|candle|lampMembrane/.test(m.name)) return;
    m.castShadow = true;
  });

  return {
    group,
    bridgePlacements,
    exportables,
    setSantanGlow: (lightIntensity: number, paperIntensity: number) => {
      santanGlow?.(lightIntensity, paperIntensity);
    },
    /**
     * Night floodlighting on the two pagodas.
     *
     * The pagodas share `mats.lacquer()` / `mats.timber()` with other structures, so this
     * does NOT mutate the shared material up front — that would light every lacquered
     * surface in the scene, which is exactly the "all buildings glow like neon" failure the
     * brief warns about. It walks only the pagoda subtrees and drives whatever distinct
     * materials those actually use, tracked so each is touched once.
     */
    setLandmarkNight: (night: number) => {
      const n = Math.min(1, Math.max(0, night));
      // Fade in past dusk only: a golden-hour sky must not have lit floodlights.
      const t = Math.max(0, (n - 0.45) / 0.5);
      const ramp = Math.min(1, t) * Math.min(1, t);

      // Collect the pagoda materials ONCE, then apply the current ramp on every call.
      //
      // An earlier version added each material to a `Set` during the walk and skipped any
      // already present — so the very first call (at whatever night value was current, often
      // < 0.45 giving ramp = 0) locked the emissive at zero forever and the pagodas never
      // lit. The material list is tiny, so caching it and re-applying on each call is both
      // correct and cheap.
      if (pagodaNightMaterials.length === 0) {
        const seen = new Set<THREE.Material>();
        for (const root of pagodaRoots) {
          root.traverse((o) => {
            const mesh = o as THREE.Mesh;
            if (!mesh.isMesh) return;
            const list = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
            for (const m of list) {
              const std = m as THREE.MeshStandardMaterial;
              if (!std || !std.emissive) continue;
              if (seen.has(std)) continue;
              seen.add(std);
              pagodaNightMaterials.push(std);
            }
          });
        }
      }
      // THE PAGODA ITSELF ONLY GLOWS FAINTLY.
      //
      // Round one lit every pagoda material at emissive 0.5, which made the whole tower
      // look like a self-illuminated plastic model — a complaint the user raised directly.
      // Real night-lighting of 雷峰塔 is a warm floodlight plus LED strips along the eaves; the
      // masonry itself stays dark. So the body drops to a very low 0.06 (just enough to read
      // the silhouette) and the actual light comes from emissive strips built along each
      // eave ring by LeifengPagoda (see pagodaStrips).
      for (const std of pagodaNightMaterials) {
        std.emissive.setHex(0xb06a30);
        std.emissiveIntensity = ramp * 0.06;
      }
      // Eave LED strips: the warm bands that actually define the tower at night.
      for (const strip of pagodaStrips) {
        (strip.material as THREE.MeshStandardMaterial).emissiveIntensity = ramp * 4.0;
      }
      // Causeway stone lamps: warm pools of light along 苏堤 / 白堤.
      for (const lamp of lampMaterials) {
        lamp.emissiveIntensity = ramp * 3.2;
      }
    },
    dispose: () => {
      for (const d of disposers) d();
      group.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.geometry) m.geometry.dispose();
      });
      group.clear();
    },
  };
}

export default buildBuildings;
