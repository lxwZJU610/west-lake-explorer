/**
 * 雷峰塔 — Leifeng Pagoda (West Lake south shore, on 夕照山).
 *
 * Reality check
 * -------------
 * The 2002 reconstruction is an octagonal, five-storey, timber-and-brick
 * 楼阁式塔 standing on a stone terrace. Published total height including the
 * terrace and 塔刹 is ~71.7 m. This module reproduces that silhouette:
 *
 *   stone terrace (基座)     2.6 m
 *   须弥座 body plinth       2.2 m
 *   5 storeys @ 6.3 m       31.5 m   (wall + 平座 balcony + 飞檐 eave)
 *   storey-to-storey gaps   18.0 m
 *   攒尖顶 apex roof         7.4 m
 *   塔刹 finial             10.0 m
 *   ------------------------------------
 *   total                   71.7 m  (LEIFENG_TOTAL_HEIGHT)
 *
 * The OSM footprint (way/229726934) is the real *site* plan — a ~58 m wide
 * enclosure. The pagoda proper sits on its centre, so the terrace is scaled
 * down from the footprint while keeping the surveyed centre and 8-sided plan.
 *
 * Modelling notes
 * ---------------
 * - Every eave is `curvedRoofGeometry`: the corners genuinely flick upward
 *   (翼角) instead of reading as a cone.
 * - Storey radii follow the real profile — the tower tapers but stays broad,
 *   which is what distinguishes stout Leifeng from slim 保俶塔.
 * - All small parts (railings, 斗拱, columns, ribs) are merged per material
 *   through `GeoBucket`, so the pagoda is a handful of draw calls.
 */
import * as THREE from "three";
import { MaterialLibrary } from "../materials/MaterialLibrary";
import { LEIFENG_FOOTPRINT } from "../data/geodata.generated";
import type { Point2 } from "../core/types";
import {
  GeoBucket,
  apexCapGeometry,
  columnsGeometry,
  cornerRibsGeometry,
  curvedRoofGeometry,
  dougongBandGeometry,
  makeMesh,
  mergeAll,
  plinthBandGeometry,
  polygonalWallGeometry,
  railingGeometry,
  terraceGeometry,
} from "./arch";

/** Published total height of the rebuilt pagoda, terrace foot to 塔刹 tip. */
export const LEIFENG_TOTAL_HEIGHT = 71.7;

const STOREYS = 5;

/**
 * Per-storey profile.
 *
 * `radius` = outer wall circumradius of the enclosed body (metres)
 * `bodyH`  = wall height
 * `eaveR`  = eave tip radius; the overhang beyond `radius` is the 出檐
 */
interface StoreySpec {
  radius: number;
  bodyH: number;
  eaveR: number;
  eaveThickness: number;
  hasBalcony: boolean;
}

const STOREY_SPECS: StoreySpec[] = [
  { radius: 11.6, bodyH: 6.3, eaveR: 14.6, eaveThickness: 0.95, hasBalcony: false },
  { radius: 10.2, bodyH: 6.3, eaveR: 13.2, eaveThickness: 0.9, hasBalcony: true },
  { radius: 9.0, bodyH: 6.3, eaveR: 11.9, eaveThickness: 0.85, hasBalcony: true },
  { radius: 7.9, bodyH: 6.3, eaveR: 10.6, eaveThickness: 0.8, hasBalcony: true },
  { radius: 6.9, bodyH: 6.3, eaveR: 9.4, eaveThickness: 0.75, hasBalcony: true },
];

const TERRACE_HEIGHT = 2.6;
const PLINTH_HEIGHT = 2.2;
/** Vertical stride from one storey's floor to the next. */
const STOREY_STRIDE = 9.9;
// Reduced from 2.55 to keep the storey stride unchanged after the balcony
// clearance was added to the eave base (2.55 - 1.33 = 1.22 m of extra clearance
// came out of the roof's own height budget).
const STOREY_ROOF_HEIGHT = 1.9;

const ROOF_BASE_HEIGHT = TERRACE_HEIGHT + PLINTH_HEIGHT + STOREYS * STOREY_STRIDE;
/** Apex roof (攒尖顶) height, eave ring to ridge. */
const APEX_ROOF_HEIGHT = 7.4;
/** 塔刹 finial height above the apex ridge. */
const FINIAL_HEIGHT = LEIFENG_TOTAL_HEIGHT - ROOF_BASE_HEIGHT - APEX_ROOF_HEIGHT;

/** Centroid + circumradius of the real OSM footprint. */
function footprintMetrics(): { center: Point2; radius: number } {
  const n = LEIFENG_FOOTPRINT.length;
  let cx = 0;
  let cz = 0;
  for (const [x, z] of LEIFENG_FOOTPRINT) {
    cx += x;
    cz += z;
  }
  cx /= n;
  cz /= n;
  let maxR = 0;
  for (const [x, z] of LEIFENG_FOOTPRINT) maxR = Math.max(maxR, Math.hypot(x - cx, z - cz));
  return { center: [cx, cz], radius: maxR };
}

export interface LeifengResult {
  /** Root object positioned at the real footprint centre, its base at Y=0. */
  object: THREE.Group;
  /** Terrace-top height above ground, metres. */
  terraceTop: number;
  /** Modelled total height above ground, metres. */
  totalHeight: number;
  /** Real OSM footprint centre in scene metres (for camera framing / labels). */
  center: Point2;
  /** Eave LED strips, lit by the night system. Empty if strips are disabled. */
  strips: THREE.Mesh[];
  dispose: () => void;
}

export function buildLeifengPagoda(
  mats: MaterialLibrary,
  terrain: { heightAt: (x: number, z: number) => number; group?: THREE.Group },
  exterior?: THREE.Group
): LeifengResult {
  const root = new THREE.Group();
  root.name = "leifeng-pagoda";
  root.userData.poiId = "leifeng";

  const { center, radius } = footprintMetrics();
  // Seat the pagoda so its terrace is neither buried nor floating.
  //
  // THE MEASUREMENTS THAT DROVE THIS
  // --------------------------------
  // 雷峰塔 stands on 夕照山, and the terrain across its 38.4 m terrace is not flat.
  // Live scene samples within the terrace radius:
  //
  //     centre                24.94 m
  //     ring at 10 m      23.01 .. 27.03 m
  //     ring at 15 m      22.09 .. 26.83 m
  //     ring at 19 m      21.19 .. 29.05 m
  //
  // A 7.9 m spread. Three datums were tried and measured:
  //
  //   centre only (the original)  -> downhill rim buried by up to 2.9 m: "塔基陷入地里"
  //   MINIMUM under terrace       -> centre floats 3.8 m in the air
  //   MAXIMUM under terrace       -> tower base at 28.16 m, gap -0.68 .. +6.88 m
  //                                  (still floating 6.9 m on the low side)
  //
  // The correct answer for a terrace cut into a slope is neither extreme: the terrace
  // is a retaining structure, so it should be embedded at its HIGH side and step down
  // to grade on the low side. Seating at the terrain height of the terrace EDGE on the
  // uphill direction, then sinking a little, puts the base slightly below grade at the
  // highest point (no gap anywhere) and lets the terrace skirt cover the drop.
  //
  // Concretely: take the maximum under the terrace and lower it so the highest ground
  // is just above the base.
  const TERRACE_RADIUS_PROBE = 17;
  let groundMax = terrain.heightAt(center[0], center[1]);
  let groundMin = groundMax;
  for (let a = 0; a < 16; a++) {
    const ang = (a / 16) * Math.PI * 2;
    for (const rad of [0, TERRACE_RADIUS_PROBE * 0.6, TERRACE_RADIUS_PROBE]) {
      const y = terrain.heightAt(
        center[0] + Math.cos(ang) * rad,
        center[1] + Math.sin(ang) * rad
      );
      if (!Number.isFinite(y)) continue;
      if (y > groundMax) groundMax = y;
      if (y < groundMin) groundMin = y;
    }
  }
  // Sit the base a little below the highest ground so no part of the terrace floats,
  // and never more than 2 m above the lowest ground so the terrace does not become a
  // tower on a plinth.
  const groundY = Math.min(groundMax - 0.35, groundMin + 2.0);
  root.position.set(center[0], groundY, center[1]);

  const bucket = new GeoBucket();
  const granite = exterior?.getObjectByName("Leifeng_Stone");
  const facing = granite instanceof THREE.Mesh ? granite.material as THREE.MeshStandardMaterial : undefined;
  const stoneMat = facing ?? mats.dressedStone();
  const brickMat = facing ?? mats.stone();
  const timberMat = mats.timber();
  const darkTimberMat = mats.timber(true);
  const lacquerMat = mats.lacquer();
  const tileMat = mats.roofTile();
  // LED strip material along each eave: warm, emissive, driven by the night system. This is
  // what actually lights the tower at night instead of making the masonry self-illuminate.
  const stripMat = new THREE.MeshStandardMaterial({
    color: 0x2a1c10,
    roughness: 0.7,
    metalness: 0.1,
    emissive: new THREE.Color(0xffb057),
    emissiveIntensity: 0.0,
  });
  const stripMeshes: THREE.Mesh[] = [];
  const warmTileMat = mats.roofTileWarm();
  const bronzeMat = mats.bronze();
  const plasterMat = mats.whitePlaster();
  const pavingMat = mats.paving();

  // -------------------------------------------------------------------------
  // 1. Stone terrace (基座) — plan derived from the real OSM building footprint
  // -------------------------------------------------------------------------
  // The OSM ring circumscribes the whole 雷峰塔 building platform (~58 m across).
  // The pagoda proper occupies its centre, so the terrace is scaled to a
  // believable 基座 size while keeping the surveyed centre and octagon.
  const terraceRadius = Math.min(radius * 0.62, 20.5);
  // -------------------------------------------------------------------------
  // 基座 in three courses, not one slab.
  //
  // A single extruded octagon read as a plain white wedding cake in the near
  // view. A real 台基 has a wider 下枋 (footing), a slightly inset 束腰 (waist),
  // and a wider 上枋 (top course) under the paving — that stepped profile is
  // what makes it read as masonry rather than as a pedestal.
  // -------------------------------------------------------------------------
  const T1 = TERRACE_HEIGHT * 0.34; // footing course
  const T2 = TERRACE_HEIGHT * 0.34; // waist course
  const T3 = TERRACE_HEIGHT * 0.32; // top course
  // Footing: widest.
  bucket.add(stoneMat, terraceGeometry(terraceRadius, 8, T1, 2, Math.PI / 8, 0.85));
  // Waist: inset by 0.9 m, slightly lighter tone handled by the same material but
  // its own geometry so the inset edge catches light.
  {
    const waist = terraceGeometry(terraceRadius - 0.9, 8, T2, 2, Math.PI / 8, 0.2);
    waist.translate(0, T1, 0);
    bucket.add(brickMat, waist);
  }
  // Top course: back out nearly to the footing width.
  {
    const top = terraceGeometry(terraceRadius - 0.25, 8, T3, 2, Math.PI / 8, 0.55);
    top.translate(0, T1 + T2, 0);
    bucket.add(stoneMat, top);
  }
  // Dressed paving cap on the terrace top.
  //
  // It must sit ON TOP of the terrace, not inset into it. With its centre at
  // `TERRACE_HEIGHT - 0.08` and a height of 0.16 its top face was EXACTLY
  // `TERRACE_HEIGHT`, i.e. coplanar with the terrace's own top course -> the two
  // surfaces z-fought across the entire floor, which is the stepped interference
  // pattern seen from just outside the tower.
  {
    const capH = 0.16;
    const cap = new THREE.CylinderGeometry(terraceRadius - 1.9, terraceRadius - 1.75, capH, 8, 1, false);
    cap.rotateY(Math.PI / 8 - Math.PI / 2);
    cap.translate(0, TERRACE_HEIGHT + capH / 2, 0);
    bucket.add(pavingMat, cap);
  }
  // The north face of the octagon is centred on -Z. Seat the stair
  // on the sampled slope and leave an opening in the matching rail span.
  const stairWidth = 7.6;
  const rail = railingGeometry(terraceRadius - 0.75, 8, 1.05, {
    postSpacing: 1.5,
    opening: { side: 5, width: stairWidth + 0.5 },
  });
  bucket.add(stoneMat, rail.translate(0, TERRACE_HEIGHT, 0));

  const landing = (terraceRadius - 0.82) * Math.cos(Math.PI / 8);
  const run = 9.6;
  // The rendered triangles can differ from the source DEM by metres.
  const footZ = center[1] - landing - run;
  const basin = terrain.group?.getObjectByName("basin");
  const ray = new THREE.Raycaster(new THREE.Vector3(center[0], groundY + 50, footZ), new THREE.Vector3(0, -1, 0));
  const grade = basin ? ray.intersectObject(basin, false)[0]?.point.y : undefined;
  const bottom = (grade ?? terrain.heightAt(center[0], footZ)) - groundY - 0.08;
  const rise = TERRACE_HEIGHT - bottom;
  const steps = Math.max(12, Math.ceil(rise / 0.17));
  const tread = run / steps;
  const stairBase = Math.min(bottom, groundMin - groundY) - 0.4;
  // A recessed foundation closes the gap below the downhill edge.
  const foundation = new THREE.CylinderGeometry(terraceRadius - 0.2, terraceRadius, -stairBase, 8);
  foundation.rotateY(Math.PI / 8);
  bucket.add(brickMat, foundation.translate(0, stairBase / 2, 0));
  for (let i = 0; i < steps; i++) {
    const z = -landing - run + (i + 0.5) * tread;
    const top = bottom + rise * (i + 1) / steps;
    const step = new THREE.BoxGeometry(stairWidth, top - stairBase, tread);
    bucket.add(stoneMat, step.translate(0, (top + stairBase) / 2, z));
    for (const side of [-1, 1]) {
      const x = side * (stairWidth / 2 + 0.22);
      const cheek = new THREE.BoxGeometry(0.44, top + 0.26 - stairBase, tread);
      bucket.add(brickMat, cheek.translate(x, (top + 0.26 + stairBase) / 2, z));
      if (i % 5 === 0 || i === steps - 1) {
        const post = new THREE.BoxGeometry(0.36, 0.84, 0.36);
        bucket.add(stoneMat, post.translate(x, top + 0.68, z));
        const cap = new THREE.CylinderGeometry(0.14, 0.3, 0.2, 8);
        bucket.add(stoneMat, cap.translate(x, top + 1.2, z));
      }
    }
  }

  // 2. 须弥座 body plinth
  // -------------------------------------------------------------------------
  const plinth = plinthBandGeometry(13.4, 8, PLINTH_HEIGHT, Math.PI / 8);
  bucket.add(brickMat, plinth.translate(0, TERRACE_HEIGHT, 0));

  // A second flight links the stone landing to the first-storey doorway.
  const innerSteps = 12;
  const innerTread = 0.35;
  for (let i = 0; i < innerSteps; i++) {
    const stepH = PLINTH_HEIGHT * (i + 1) / innerSteps;
    const step = new THREE.BoxGeometry(5.4, stepH, innerTread);
    bucket.add(stoneMat, step.translate(0, TERRACE_HEIGHT + stepH / 2, -16.4 + (i + 0.5) * innerTread));
  }

  // -------------------------------------------------------------------------
  // 3. The five storeys
  // -------------------------------------------------------------------------
  if (exterior) {
    exterior.traverse(o => {
      if (o instanceof THREE.Mesh && o.material.name === "Lantern") {
        o.name = "leifeng-eave-strip";
        o.material = stripMat;
        stripMeshes.push(o);
      }
    });
    root.add(exterior);
  } else {
    let y = TERRACE_HEIGHT + PLINTH_HEIGHT;

    for (let s = 0; s < STOREYS; s++) {
      const spec = STOREY_SPECS[s];
      const wallR = spec.radius;

      // --- painted plaster body (timber-frame infill) ---
      const wall = polygonalWallGeometry(wallR, 8, spec.bodyH, 0.5);
      wall.translate(0, y, 0);
      bucket.add(plasterMat, wall);

      // --- eight corner columns in red lacquer ---
      const colR = Math.max(0.34, wallR * 0.048);
      const { columns, bases } = columnsGeometry(wallR + 0.07, 8, spec.bodyH, colR, colR * 1.7, Math.PI / 8);
      columns.translate(0, y, 0);
      bases.translate(0, y, 0);
      bucket.add(lacquerMat, columns);
      bucket.add(stoneMat, bases);

      // Fit the joinery to the apothem of the octagon, flush with each wall.
      const faceRadius = wallR * Math.cos(Math.PI / 8);
      const w = wallR * 0.42;
      const h = spec.bodyH * 0.54;
      for (let f = 0; f < 8; f++) {
        const angle = f * Math.PI / 4;
        const frame = (width: number, height: number, depth: number, x: number, dy: number) =>
          new THREE.BoxGeometry(width, height, depth)
            .translate(x, y + spec.bodyH * 0.5 + dy, faceRadius + depth / 2 - 0.01)
            .rotateY(angle);

        if (s === 0 && f === 4) {
          const doorHeight = 4.65;
          const mid = (doorHeight - spec.bodyH) / 2;
          bucket.add(darkTimberMat, frame(w, doorHeight, 0.12, 0, mid));
          bucket.add(bronzeMat, frame(0.055, doorHeight, 0.18, 0, mid));
          for (const side of [-1, 1]) {
            bucket.add(lacquerMat, frame(w / 2 - 0.06, doorHeight - 0.12, 0.16, side * w / 4, mid));
            bucket.add(timberMat, frame(0.25, doorHeight, 0.32, side * (w + 0.25) / 2, mid));
            for (let row = 0; row < 5; row++) {
              for (let col = 0; col < 3; col++) {
                const stud = new THREE.SphereGeometry(0.068, 8, 6);
                stud.translate(side * (0.32 + col * 0.82), y + 0.55 + row * 0.88, faceRadius + 0.16);
                bucket.add(bronzeMat, stud.rotateY(angle));
              }
            }
          }
          bucket.add(lacquerMat, frame(w + 1, 0.34, 0.48, 0, mid + doorHeight / 2 + 0.17));
          continue;
        }
        bucket.add(darkTimberMat, frame(w, h, 0.06, 0, 0));
        for (const side of [-1, 1]) {
          bucket.add(lacquerMat, frame(0.19, h, 0.23, side * (w + 0.19) / 2, 0));
          bucket.add(timberMat, frame(0.085, h, 0.13, side * w / 4, 0));
          bucket.add(timberMat, frame(w, 0.075, 0.12, 0, side * h * 0.29));
        }
        bucket.add(lacquerMat, frame(0.12, h, 0.17, 0, 0));
        bucket.add(timberMat, frame(w + 0.68, 0.22, 0.32, 0, h / 2 + 0.11));
        bucket.add(stoneMat, frame(w + 0.56, 0.18, 0.36, 0, -h / 2 - 0.09));
      }

      // --- floor band / architrave above the wall ---
      const floorBand = polygonalWallGeometry(wallR + 0.28, 8, 0.42, 0.55);
      floorBand.translate(0, y + spec.bodyH, 0);
      bucket.add(timberMat, floorBand);
      // Recessed shadow groove just above the wall: at distance this is the dark
      // line that separates one storey from the roof of the one below it, and it is
      // what gives a pagoda its "stacked" reading. Without it the storeys blur into
      // a single cylinder.
      {
        const groove = polygonalWallGeometry(wallR + 0.06, 8, 0.3, 0.0);
        groove.translate(0, y + spec.bodyH - 0.18, 0);
        bucket.add(darkTimberMat, groove);
      }

      // --- 斗拱 bracket band under the eave ---
      const bandH = Math.max(0.6, spec.bodyH * 0.15);
      const band = dougongBandGeometry(
        wallR + 0.45,
        8,
        bandH,
        Math.max(0.65, spec.radius * 0.11),
        4,
        Math.PI / 8
      );
      band.translate(0, y + spec.bodyH + 0.42, 0);
      bucket.add(timberMat, band);

      // --- 平座 balcony slab + railing (all storeys except the ground floor) ---
      if (spec.hasBalcony) {
        const balconyR = wallR + 2.0;
        const slab = terraceGeometry(balconyR, 8, 0.34, 2, Math.PI / 8, 0.3);
        slab.translate(0, y + spec.bodyH + 0.42 + bandH, 0);
        bucket.add(timberMat, slab);

        const railH = 1.15;
        // Radius must be the slab's FACE radius, not its circumradius: the rails are
        // built as chords between adjacent vertices, so passing `balconyR - 0.2`
        // put the chord apex OUTSIDE the slab and through the wall above, which is
        // what showed as thin rods sticking out beside the tower.
        // `railingGeometry` lays each rail along the chord between two ring points
        // at the radius it is given, so the correct radius is the slab edge itself
        // (minus a small inset). Dividing by cos(pi/8) as well shrank it twice and
        // left the rails floating inside the balcony.
        const rail = railingGeometry(balconyR - 0.35, 8, railH, { postSpacing: 1.3 });
        rail.translate(0, y + spec.bodyH + 0.42 + bandH + 0.34, 0);
        bucket.add(lacquerMat, rail);

        // 挂落 apron hanging under the balcony.
        const apron = polygonalWallGeometry(balconyR - 0.12, 8, 0.3, 0.14);
        apron.translate(0, y + spec.bodyH + 0.42 + bandH - 0.3, 0);
        bucket.add(timberMat, apron);
      }

      // --- 飞檐 curved eave ---
      //
      // The roof must start ABOVE the balcony railing, not level with it.
      //
      // Both used the same `+0.34` offset, so on the four storeys that have a 平座
      // the eave base sat at the railing's springing height and the 1.15 m railing
      // passed straight through the roof — visible as thin rods poking out beside
      // every balcony. The eave now clears the full railing height plus a gap.
      const balconyRise = spec.hasBalcony ? 0.34 + 1.15 + 0.18 : 0;
      const eaveBase = y + spec.bodyH + 0.42 + bandH + balconyRise;
      const roofOpts = {
        sides: 8,
        eaveRadius: spec.eaveR,
        ridgeRadius: wallR * 0.5,
        roofHeight: STOREY_ROOF_HEIGHT,
        thickness: spec.eaveThickness,
        cornerLift: 0.24,
        sag: 0.3,
        radialSteps: 7,
        center: new THREE.Vector3(0, eaveBase, 0),
        eaveOverhang: 0.9,
      };
      bucket.add(tileMat, curvedRoofGeometry(roofOpts));
      bucket.add(bronzeMat, cornerRibsGeometry(roofOpts, 0.42));
      // LED strip just under the eave edge: a thin ring following the eave radius.
      {
        const ring = new THREE.TorusGeometry(spec.eaveR * 0.985, 0.14, 6, 56);
        ring.rotateX(Math.PI / 2);
        ring.translate(0, eaveBase - spec.eaveThickness * 0.35, 0);
        const strip = new THREE.Mesh(ring, stripMat);
        strip.name = "leifeng-eave-strip";
        root.add(strip);
        stripMeshes.push(strip);
      }
      // Tile courses: concentric tile bands following the ROOF PROFILE.
      //
      // These used to be placed at fixed heights, independent of the roof surface —
      // so at some radii they sat ABOVE it and stuck out through the eave as flat
      // plates (visible from the near view as horizontal slabs beside the tower).
      // They now take their height from the same profile function the roof uses, so
      // they sit on the tiles where they belong.
      for (let t = 0; t < 3; t++) {
        const rt = spec.eaveR * (0.66 + t * 0.14);
        // Follow the roof's own curve: y falls as radius grows, with the same
        // `cornerLift`/`sag` character. Approximated by sampling the same power law
        // the roof frames use (r = R * q^0.78 => q = (r/R)^(1/0.78)).
        const eaveR = spec.eaveR + 1.25; // include the overhang, as roofFrames does
        const frac = Math.min(1, rt / eaveR);
        const q = Math.pow(frac, 1 / 0.78);
        const lift = 0.62 * (eaveR - wallR * 0.5) * q * q;
        const bell = Math.sin(Math.PI * q);
        const sagDrop = -0.46 * STOREY_ROOF_HEIGHT * bell * bell * (1 - 0.35 * q);
        const y = eaveBase + STOREY_ROOF_HEIGHT * (1 - q) + lift + sagDrop;
        const bandGeo = polygonalWallGeometry(rt, 8, 0.1, 0.06);
        bandGeo.translate(0, y + 0.05, 0);
        bucket.add(warmTileMat, bandGeo);
      }
      // Eave fascia board, just INSIDE the tile edge.
      //
      // `polygonalWallGeometry` is a ring of flat faces at the given circumradius;
      // at 0.98 * eaveR its chord apexes reached past the eave tip and appeared as
      // thin rods sticking out beside the roof. The roof's outer radius is
      // `eaveR + eaveOverhang`, and the fascia belongs a little inside that, on the
      // steep part of the soffit.
      const fasciaR = (spec.eaveR + roofOpts.eaveOverhang) * 0.9;
      const fascia = polygonalWallGeometry(fasciaR, 8, 0.34, 0.26);
      fascia.translate(0, eaveBase + 0.02, 0);
      bucket.add(warmTileMat, fascia);
      // Ridge cap closing the top of this storey's roof.
      const cap = apexCapGeometry(wallR * 0.5, 0.55, 8);
      cap.translate(0, eaveBase + STOREY_ROOF_HEIGHT - 0.2, 0);
      bucket.add(tileMat, cap);

      y += STOREY_STRIDE;
    }

    // -------------------------------------------------------------------------
    // 4. 攒尖顶 pyramidal apex roof + 塔刹 finial
    // -------------------------------------------------------------------------
    const roofBase = y;
    const apexOpts = {
      sides: 8,
      eaveRadius: STOREY_SPECS[STOREYS - 1].eaveR + 0.5,
      ridgeRadius: 1.15,
      roofHeight: APEX_ROOF_HEIGHT,
      thickness: 0.72,
      cornerLift: 0.26,
      sag: 0.32,
      radialSteps: 8,
      center: new THREE.Vector3(0, roofBase, 0),
      eaveOverhang: 1.05,
    };
    bucket.add(tileMat, curvedRoofGeometry(apexOpts));
    bucket.add(bronzeMat, cornerRibsGeometry(apexOpts, 0.34));
    // NOTE: no tile-course bands on the apex roof. The per-storey bands are computed
    // from STOREY_ROOF_HEIGHT's profile; the apex is a different (taller) surface, so
    // reusing that profile there put the bands above the tiles where they showed as
    // loose plates. A single 攒尖 face plus its ribs is the right read up there.
    bucket.add(tileMat, apexCapGeometry(1.0, 0.7, 8).translate(0, roofBase + APEX_ROOF_HEIGHT - 0.45, 0));
  }

  // --- 塔刹: lotus pedestal, nine 相轮 rings, 刹杆 mast, 宝珠, spire ---
  let fy = ROOF_BASE_HEIGHT + APEX_ROOF_HEIGHT;
  const finialBase = fy;

  const lotus = new THREE.LatheGeometry(
    [
      new THREE.Vector2(0.95, 0),
      new THREE.Vector2(1.28, 0.22),
      new THREE.Vector2(1.05, 0.46),
      new THREE.Vector2(1.3, 0.72),
      new THREE.Vector2(0.82, 0.98),
    ],
    16
  );
  lotus.translate(0, fy, 0);
  bucket.add(bronzeMat, lotus);
  fy += 0.98;

  const ringCount = 9;
  const ringSpan = Math.max(2.5, Math.min(4.6, FINIAL_HEIGHT - 4.2));
  for (let i = 0; i < ringCount; i++) {
    const t = i / (ringCount - 1);
    const r = 1.18 - 0.56 * t;
    const g = new THREE.TorusGeometry(r, 0.1, 6, 16);
    g.rotateX(Math.PI / 2);
    g.translate(0, fy + t * ringSpan, 0);
    bucket.add(bronzeMat, g);
  }
  const mast = new THREE.CylinderGeometry(0.15, 0.22, ringSpan + 1.6, 10);
  mast.translate(0, fy + ringSpan / 2, 0);
  bucket.add(bronzeMat, mast);

  fy += ringSpan;
  const jewel = new THREE.SphereGeometry(0.55, 14, 10);
  jewel.translate(0, fy + 0.55, 0);
  bucket.add(bronzeMat, jewel);
  const tipH = Math.max(0.8, FINIAL_HEIGHT - (fy - finialBase) - 1.6);
  const tip = new THREE.ConeGeometry(0.28, tipH, 10);
  tip.translate(0, fy + 1.02 + tipH / 2, 0);
  bucket.add(bronzeMat, tip);

  // -------------------------------------------------------------------------
  // 5. Interior: floor slabs + a real stair well
  //
  // A pagoda is a hollow tower with a staircase spiralling up it. The previous
  // version only put a solid cap slab on each storey to stop the building being
  // see-through from below, so from inside there was nothing — and from outside,
  // through the openings, every storey read as a flat dark panel.
  //
  // Each storey now gets:
  //   * a floor slab with a square WELL cut in it (where the stair comes up),
  //   * a flight of steps rising to the next storey, rotating 45 degrees per
  //     storey so it reads as a spiral rather than a stack of ladders,
  //   * a landing at the top of each flight.
  // -------------------------------------------------------------------------
  {
    /** Raw triangle soup for the parametric ring slabs (see below). */
    const slabPositions: number[] = [];
    const stairGeos: THREE.BufferGeometry[] = [];
    // Start the slab stack ABOVE the plinth top.
    //
    // `sy` was exactly `TERRACE_HEIGHT + PLINTH_HEIGHT` = 4.8 m, which is also the
    // top face of the 须弥座. The ring slab's underside therefore sat coplanar with
    // the plinth top and the two z-fought — visible as a large stepped interference
    // pattern across the whole terrace floor when viewed from just outside the
    // tower. A 12 cm lift separates them.
    let sy = TERRACE_HEIGHT + PLINTH_HEIGHT + 0.12;
    const innerR = 9.0; // the tower's internal radius at the ground storey

    for (let s = 0; s < STOREYS; s++) {
      const spec = STOREY_SPECS[s];
      const r = Math.min(innerR, spec.radius - 0.6);
      const thickness = 0.28;

      // RING-FLOOR SLAB WITH A REAL STAIR WELL.
      //
      // The stair is an annular flight: it climbs around the core at radius
      // `midR = r*0.62` through a sweep of ~130 degrees (see below). A square well
      // could not match that, so the slab is built as two concentric annuli with
      // the polygon boundary FOLLOWING THE FLIGHT'S SWEEP:
      //
      //   * full annulus for the part of the plan the stair does not reach;
      //   * open sector (no floor) exactly above/below the flight, widened by a
      //     clearance margin so the stair never intersects the slab.
      //
      // That is the geometric equivalent of `slab − stairSweep`: the opening is
      // derived from the stair's own parameters rather than being an independent
      // guess, so the two cannot drift apart.
      //
      // (Full CSG would need an extra dependency; a parametric sector subtraction
      // gives the same result here because both parts are exactly known.)
      const stairRotPre = (s / STOREYS) * Math.PI * 2 * 0.62 + Math.PI / 8;
      const midRPre = r * 0.62;
      const stepsPre = Math.max(8, Math.ceil(STOREY_STRIDE / 0.3));
      const sweepPre = (stepsPre * 0.28) / Math.max(1, midRPre);
      // Angular clearance either side of the flight.
      const CLEAR = 0.28;
      const wellStart = stairRotPre - CLEAR;
      const wellEnd = stairRotPre + sweepPre + CLEAR;
      // Inner and outer radius of the opening: the stair tread is 1.35 m wide and
      // centred on midRPre.
      const wellR0 = Math.max(0.6, midRPre - 0.95);

      /** True when `angle` falls inside the stair well. */
      const inWell = (angle: number): boolean => {
        // Normalise both to [0, 2PI) and test with wraparound.
        const norm = (a: number) => ((a % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
        const a0 = norm(wellStart);
        const a1 = norm(wellEnd);
        const a = norm(angle);
        return a0 <= a1 ? a >= a0 && a <= a1 : a >= a0 || a <= a1;
      };

      const SEG = 64;
      const place = (p2: THREE.Vector3, q2: THREE.Vector3, w2: THREE.Vector3, h2: THREE.Vector3): void => {
        // two triangles, CCW seen from above
        const push = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3): void => {
          slabPositions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
        };
        push(p2, q2, w2);
        push(p2, w2, h2);
      };
      for (let i = 0; i < SEG; i++) {
        const a0 = (i / SEG) * Math.PI * 2;
        const a1 = ((i + 1) / SEG) * Math.PI * 2;
        const blocked = inWell((a0 + a1) / 2);
        const y = sy + thickness;
        // Outer ring: always present (the tower wall side).
        const o0 = new THREE.Vector3(Math.cos(a0) * r * 0.96, y, Math.sin(a0) * r * 0.96);
        const o1 = new THREE.Vector3(Math.cos(a1) * r * 0.96, y, Math.sin(a1) * r * 0.96);
        // Inner circle: the well radius where the stair runs, else the core.
        const innerR0 = blocked ? wellR0 : r * 0.16;
        const innerR1 = blocked ? wellR0 : r * 0.16;
        const i0 = new THREE.Vector3(Math.cos(a0) * innerR0, y, Math.sin(a0) * innerR0);
        const i1 = new THREE.Vector3(Math.cos(a1) * innerR1, y, Math.sin(a1) * innerR1);
        if (!blocked) {
          // Full annulus segment.
          place(i0, i1, o1, o0);
        } else {
          // The sector the stair occupies: leave the well open, keep the part
          // between the core and the well.
          const c0 = new THREE.Vector3(Math.cos(a0) * r * 0.16, y, Math.sin(a0) * r * 0.16);
          const c1 = new THREE.Vector3(Math.cos(a1) * r * 0.16, y, Math.sin(a1) * r * 0.16);
          place(c0, c1, i1, i0);
        }
      }
      // Underside + outer wall so the slab is solid when seen from below.
      for (let i = 0; i < SEG; i++) {
        const a0 = (i / SEG) * Math.PI * 2;
        const a1 = ((i + 1) / SEG) * Math.PI * 2;
        const yb = sy;
        const o0b = new THREE.Vector3(Math.cos(a0) * r * 0.96, yb, Math.sin(a0) * r * 0.96);
        const o1b = new THREE.Vector3(Math.cos(a1) * r * 0.96, yb, Math.sin(a1) * r * 0.96);
        const o0t = new THREE.Vector3(Math.cos(a0) * r * 0.96, sy + thickness, Math.sin(a0) * r * 0.96);
        const o1t = new THREE.Vector3(Math.cos(a1) * r * 0.96, sy + thickness, Math.sin(a1) * r * 0.96);
        // Bottom face (reversed winding) and outer rim.
        slabPositions.push(
          o0b.x, o0b.y, o0b.z, o1b.x, o1b.y, o1b.z, o1t.x, o1t.y, o1t.z,
          o0b.x, o0b.y, o0b.z, o1t.x, o1t.y, o1t.z, o0t.x, o0t.y, o0t.z
        );
      }

      // Stair flight. Each storey's flight starts at the well edge and rises one
      // storey stride, rotated 45 degrees from the previous one so the sequence
      // is a spiral (8-sided plan => 6 flights per full turn, so 5 storeys cover
      // most of a revolution and it looks deliberate).
      // REAL stair geometry, not a fixed step count.
      //
      // A storey stride of 9.9 m needs a believable riser/tread. Chinese timber
      // pagoda stairs run a steep ~0.30 m riser and ~0.28 m tread, so:
      //   steps  = ceil(stride / riser)  -> 34 steps
      //   rise   = stride / steps
      //   total run = steps * tread      -> 9.5 m, which is why the flight wraps
      //                                    about 130 degrees around the core
      //
      // The old version used 12 steps of 0.83 m rise — a ladder, not a stair.
      const RISER = 0.3;
      const TREAD = 0.28;
      const steps = Math.max(8, Math.ceil(STOREY_STRIDE / RISER));
      const stepRise = STOREY_STRIDE / steps;
      const stairRot = (s / STOREYS) * Math.PI * 2 * 0.62 + Math.PI / 8;
      // Sweep angle so that the arc length at mid-radius equals steps * tread.
      const midR = r * 0.62;
      const totalArc = steps * TREAD;
      const sweep = totalArc / Math.max(1, midR);
      for (let k = 0; k < steps; k++) {
        const t = (k + 0.5) / steps;
        const a = stairRot + sweep * t;
        const rad = midR;
        const g = new THREE.BoxGeometry(1.35, stepRise, TREAD * 1.06);
        g.rotateY(-a + Math.PI / 2);
        g.translate(Math.cos(a) * rad, sy + stepRise * (k + 0.5), -Math.sin(a) * rad);
        stairGeos.push(g);
      }
      // 扶手 / handrail along the outer edge of the flight.
      {
        const railSegs = Math.max(4, Math.round(steps / 3));
        for (let k = 0; k < railSegs; k++) {
          const t0 = k / railSegs;
          const t1 = (k + 1) / railSegs;
          const a0 = stairRot + sweep * t0;
          const a1 = stairRot + sweep * t1;
          const p0 = new THREE.Vector3(Math.cos(a0) * (midR + 0.72), sy + stepRise * steps * t0 + 0.95, -Math.sin(a0) * (midR + 0.72));
          const p1 = new THREE.Vector3(Math.cos(a1) * (midR + 0.72), sy + stepRise * steps * t1 + 0.95, -Math.sin(a1) * (midR + 0.72));
          const len = p0.distanceTo(p1);
          if (len < 0.05) continue;
          const g = new THREE.BoxGeometry(0.06, 0.06, len);
          g.lookAt(p1.clone().sub(p0));
          g.translate((p0.x + p1.x) / 2, (p0.y + p1.y) / 2, (p0.z + p1.z) / 2);
          stairGeos.push(g);
          // Baluster every segment.
          const post = new THREE.BoxGeometry(0.05, 0.95, 0.05);
          post.translate(p1.x, p1.y - 0.47, p1.z);
          stairGeos.push(post);
        }
      }
      // Landing at the head of the flight, level with the next floor.
      {
        const a = stairRot + sweep;
        const rad = midR;
        const g = new THREE.BoxGeometry(2.0, 0.24, 1.8);
        g.rotateY(-a + Math.PI / 2);
        g.translate(
          Math.cos(a) * rad,
          sy + STOREY_STRIDE - 0.12,
          -Math.sin(a) * rad
        );
        stairGeos.push(g);
      }

      sy += STOREY_STRIDE;
    }

    const slabGeo = new THREE.BufferGeometry();
    slabGeo.setAttribute("position", new THREE.Float32BufferAttribute(slabPositions, 3));
    slabGeo.computeVertexNormals();
    const slabs = makeMesh(slabGeo, darkTimberMat);
    slabs.name = "leifeng-floor-slabs";
    root.add(slabs);

    const mergedStairs = mergeAll(stairGeos);
    const stairs = makeMesh(mergedStairs, mats.dressedStone());
    stairs.name = "leifeng-stairs";
    root.add(stairs);
    for (const g of stairGeos) if (g !== mergedStairs) g.dispose();
  }

  // -------------------------------------------------------------------------
  // 6. Flush the bucket into merged, shadow-casting meshes
  // -------------------------------------------------------------------------
  bucket.flushInto(root, "leifeng-");

  if (facing) {
    // Project in metres after merging so adjacent stair treads share one stone pattern.
    for (const mesh of root.children) {
      if (!(mesh instanceof THREE.Mesh) || mesh.material !== facing) continue;
      const { position, normal } = mesh.geometry.attributes;
      const uv = new THREE.BufferAttribute(new Float32Array(position.count * 2), 2);
      for (let i = 0; i < position.count; i++) {
        const top = Math.abs(normal.getY(i)) > 0.65;
        const side = !top && Math.abs(normal.getX(i)) > Math.abs(normal.getZ(i));
        uv.setXY(i, (side ? position.getZ(i) : position.getX(i)) / 2.5,
          (top ? -position.getZ(i) : position.getY(i)) / 2.5);
      }
      mesh.geometry.setAttribute("uv", uv);
    }
  }

  const totalHeight = ROOF_BASE_HEIGHT + APEX_ROOF_HEIGHT + FINIAL_HEIGHT;

  return {
    object: root,
    terraceTop: TERRACE_HEIGHT,
    totalHeight,
    center,
    dispose: () => {
      root.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.geometry) m.geometry.dispose();
      });
      root.clear();
    },
    strips: stripMeshes,
  };
}
