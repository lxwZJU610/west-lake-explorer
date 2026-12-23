/**
 * 保俶�?�?Baochu Pagoda (宝石�? north shore of West Lake).
 *
 * Reality check
 * -------------
 * The tower is a solid-brick, octagonal, seven-storey 密檐式塔, rebuilt in
 * 1933, published height ~45.3 m. Its defining trait �?and the reason it is
 * the northern bookend of the West Lake skyline �?is that it is SLENDER and
 * strongly tapered, with narrow 密檐 (tight, closely spaced eaves) rather than
 * Leifeng's deep roofed storeys. The local saying is 「雷峰如老衲，保俶如美人�? * (Leifeng like an old monk, Baochu like a beauty).
 *
 *   tapered brick plinth     2.4 m
 *   7 storeys @ 4.7 m       32.9 m   (32.9 m of tight eaves, no balconies)
 *   apex + 塔刹             10.0 m
 *   ----------------------------------
 *   total                   45.3 m  (BAOCHU_TOTAL_HEIGHT)
 *
 * Modelling notes
 * ---------------
 * - Radii sweep from 4.4 m at the foot to 2.35 m at the top: a much stronger
 *   taper ratio than Leifeng, which delivers the "美人" read at distance.
 * - No 平座 balconies: each storey is just a short brick drum with a thin
 *   eave, exactly the 密檐 silhouette.
 * - Built in `darkBrick`/`stone` so it reads as brick, not painted timber.
 */
import * as THREE from "three";
import { landmarkSurface } from "../vegetation/placement";
import { MaterialLibrary } from "../materials/MaterialLibrary";
import {
  GeoBucket,
  cornerRibsGeometry,
  curvedRoofGeometry,
  makeMesh,
  mergeAll,
  octagonPoint,
  polygonalWallGeometry,
  terraceGeometry,
} from "./arch";

/** Published height of the 1933 reconstruction, metres. */
export const BAOCHU_TOTAL_HEIGHT = 45.3;

const STOREYS = 7;
const BASE_RADIUS = 4.4;
const TOP_RADIUS = 2.35;

const BASE_HEIGHT = 2.4;
const STOREY_STRIDE = 4.7;
/** Tight 密檐: each eave is a shallow, closely-spaced tile skirt. */
const EAVE_HEIGHT = 1.05;
const EAVE_THICKNESS = 0.34;

const ROOF_BASE_HEIGHT = BASE_HEIGHT + STOREYS * STOREY_STRIDE;
const APEX_ROOF_HEIGHT = 3.4;
const FINIAL_HEIGHT = BAOCHU_TOTAL_HEIGHT - ROOF_BASE_HEIGHT - APEX_ROOF_HEIGHT;

/** Strongly tapered (slightly concave) profile. */
function radiusAt(i: number): number {
  const t = i / (STOREYS - 1);
  // Concave taper: drops quickly near the base, then flattens.
  return BASE_RADIUS - (BASE_RADIUS - TOP_RADIUS) * Math.pow(t, 0.85);
}

export interface BaochuResult {
  object: THREE.Group;
  totalHeight: number;
  dispose: () => void;
}

export function buildBaochuPagoda(
  mats: MaterialLibrary,
  terrain: { group?: THREE.Group; heightAt: (x: number, z: number) => number },
  position: { x: number; z: number }
): BaochuResult {
  const root = new THREE.Group();
  root.name = "baochu-pagoda";
  root.userData.poiId = "baochuta";

  const rendered = terrain.group && landmarkSurface(terrain.group);
  const surface = (x: number, z: number) => {
    const y = rendered?.(x, z) ?? NaN;
    return Number.isFinite(y) ? y : terrain.heightAt(x, z);
  };
  const groundY = surface(position.x, position.z);
  root.position.set(position.x, groundY, position.z);

  const bucket = new GeoBucket();
  const brickMat = mats.darkBrick();
  const stoneMat = mats.dressedStone();
  const tileMat = mats.roofTile();
  const plasterMat = mats.whitePlaster();
  const bronzeMat = mats.bronze();

  // -------------------------------------------------------------------------
  // 1. Rock-footed terrace on the 宝石�?outcrop
  // -------------------------------------------------------------------------
  const bedrock = mats.rock();
  // Carry the octagonal terrace down into the sloping rock on each side.
  const footing = new THREE.CylinderGeometry(9.91, 13.2, 1, 8, 3, true);
  footing.rotateY(Math.PI / 8 - Math.PI / 2);
  const rock = footing.attributes.position;
  for (let i = 0; i < rock.count; i++) {
    const t = 0.5 - rock.getY(i);
    const x = rock.getX(i), z = rock.getZ(i);
    const h = surface(position.x + x, position.z + z);
    const scale = 1 + t * (0.1 + 0.09 * Math.sin(x + 0.76 * z));
    rock.setXYZ(i, x * scale, 0.04 + t * Math.min(-4, h - groundY - 3), z * scale);
  }
  footing.computeVertexNormals();
  bucket.add(bedrock, footing);
  bucket.add(bedrock, terraceGeometry(BASE_RADIUS + 5.2, 8, 1.5, 2, Math.PI / 8, 0.9));
  bucket.add(stoneMat, terraceGeometry(BASE_RADIUS + 2.6, 8, BASE_HEIGHT, 3, Math.PI / 8, 0.55));
  // Low enclosure wall around the terrace �?the pagoda stands in a small yard.
  {
    const wall = polygonalWallGeometry(BASE_RADIUS + 4.6, 8, 1.05, 0.34);
    wall.translate(0, 1.5, 0);
    bucket.add(stoneMat, wall);
    for (let i = 0; i < 8; i++) {
      const a = Math.PI / 8 + (i / 8) * Math.PI * 2;
      const px = Math.cos(a) * (BASE_RADIUS + 4.6);
      const pz = Math.sin(a) * (BASE_RADIUS + 4.6);
      const post = new THREE.BoxGeometry(0.52, 2.1, 0.52);
      post.rotateY(a);
      post.translate(px, 2.55, pz);
      bucket.add(stoneMat, post);
    }
  }

  // -------------------------------------------------------------------------
  // 2. The seven tight storeys
  // -------------------------------------------------------------------------
  let y = BASE_HEIGHT;

  for (let s = 0; s < STOREYS; s++) {
    const r = radiusAt(s);
    const bodyH = STOREY_STRIDE - EAVE_HEIGHT;

    // Brick drum.
    const drum = polygonalWallGeometry(r, 8, bodyH, 0.42);
    drum.translate(0, y, 0);
    bucket.add(brickMat, drum);

    // One narrow arched niche per face �?solid towers have no real openings.
    for (let f = 0; f < 8; f++) {
      const a = Math.PI / 8 + ((f + 0.5) / 8) * Math.PI * 2;
      const nx = Math.cos(a);
      const nz = Math.sin(a);
      const niche = new THREE.BoxGeometry(r * 0.3, bodyH * 0.62, 0.16);
      niche.rotateY(Math.atan2(nx, nz));
      niche.translate(nx * (r - 0.06), y + bodyH * 0.52, nz * (r - 0.06));
      bucket.add(plasterMat, niche);
    }

    // Thin tile eave (密檐) �?shallow, no balcony.
    const eaveBase = y + bodyH;
    const opts = {
      sides: 8,
      eaveRadius: r + 1.15,
      ridgeRadius: r * 0.72,
      roofHeight: EAVE_HEIGHT,
      thickness: EAVE_THICKNESS,
      cornerLift: 0.3,
      sag: 0.26,
      radialSteps: 5,
      eaveOverhang: 0.42,
      center: new THREE.Vector3(0, eaveBase - 0.18, 0),
    };
    bucket.add(tileMat, curvedRoofGeometry(opts));
    bucket.add(bronzeMat, cornerRibsGeometry(opts, 0.16));

    y += STOREY_STRIDE;
  }

  // -------------------------------------------------------------------------
  // 3. 攒尖�?apex roof + 塔刹
  // -------------------------------------------------------------------------
  const roofBase = y;
  const apexOpts = {
    sides: 8,
    eaveRadius: TOP_RADIUS + 1.3,
    ridgeRadius: 0.7,
    roofHeight: APEX_ROOF_HEIGHT,
    thickness: 0.34,
    cornerLift: 0.34,
    sag: 0.3,
    radialSteps: 7,
    eaveOverhang: 0.5,
    center: new THREE.Vector3(0, roofBase, 0),
  };
  bucket.add(tileMat, curvedRoofGeometry(apexOpts));
  bucket.add(bronzeMat, cornerRibsGeometry(apexOpts, 0.2));

  // --- slender finial: lotus, five rings, long mast, jewel, needle spire ---
  let fy = roofBase + APEX_ROOF_HEIGHT;
  const finialBase = fy;

  const lotus = new THREE.LatheGeometry(
    [
      new THREE.Vector2(0.6, 0),
      new THREE.Vector2(0.82, 0.16),
      new THREE.Vector2(0.66, 0.32),
      new THREE.Vector2(0.85, 0.5),
      new THREE.Vector2(0.5, 0.68),
    ],
    14
  );
  lotus.translate(0, fy, 0);
  bucket.add(bronzeMat, lotus);
  fy += 0.68;

  const ringCount = 5;
  const ringSpan = Math.max(1.8, Math.min(2.9, FINIAL_HEIGHT - 2.6));
  for (let i = 0; i < ringCount; i++) {
    const t = i / (ringCount - 1);
    const rr = 0.78 - 0.34 * t;
    const g = new THREE.TorusGeometry(rr, 0.075, 6, 14);
    g.rotateX(Math.PI / 2);
    g.translate(0, fy + t * ringSpan, 0);
    bucket.add(bronzeMat, g);
  }
  const mast = new THREE.CylinderGeometry(0.1, 0.16, ringSpan + 1.1, 9);
  mast.translate(0, fy + ringSpan / 2, 0);
  bucket.add(bronzeMat, mast);

  fy += ringSpan;
  const jewel = new THREE.SphereGeometry(0.38, 12, 9);
  jewel.translate(0, fy + 0.38, 0);
  bucket.add(bronzeMat, jewel);
  const tipH = Math.max(0.6, FINIAL_HEIGHT - (fy - finialBase) - 1.1);
  const tip = new THREE.ConeGeometry(0.17, tipH, 9);
  tip.translate(0, fy + 0.71 + tipH / 2, 0);
  bucket.add(bronzeMat, tip);

  // -------------------------------------------------------------------------
  // 4. Flush
  // -------------------------------------------------------------------------
  bucket.flushInto(root, "baochu-");

  // A short solid core inside the drum keeps the tower opaque from any angle.
  {
    const coreGeos: THREE.BufferGeometry[] = [];
    for (let s = 0; s < STOREYS; s++) {
      const r = radiusAt(s) - 0.5;
      const g = new THREE.CylinderGeometry(r, r, STOREY_STRIDE, 8, 1, false);
      g.rotateY(Math.PI / 8 - Math.PI / 2);
      g.translate(0, BASE_HEIGHT + s * STOREY_STRIDE + STOREY_STRIDE / 2, 0);
      coreGeos.push(g);
    }
    const merged = mergeAll(coreGeos);
    const mesh = makeMesh(merged, brickMat);
    mesh.name = "baochu-core";
    root.add(mesh);
    for (const g of coreGeos) if (g !== merged) g.dispose();
  }

  // Decorative 望柱 flanking the terrace entrance on the lake-facing side.
  {
    const [px, pz] = octagonPoint(BASE_RADIUS + 5.6, 5, Math.PI / 8);
    for (const side of [-1, 1]) {
      const post = new THREE.BoxGeometry(0.6, 2.6, 0.6);
      post.translate(px + side * 1.9, 2.3, pz);
      bucket.add(stoneMat, post);
    }
  }
  bucket.flushInto(root, "baochu-trim-");

  return {
    object: root,
    totalHeight: BAOCHU_TOTAL_HEIGHT,
    dispose: () => {
      root.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.geometry) m.geometry.dispose();
      });
      root.clear();
    },
  };
}
