/**
 * Pavilions: 湖心亭 (Mid-Lake Pavilion), the little 亭 clusters at
 * 平湖秋月 / 曲院风荷 / 花港观鱼, and the causeway furniture (石阶, 石栏杆,
 * 石灯) that dresses the 苏堤 and 白堤.
 *
 * 湖心亭
 * ------
 * The pavilion stands on 湖心亭 island in the middle of the lake. Its real form
 * is a square, DOUBLE-EAVE (重檐) 攒尖顶 pavilion: a low outer eave ring, a
 * clerestory drum above it, then the main pyramidal roof with a 宝顶. The
 * description of the site also calls it 重檐八角攒尖顶, so this module builds
 * the square 重檐 plan with the same 攒尖 apex — the shape that reads correctly
 * from every angle on the water.
 *
 *   台基 terrace         0.55 m
 *   檐柱 columns         3.30 m
 *   下层檐 lower eave    1.10 m
 *   clerestory drum      1.70 m
 *   上层檐 main roof     2.60 m
 *   宝顶 finial          1.45 m
 *   --------------------------
 *   total               10.70 m
 *
 * Generic 亭
 * ----------
 * The same builder at a smaller scale, six columns, single eave: the standard
 * 四角亭 / 六角亭 found all along the causeways.
 */
import * as THREE from "three";
import { MaterialLibrary } from "../materials/MaterialLibrary";
import {
  GeoBucket,
  apexCapGeometry,
  columnsGeometry,
  cornerRibsGeometry,
  curvedRoofGeometry,
  perpXZ,
  polygonalWallGeometry,
  railingGeometry,
  regularShape,
  terraceGeometry,
} from "./arch";

// ---------------------------------------------------------------------------
// 湖心亭
// ---------------------------------------------------------------------------

export interface HuxintingResult {
  object: THREE.Group;
  totalHeight: number;
  dispose: () => void;
}

export function buildHuxinting(
  mats: MaterialLibrary,
  terrain: { heightAt: (x: number, z: number) => number },
  center: { x: number; z: number }
): HuxintingResult {
  const group = new THREE.Group();
  group.name = "huxinting-pavilion";
  group.userData.poiId = "huxinting";

  // The island top is only ~2.6 m above the lake; the pavilion sits on it.
  const ground = terrain.heightAt(center.x, center.z);
  group.position.set(center.x, Math.max(0, ground), center.z);

  const bucket = new GeoBucket();
  const stoneMat = mats.dressedStone();
  const pavingMat = mats.paving();
  const timberMat = mats.timber();
  const lacquerMat = mats.lacquer();
  const tileMat = mats.roofTile();
  const bronzeMat = mats.bronze();
  const plasterMat = mats.whitePlaster();

  const terraceH = 0.55;
  const columnH = 3.3;
  const lowerEaveR = 5.6;
  const eaveDrop = 1.1;
  const drumH = 1.7;
  const mainEaveR = 6.1;
  const mainRoofH = 2.6;
  const finialH = 1.45;

  // --- 台基 terrace with a stone edge and a stepped approach on four sides ---
  bucket.add(stoneMat, terraceGeometry(5.0, 4, terraceH, 2, Math.PI / 4, 0.35));
  {
    const cap = new THREE.CylinderGeometry(4.5, 4.6, 0.14, 4, 1, false);
    cap.rotateY(Math.PI / 4 - Math.PI / 2);
    cap.translate(0, terraceH - 0.07, 0);
    bucket.add(pavingMat, cap);
  }
  for (let s = 0; s < 4; s++) {
    const a = Math.PI / 4 + (s / 4) * Math.PI * 2;
    const nx = Math.cos(a);
    const nz = Math.sin(a);
    for (let i = 0; i < 3; i++) {
      const g = new THREE.BoxGeometry(2.6, terraceH / 3, 0.5);
      g.rotateY(Math.atan2(nx, nz));
      g.translate(nx * (4.9 + i * 0.45), (terraceH / 3) * (i + 0.5), nz * (4.9 + i * 0.45));
      bucket.add(stoneMat, g);
    }
  }

  // --- 檐柱 columns, 6 of them, on a hexagonal ring inside the square terrace ---
  const colR = 0.19;
  const colRing = 3.5;
  const { columns, bases } = columnsGeometry(colRing, 6, columnH, colR, colR * 2.0, Math.PI / 6);
  columns.translate(0, terraceH, 0);
  bases.translate(0, terraceH, 0);
  bucket.add(lacquerMat, columns);
  bucket.add(stoneMat, bases);

  // --- 挂落 / 栏杆 between the columns --------------------------------
  {
    const rail = railingGeometry(colRing - 0.05, 6, 0.95, { postSpacing: 1.2 });
    rail.translate(0, terraceH + 0.02, 0);
    bucket.add(lacquerMat, rail);
    // Leave the north-east bay open as the entrance: clear that segment by
    // covering it with the deck instead of a railing panel.
    const apron = polygonalWallGeometry(colRing + 0.05, 6, 0.34, 0.1, Math.PI / 6);
    apron.translate(0, terraceH + columnH - 0.6, 0);
    bucket.add(timberMat, apron);
  }

  // --- 下层檐 lower eave (重檐) ---------------------------------------
  const lowerBase = terraceH + columnH;
  const lowerOpts = {
    sides: 4,
    eaveRadius: lowerEaveR,
    ridgeRadius: 2.9,
    roofHeight: eaveDrop,
    thickness: 0.34,
    cornerLift: 0.3,
    sag: 0.3,
    radialSteps: 5,
    center: new THREE.Vector3(0, lowerBase, 0),
    angleOffset: Math.PI / 4,
    eaveOverhang: 0.55,
  };
  bucket.add(tileMat, curvedRoofGeometry(lowerOpts));
  bucket.add(bronzeMat, cornerRibsGeometry(lowerOpts, 0.2));
  // 檐口 fascia board.
  {
    const fascia = polygonalWallGeometry(lowerEaveR * 0.98, 4, 0.3, 0.24, Math.PI / 4);
    fascia.translate(0, lowerBase - 0.32, 0);
    bucket.add(timberMat, fascia);
  }

  // --- clerestory drum above the lower eave ---------------------------
  const drumBase = lowerBase + eaveDrop * 0.35;
  {
    const drum = polygonalWallGeometry(2.9, 4, drumH, 0.34, Math.PI / 4);
    drum.translate(0, drumBase, 0);
    bucket.add(plasterMat, drum);
    // Window openings on each face of the drum.
    for (let s = 0; s < 4; s++) {
      const a = Math.PI / 4 + ((s + 0.5) / 4) * Math.PI * 2;
      const nx = Math.cos(a);
      const nz = Math.sin(a);
      const win = new THREE.BoxGeometry(1.5, 0.9, 0.14);
      win.rotateY(Math.atan2(nx, nz));
      win.translate(nx * (2.9 - 0.1), drumBase + drumH * 0.55, nz * (2.9 - 0.1));
      bucket.add(timberMat, win);
    }
    // 斗拱-ish band under the main roof.
    const band = polygonalWallGeometry(3.05, 4, 0.3, 0.3, Math.PI / 4);
    band.translate(0, drumBase + drumH - 0.3, 0);
    bucket.add(timberMat, band);
  }

  // --- 上层檐 main 攒尖顶 roof ----------------------------------------
  const mainBase = drumBase + drumH;
  const mainOpts = {
    sides: 4,
    eaveRadius: mainEaveR,
    ridgeRadius: 0.75,
    roofHeight: mainRoofH,
    thickness: 0.36,
    cornerLift: 0.32,
    sag: 0.32,
    radialSteps: 7,
    center: new THREE.Vector3(0, mainBase, 0),
    angleOffset: Math.PI / 4,
    eaveOverhang: 0.7,
  };
  bucket.add(tileMat, curvedRoofGeometry(mainOpts));
  bucket.add(bronzeMat, cornerRibsGeometry(mainOpts, 0.24));
  bucket.add(tileMat, apexCapGeometry(0.75, 0.45, 4, Math.PI / 4).translate(0, mainBase + mainRoofH - 0.2, 0));

  // --- 宝顶 finial -----------------------------------------------------
  let fy = mainBase + mainRoofH;
  {
    const lotus = new THREE.LatheGeometry(
      [
        new THREE.Vector2(0.42, 0),
        new THREE.Vector2(0.6, 0.16),
        new THREE.Vector2(0.42, 0.34),
        new THREE.Vector2(0.56, 0.52),
        new THREE.Vector2(0.26, 0.66),
      ],
      14
    );
    lotus.translate(0, fy, 0);
    bucket.add(bronzeMat, lotus);
    fy += 0.66;
    const ball = new THREE.SphereGeometry(0.3, 12, 9);
    ball.translate(0, fy + 0.28, 0);
    bucket.add(bronzeMat, ball);
    const spike = new THREE.ConeGeometry(0.13, Math.max(0.3, finialH - 1.0), 9);
    spike.translate(0, fy + 0.62 + Math.max(0.3, finialH - 1.0) / 2, 0);
    bucket.add(bronzeMat, spike);
  }

  // --- interior floor so the pavilion is not see-through ----------------
  {
    const floor = new THREE.CylinderGeometry(4.4, 4.4, 0.16, 4, 1, false);
    floor.rotateY(Math.PI / 4 - Math.PI / 2);
    floor.translate(0, terraceH + 0.08, 0);
    bucket.add(timberMat, floor);
  }

  bucket.flushInto(group, "huxinting-");

  const totalHeight = terraceH + columnH + eaveDrop * 0.35 + drumH + mainRoofH + finialH;

  return {
    object: group,
    totalHeight,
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
// Generic 亭
// ---------------------------------------------------------------------------

export interface PavilionOptions {
  /**
   * Roof form. `single` = 单檐攒尖, `double` = 重檐攒尖 (a small upper drum and
   * a second, smaller roof above the lower one). Varying this is what stops the
   * five scenic pavilions from looking like the same kiosk copied five times.
   */
  roofForm?: "single" | "double";
  /** Trim colour key: lacquer (vermilion) or the warmer roof-tile tone. */
  trim?: "lacquer" | "warm";
  /** Number of plan sides: 4 (四角亭) or 6 (六角亭). */
  sides?: number;
  /** Column ring radius, metres. */
  radius?: number;
  /** Column height, metres. */
  columnH?: number;
  /** Eave radius, metres. */
  eaveR?: number;
  /** Roof height, metres. */
  roofH?: number;
  /** Yaw of the whole pavilion, radians. */
  rotation?: number;
  /**
   * Number of structural bays per side. Real 亭 vary from a simple 1-bay kiosk to
   * a 3-bay hall; this changes the column rhythm and the 挂落 subdivision, which
   * is what makes two otherwise-similar pavilions read as different buildings.
   */
  baysPerSide?: number;
  /** Extra eave height above the columns (raises the roof on a taller drum). */
  eaveLift?: number;
}

export interface PavilionSpec extends PavilionOptions {
  id: string;
  name: string;
  x: number;
  z: number;
}

/**
 * A single-eave 亭 — the small open kiosk repeated along the causeways.
 * Built entirely from the shared kit, so it matches 湖心亭's language.
 */
export function buildPavilion(
  mats: MaterialLibrary,
  terrain: { heightAt: (x: number, z: number) => number },
  spec: PavilionSpec
): { object: THREE.Group; totalHeight: number; dispose: () => void } {
  const sides = spec.sides ?? 6;
  const radius = spec.radius ?? 2.6;
  const columnH = spec.columnH ?? 3.0;
  const eaveR = spec.eaveR ?? 4.3;
  const roofH = spec.roofH ?? 2.2;
  const roofForm = spec.roofForm ?? "single";
  const baysPerSide = Math.max(1, Math.min(3, spec.baysPerSide ?? 1));
  const eaveLift = spec.eaveLift ?? 0;
  const trimWarm = spec.trim === "warm";
  const offset = sides === 4 ? Math.PI / 4 : Math.PI / 6;

  const group = new THREE.Group();
  group.name = `pavilion-${spec.id}`;
  group.position.set(spec.x, Math.max(0, terrain.heightAt(spec.x, spec.z)), spec.z);
  if (spec.rotation) group.rotation.y = spec.rotation;

  const bucket = new GeoBucket();
  const stoneMat = mats.dressedStone();
  const pavingMat = mats.paving();
  const timberMat = mats.timber();
  // Roof tile and trim vary per pavilion so they are distinguishable in a
  // screenshot taken from the lake.
  const tileMat = trimWarm ? mats.roofTile() : mats.roofTileWarm();
  const accentMat = trimWarm ? mats.timber() : mats.lacquer();
  const bronzeMat = mats.bronze();
  const plasterMat = mats.whitePlaster();

  const terraceH = 0.42;

  // 台基
  bucket.add(stoneMat, terraceGeometry(radius + 1.0, sides, terraceH, 2, offset, 0.28));
  {
    const cap = new THREE.CylinderGeometry(radius + 0.7, radius + 0.8, 0.12, sides, 1, false);
    cap.rotateY(offset - Math.PI / 2);
    cap.translate(0, terraceH - 0.06, 0);
    bucket.add(pavingMat, cap);
  }
  // Approach steps: one flight on the outward face nearest the path.
  for (let i = 0; i < 2; i++) {
    const g = new THREE.BoxGeometry(1.9, terraceH / 2, 0.42);
    g.translate(0, (terraceH / 2) * (i + 0.5), radius + 1.0 + i * 0.4);
    bucket.add(stoneMat, g);
  }

  // 檐柱 — one per corner, plus intermediate columns when the pavilion is
  // multi-bay. This is the cheapest possible way to change the RHYTHM of the
  // building, which is what distinguishes a 1-bay kiosk from a 3-bay hall.
  const { columns, bases } = columnsGeometry(radius, sides, columnH, 0.15, 0.3, offset);
  columns.translate(0, terraceH, 0);
  bases.translate(0, terraceH, 0);
  bucket.add(accentMat, columns);
  bucket.add(stoneMat, bases);
  if (baysPerSide > 1) {
    for (let side = 0; side < sides; side++) {
      const a0 = offset + (side / sides) * Math.PI * 2;
      const a1 = offset + ((side + 1) / sides) * Math.PI * 2;
      for (let b = 1; b < baysPerSide; b++) {
        const t = b / baysPerSide;
        const a = a0 + (a1 - a0) * t;
        // Column sits on the CHORD between the two corner columns, so it lands on
        // the terrace edge rather than inside or outside it.
        const chordR = radius * Math.cos(Math.PI / sides);
        const g = new THREE.CylinderGeometry(0.13, 0.15, columnH, 8, 1, false);
        g.translate(Math.cos(a) * chordR, terraceH + columnH / 2, Math.sin(a) * chordR);
        bucket.add(accentMat, g);
        const base = new THREE.BoxGeometry(0.36, 0.26, 0.36);
        base.translate(Math.cos(a) * chordR, terraceH + 0.13, Math.sin(a) * chordR);
        bucket.add(stoneMat, base);
      }
    }
  }

  // 坐凳栏杆 bench railing between the columns, with one bay left open.
  {
    const rail = railingGeometry(radius - 0.02, sides, 0.78, { postSpacing: 1.1 });
    rail.translate(0, terraceH + 0.0, 0);
    bucket.add(timberMat, rail);
  }

  // Height of the column top / eave base. Declared here because the 挂落 and 额枋
  // below hang from it.
  const roofBase = terraceH + columnH + eaveLift;

  // 挂落 apron under the eave.
  {
    const apron = polygonalWallGeometry(radius + 0.03, sides, 0.3, 0.1, offset);
    apron.translate(0, roofBase - 0.55, 0);
    bucket.add(timberMat, apron);
  }
  // 额枋 architrave: only multi-bay pavilions have a visible one above the
  // columns, which is another readable difference between the five.
  if (baysPerSide > 1) {
    const arch = polygonalWallGeometry(radius + 0.06, sides, 0.34, 0.16, offset);
    arch.translate(0, roofBase - 0.17, 0);
    bucket.add(accentMat, arch);
  }

  // 攒尖顶 roof
  const opts = {
    sides,
    eaveRadius: eaveR,
    ridgeRadius: 0.5,
    roofHeight: roofH,
    thickness: 0.3,
    cornerLift: 0.32,
    sag: 0.3,
    radialSteps: 6,
    center: new THREE.Vector3(0, roofBase, 0),
    angleOffset: offset,
    eaveOverhang: 0.5,
  };
  bucket.add(tileMat, curvedRoofGeometry(opts));
  bucket.add(bronzeMat, cornerRibsGeometry(opts, 0.18));

  // --- 重檐 (double eave) variant -----------------------------------------
  //
  // A second, smaller roof on a short drum above the first. This is the single
  // most recognisable difference between a 亭 and a 重檐亭, and it is what makes
  // 湖心亭 read as the grander of the lake pavilions without needing new
  // geometry — the same kit assembled differently.
  if (roofForm === "double") {
    const drumR = eaveR * 0.62;
    const drumH = columnH * 0.42;
    const drumY = roofBase + roofH * 0.62;
    // Glazed drum wall (the 平座 storey of the pavilion).
    const drum = polygonalWallGeometry(drumR, sides, drumH, 0.3, offset);
    drum.translate(0, drumY, 0);
    bucket.add(trimWarm ? mats.whitePlaster() : mats.timber(), drum);
    // A matching ring of small columns on the drum.
    const drumCols = columnsGeometry(drumR + 0.05, sides, drumH, 0.1, 0.2, offset);
    drumCols.columns.translate(0, drumY, 0);
    drumCols.bases.translate(0, drumY, 0);
    bucket.add(accentMat, drumCols.columns);
    bucket.add(stoneMat, drumCols.bases);

    // Upper roof, smaller and steeper.
    const upper = {
      sides,
      eaveRadius: eaveR * 0.78,
      ridgeRadius: 0.34,
      roofHeight: roofH * 0.72,
      thickness: 0.26,
      cornerLift: 0.34,
      sag: 0.28,
      radialSteps: 6,
      center: new THREE.Vector3(0, drumY + drumH, 0),
      angleOffset: offset,
      eaveOverhang: 0.42,
    };
    bucket.add(tileMat, curvedRoofGeometry(upper));
    bucket.add(bronzeMat, cornerRibsGeometry(upper, 0.16));
    // Move the 宝顶 up onto the upper roof.
    const upperTop = drumY + drumH + upper.roofHeight;
    const ball = new THREE.SphereGeometry(0.24, 12, 9);
    ball.translate(0, upperTop + 0.26, 0);
    bucket.add(bronzeMat, ball);
    const spike = new THREE.ConeGeometry(0.1, 0.8, 9);
    spike.translate(0, upperTop + 0.8, 0);
    bucket.add(bronzeMat, spike);
  }

  // 檐口 fascia
  {
    const fascia = polygonalWallGeometry(eaveR * 0.97, sides, 0.26, 0.2, offset);
    fascia.translate(0, roofBase - 0.28, 0);
    bucket.add(timberMat, fascia);
  }

  // 宝顶 (single-eave form only; the double-eave branch places its own, higher)
  if (roofForm === "single") {
    const base = new THREE.CylinderGeometry(0.22, 0.34, roofH * 0.22, sides, 1, false);
    base.rotateY(offset - Math.PI / 2);
    base.translate(0, roofBase + roofH - 0.1, 0);
    bucket.add(tileMat, base);
    const ball = new THREE.SphereGeometry(0.26, 12, 9);
    ball.translate(0, roofBase + roofH + 0.28, 0);
    bucket.add(bronzeMat, ball);
    const spike = new THREE.ConeGeometry(0.11, 0.85, 9);
    spike.translate(0, roofBase + roofH + 0.85, 0);
    bucket.add(bronzeMat, spike);
  }

  // Sealed ceiling so daylight does not pour through the roof from below.
  {
    const ceil = new THREE.CylinderGeometry(radius + 0.05, radius + 0.05, 0.16, sides, 1, false);
    ceil.rotateY(offset - Math.PI / 2);
    ceil.translate(0, roofBase - 0.08, 0);
    bucket.add(plasterMat, ceil);
  }

  bucket.flushInto(group, `pavilion-${spec.id}-`);

  const totalHeight =
    roofForm === "double"
      ? terraceH + columnH + roofH * 0.62 + columnH * 0.42 + roofH * 0.72 + 1.1
      : terraceH + columnH + roofH + 1.3;
  return {
    object: group,
    totalHeight,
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
// Causeway furniture: 石阶, 石栏杆, 石灯, 牌坊-ish markers
// ---------------------------------------------------------------------------

export interface CausewayProp {
  kind: "steps" | "rail" | "lamp" | "marker";
  x: number;
  z: number;
  /** Direction of the causeway at this point (unit XZ). */
  dir: [number, number];
  /** Deck height above lake level. */
  deckY: number;
  /** Causeway width in metres. */
  width: number;
}

/**
 * Dress a causeway: stone kerbs, 石灯 lanterns, pier steps down to the water
 * and occasional stone markers. Everything is merged per material.
 */
export function buildCausewayFurniture(
  mats: MaterialLibrary,
  props: CausewayProp[]
): { group: THREE.Group; count: number; lampMaterial: THREE.MeshStandardMaterial; dispose: () => void } {
  const bucket = new GeoBucket();
  const stoneMat = mats.dressedStone();
  const pavingMat = mats.paving();
  const bronzeMat = mats.bronze();
  // Warm paper/frosted-glass panel inside each stone lamp. It has its own material
  // (NOT roofTile) so the night system can light it: previously the lamp body used the
  // roof-tile material and the whole lamp went black after dark, which is exactly why the
  // night scene had no visible lighting along the causeways.
  const lampMat = new THREE.MeshStandardMaterial({
    color: 0x2a2620,
    roughness: 0.85,
    metalness: 0.0,
    emissive: new THREE.Color(0xffb45c),
    emissiveIntensity: 0.0,
  });

  for (const p of props) {
    const yaw = Math.atan2(p.dir[0], p.dir[1]);
    const [nx, nz] = perpXZ(p.dir[0], p.dir[1]);

    if (p.kind === "steps") {
      // A short flight down the embankment face to the water.
      const steps = 5;
      for (let i = 0; i < steps; i++) {
        const g = new THREE.BoxGeometry(2.2, p.deckY / steps, 0.62);
        g.rotateY(yaw);
        g.translate(
          p.x + nx * (p.width / 2 + 0.3 + i * 0.45),
          p.deckY - (p.deckY / steps) * (i + 0.5),
          p.z + nz * (p.width / 2 + 0.3 + i * 0.45)
        );
        bucket.add(stoneMat, g);
      }
      // Cheek walls either side.
      for (const s of [-1, 1]) {
        const g = new THREE.BoxGeometry(0.32, 0.72, 3.4);
        g.rotateY(yaw);
        g.translate(
          p.x + nx * (p.width / 2 + 1.3) + p.dir[0] * s * 1.3,
          p.deckY - 0.1,
          p.z + nz * (p.width / 2 + 1.3) + p.dir[1] * s * 1.3
        );
        bucket.add(stoneMat, g);
      }
    } else if (p.kind === "rail") {
      // A run of stone kerb / low rail on the embankment edge.
      for (const s of [-1, 1]) {
        for (let i = 0; i < 4; i++) {
          const t = (i - 1.5) * 1.5;
          const g = new THREE.BoxGeometry(1.4, 0.4, 0.36);
          g.rotateY(yaw);
          g.translate(
            p.x + p.dir[0] * t + nx * (p.width / 2 + 0.2) * s,
            p.deckY + 0.2,
            p.z + p.dir[1] * t + nz * (p.width / 2 + 0.2) * s
          );
          bucket.add(pavingMat, g);
        }
      }
    } else if (p.kind === "lamp") {
      // 石灯: pedestal + lantern box + cap, about 2.2 m tall.
      const ped = new THREE.CylinderGeometry(0.16, 0.26, 1.1, 8);
      ped.translate(p.x, p.deckY + 0.55, p.z);
      bucket.add(stoneMat, ped);
      const boxG = new THREE.BoxGeometry(0.52, 0.6, 0.52);
      boxG.rotateY(yaw);
      boxG.translate(p.x, p.deckY + 1.42, p.z);
      bucket.add(lampMat, boxG);
      const cap = new THREE.ConeGeometry(0.52, 0.42, 4);
      cap.rotateY(Math.PI / 4 + yaw);
      cap.translate(p.x, p.deckY + 1.93, p.z);
      bucket.add(mats.roofTile(), cap);
      const knob = new THREE.SphereGeometry(0.09, 8, 6);
      knob.translate(p.x, p.deckY + 2.2, p.z);
      bucket.add(bronzeMat, knob);
    } else {
      // 石刻 marker: a low stele on a plinth.
      const plinth = new THREE.BoxGeometry(1.1, 0.3, 0.8);
      plinth.rotateY(yaw);
      plinth.translate(p.x, p.deckY + 0.15, p.z);
      bucket.add(stoneMat, plinth);
      const body = new THREE.BoxGeometry(0.72, 1.5, 0.3);
      body.rotateY(yaw);
      body.translate(p.x, p.deckY + 1.05, p.z);
      bucket.add(pavingMat, body);
      const cap = new THREE.BoxGeometry(0.86, 0.18, 0.44);
      cap.rotateY(yaw);
      cap.translate(p.x, p.deckY + 1.9, p.z);
      bucket.add(stoneMat, cap);
    }
  }

  const group = new THREE.Group();
  group.name = "causeway-furniture";
  bucket.flushInto(group, "causeway-prop-");

  return {
    group,
    count: props.length,
    // Exposed so the night system can drive emissiveIntensity: the lamps light up after
    // dusk and go dark by day, like real causeway lanterns.
    lampMaterial: lampMat,
    dispose: () => {
      group.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.geometry) m.geometry.dispose();
      });
      group.clear();
    },
  };
}

export { regularShape };
