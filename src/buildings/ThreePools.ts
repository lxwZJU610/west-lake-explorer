/**
 * 三潭印月石塔 — the Three Pools Mirroring the Moon stone pagodas.
 *
 * Reality check
 * -------------
 * Three stone lantern-pagodas stand in the water south of 小瀛洲 island. Each
 * is about 2.5 m tall and consists of, bottom to top:
 *
 *   石座   stone base         0.42 m  — a wide octagonal/round plinth
 *   塔身   bulbous body       1.05 m  — the SPHERICAL lantern drum with the
 *                                        five circular openings (15 holes in all)
 *   塔檐   small roof          0.30 m  — a short overhanging cap
 *   宝顶   pointed finial      0.73 m  — a short spire / 葫芦 top
 *   ------------------------------------
 *   total                      2.50 m
 *
 * The five round openings pierce the bulb so that, lit from inside on mid-
 * autumn night, each tower shows five moons — which is the whole point of the
 * 「天上月一轮，湖中影成三」 illusion. This module models the openings as real
 * recessed apertures in the bulb shell (a hole ring of darker stone plus an
 * inner glow-less cavity), so the silhouette reads as a lantern, not a ball.
 *
 * Spacing: the three towers form an equilateral triangle with 62 m sides
 * (documented spacing), centred on the 三潭印月 anchor and oriented so one
 * tower lies to the east, matching the view from the island.
 */
import * as THREE from "three";
import { MaterialLibrary } from "../materials/MaterialLibrary";
import {
  GeoBucket,
  curvedRoofGeometry,
  geometryFromPositions,
  makeMesh,
  mergeAll,
  polygonalWallGeometry,
  terraceGeometry,
} from "./arch";

/** Documented height of each stone pagoda, metres. */
export const SANTAN_TOWER_HEIGHT = 2.5;
/** Documented spacing between neighbouring towers, metres. */
export const SANTAN_SPACING = 62;

const BASE_HEIGHT = 0.42;
const BODY_HEIGHT = 1.05;
const ROOF_HEIGHT = 0.3;
const FINIAL_HEIGHT = SANTAN_TOWER_HEIGHT - BASE_HEIGHT - BODY_HEIGHT - ROOF_HEIGHT;

const BULB_RADIUS = 0.52;
/** Five circular openings per tower, evenly spaced around the bulb. */
const OPENINGS_PER_TOWER = 5;

export interface SantanResult {
  object: THREE.Group;
  /** Tower centres in scene metres. */
  positions: { x: number; z: number }[];
  totalHeight: number;
  /**
   * Set the candle glow: `intensity` drives the point lights, `paper` the emissive
   * of the aperture membranes. 0/0 = unlit daytime paper; ~2.2/1.6 = a lit candle
   * at night (三潭印月 中秋夜).
   */
  setGlow: (lightIntensity: number, paperIntensity: number) => void;
  dispose: () => void;
}

/**
 * A single stone lantern pagoda, built in local space with its base at Y = 0.
 * `tint` is unused for material choice (materials stay shared) — it is only
 * used to vary the stone's bump-free details slightly between towers.
 */
function buildTower(
  mats: MaterialLibrary,
  candleLights: THREE.PointLight[]
): { group: THREE.Group; dispose: () => void } {
  const group = new THREE.Group();
  const bucket = new GeoBucket();
  const stoneMat = mats.dressedStone();
  const baseMat = mats.stone();

  // -------------------------------------------------------------------------
  // 石座 — the stone base: a wide octagonal foot on a low footing
  // -------------------------------------------------------------------------
  bucket.add(baseMat, terraceGeometry(0.46, 8, BASE_HEIGHT * 0.5, 2, Math.PI / 8, 0.1));
  {
    // Waisted pedestal (须弥座 style) carrying the bulb.
    const foot = new THREE.CylinderGeometry(0.34, 0.42, BASE_HEIGHT * 0.5, 10, 1, false);
    foot.translate(0, BASE_HEIGHT * 0.75, 0);
    bucket.add(stoneMat, foot);
    // A small drip lip under the bulb.
    const lip = new THREE.CylinderGeometry(0.4, 0.3, 0.08, 12, 1, false);
    lip.translate(0, BASE_HEIGHT - 0.04, 0);
    bucket.add(stoneMat, lip);
  }

  // -------------------------------------------------------------------------
  // 塔身 — the spherical bulb with FIVE circular openings
  // -------------------------------------------------------------------------
  const bodyY = BASE_HEIGHT;
  // Slightly oblate sphere: the lantern body is a little squashed, which is
  // what makes the real silhouette read as a lantern rather than a ball.
  const bulb = new THREE.SphereGeometry(BULB_RADIUS, 22, 16);
  bulb.scale(1, BODY_HEIGHT / (BULB_RADIUS * 2), 1);
  bulb.translate(0, bodyY + BODY_HEIGHT / 2, 0);
  bucket.add(stoneMat, bulb);

  // --- the five openings ---
  // Each opening is modelled as a recessed ring: a thin torus of the bulb
  // surface pushed inward plus a dark cavity face. Real geometry, so the
  // openings read in silhouette and at close range alike.
  const cavGeos: THREE.BufferGeometry[] = [];
  const paperGeos: THREE.BufferGeometry[] = [];
  const openRadius = 0.135;
  for (let i = 0; i < OPENINGS_PER_TOWER; i++) {
    const a = -Math.PI / 2 + (i / OPENINGS_PER_TOWER) * Math.PI * 2;
    const ey = bodyY + BODY_HEIGHT * 0.52;
    const nx = Math.cos(a);
    const nz = Math.sin(a);
    // Aperture mouth: a tunnel punched THROUGH the shell wall, deeper than the
    // wall itself (0.22 -> 0.34) so the opening has a visible reveal.
    const mouthDepth = 0.34;
    const mouth = new THREE.CylinderGeometry(openRadius, openRadius, mouthDepth, 14, 1, true);
    mouth.rotateX(Math.PI / 2);
    mouth.rotateY(-a + Math.PI / 2);
    mouth.translate(
      nx * (BULB_RADIUS - mouthDepth * 0.35),
      ey,
      nz * (BULB_RADIUS - mouthDepth * 0.35)
    );
    bucket.add(mats.stone(), mouth);

    // Raised rim ring around the opening (石雕 ring), typical of the real塔.
    const rim = new THREE.TorusGeometry(openRadius + 0.028, 0.028, 5, 14);
    rim.rotateY(-a + Math.PI / 2);
    rim.translate(nx * (BULB_RADIUS - 0.03), ey, nz * (BULB_RADIUS - 0.03));
    bucket.add(stoneMat, rim);

    // Inner cavity: a shallow dark cup behind the tunnel, NOT a flat decal at the
    // shell surface. Placing it a third of the way into the bulb means the eye
    // sees a rim, then a shadowed recess — which is what makes these read as
    // holes rather than as painted circles.
    //
    // It is also the correct physical model of the real 三潭印月 lanterns: the
    // candle sits inside and its light leaves through the five apertures.
    const cupDepth = 0.26;
    const cup = new THREE.CylinderGeometry(
      openRadius * 0.92,
      openRadius * 0.72,
      cupDepth,
      12,
      1,
      false
    );
    cup.rotateX(Math.PI / 2);
    cup.rotateY(-a + Math.PI / 2);
    cup.translate(
      nx * (BULB_RADIUS - mouthDepth * 0.35 - cupDepth * 0.5),
      ey,
      nz * (BULB_RADIUS - mouthDepth * 0.35 - cupDepth * 0.5)
    );
    cavGeos.push(cup);

    // Paper membrane over the aperture (孔口蒙纸). A thin disc at the mouth, lit
    // from inside: by day it is just pale paper, at night the candle makes it
    // glow. `lanternPaper` owns the emissive so the atmosphere preset can drive
    // it without rebuilding geometry.
    const paper = new THREE.CircleGeometry(openRadius * 0.94, 14);
    paper.rotateY(-a + Math.PI / 2);
    paper.translate(
      nx * (BULB_RADIUS - mouthDepth * 0.35 - 0.02),
      ey,
      nz * (BULB_RADIUS - mouthDepth * 0.35 - 0.02)
    );
    paperGeos.push(paper);
  }

  // A top collar where the bulb meets the roof.
  const collar = new THREE.CylinderGeometry(0.2, 0.28, 0.1, 12, 1, false);
  collar.translate(0, bodyY + BODY_HEIGHT - 0.02, 0);
  bucket.add(stoneMat, collar);

  // -------------------------------------------------------------------------
  // 塔檐 — the short overhanging roof cap
  // -------------------------------------------------------------------------
  const roofY = bodyY + BODY_HEIGHT + 0.06;
  const roofOpts = {
    sides: 8,
    eaveRadius: 0.44,
    ridgeRadius: 0.11,
    roofHeight: ROOF_HEIGHT,
    thickness: 0.08,
    cornerLift: 0.3,
    sag: 0.24,
    radialSteps: 5,
    center: new THREE.Vector3(0, roofY, 0),
    eaveOverhang: 0.06,
  };
  bucket.add(mats.roofTile(), curvedRoofGeometry(roofOpts));

  // -------------------------------------------------------------------------
  // 宝顶 — pointed finial (a small 葫芦/spire)
  // -------------------------------------------------------------------------
  let fy = roofY + ROOF_HEIGHT * 0.55;
  const ball = new THREE.SphereGeometry(0.1, 10, 8);
  ball.translate(0, fy + 0.06, 0);
  bucket.add(stoneMat, ball);
  fy += 0.12;
  const spikeH = Math.max(0.18, FINIAL_HEIGHT - 0.2);
  const spike = new THREE.ConeGeometry(0.085, spikeH, 10);
  spike.translate(0, fy + spikeH / 2, 0);
  bucket.add(stoneMat, spike);

  bucket.flushInto(group, "santan-tower-");

  // Cavity plates as one dark mesh (they sit just inside the shell).
  if (cavGeos.length) {
    const mergedCav = mergeAll(cavGeos);
    const cavMesh = makeMesh(mergedCav, mats.timber(true));
    cavMesh.name = "santan-openings";
    // Openings should read as dark holes, not solid plugs: disable depth
    // sorting surprises by keeping them fully opaque and slightly recessed.
    cavMesh.castShadow = false;
    group.add(cavMesh);
    for (const g of cavGeos) if (g !== mergedCav) g.dispose();
  }

  // Paper membranes: one merged mesh per tower so the emissive material is a
  // single draw call.
  if (paperGeos.length) {
    const mergedPaper = mergeAll(paperGeos);
    const paperMesh = makeMesh(mergedPaper, mats.lanternPaper());
    paperMesh.name = "santan-paper";
    paperMesh.castShadow = false;
    paperMesh.receiveShadow = false;
    group.add(paperMesh);
    for (const g of paperGeos) if (g !== mergedPaper) g.dispose();
  }

  // The candle itself. A real point light per tower would be 3 lights, which is
  // affordable, but its purpose is only to make the paper and the surrounding
  // stone read as lit from within — so the range is deliberately tiny (2.5 m) and
  // the decay steep. Intensity is animated by the atmosphere preset.
  {
    const candle = new THREE.PointLight(0xffb057, 0, 2.6, 2.0);
    candle.position.set(0, bodyY + BODY_HEIGHT * 0.52, 0);
    candle.name = "santan-candle";
    candle.castShadow = false;
    group.add(candle);
    candleLights.push(candle);
  }

  // A small submerged plinth skirt so the tower looks founded in the lake bed
  // rather than floating on the water surface.
  {
    const skirt = new THREE.CylinderGeometry(0.62, 0.72, 0.9, 10, 1, false);
    skirt.translate(0, -0.44, 0);
    const mesh = makeMesh(skirt, mats.rock());
    mesh.name = "santan-footing";
    group.add(mesh);
  }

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

export interface SantanOptions {
  /** Triangle side length between towers, metres. */
  spacing?: number;
  /** Rotation of the triangle, radians (0 puts a tower due east). */
  rotation?: number;
}

/**
 * Build all three towers in their documented triangular arrangement.
 *
 * `center` is the 三潭印月 anchor. The towers stand in open water, so each is
 * placed at water level (Y = 0) — never on `terrain.heightAt`, which returns
 * the lake bed below the surface for a water position.
 */
export function buildThreePools(
  mats: MaterialLibrary,
  center: { x: number; z: number },
  opts: SantanOptions = {}
): SantanResult {
  const spacing = opts.spacing ?? SANTAN_SPACING;
  const rotation = opts.rotation ?? 0;
  // Circumradius of an equilateral triangle with the given side length.
  const circum = spacing / Math.sqrt(3);

  const group = new THREE.Group();
  group.name = "santan-towers";
  group.userData.poiId = "santanyinyue";

  const positions: { x: number; z: number }[] = [];
  /** One candle per tower, so the atmosphere preset can light them all. */
  const candleLights: THREE.PointLight[] = [];
  const parts: { group: THREE.Group; dispose: () => void }[] = [];

  for (let i = 0; i < 3; i++) {
    const a = rotation + (i / 3) * Math.PI * 2;
    const x = center.x + Math.cos(a) * circum;
    const z = center.z + Math.sin(a) * circum;
    positions.push({ x, z });

    const tower = buildTower(mats, candleLights);
    tower.group.position.set(x, 0, z);
    // Each tower faces slightly differently, as the real ones do.
    tower.group.rotation.y = a * 0.35;
    group.add(tower.group);
    parts.push(tower);
  }

  return {
    object: group,
    positions,
    totalHeight: SANTAN_TOWER_HEIGHT,
    setGlow: (lightIntensity: number, paperIntensity: number) => {
      for (const l of candleLights) l.intensity = lightIntensity;
      mats.setLanternGlow(paperIntensity);
    },
    dispose: () => {
      for (const p of parts) p.dispose();
      group.clear();
    },
  };
}

/** Exposed for tests / reporting: the triangle's circumradius. */
export function santanCircumradius(spacing = SANTAN_SPACING): number {
  return spacing / Math.sqrt(3);
}

export { polygonalWallGeometry, geometryFromPositions };
