/**
 * Lakeside promenades: the paved walking paths that ring West Lake.
 *
 * WHY THIS EXISTS
 * ---------------
 * The user's feedback was that the walking paths were far too sparse: the scene had the
 * deck surfaces of 苏堤 / 白堤 / 孤山路 and nothing else. In reality West Lake is ringed by
 * a continuous pedestrian promenade — 湖滨路 on the east bank, 北山街 along the north, plus
 * the park paths that connect every viewpoint. Standing on the shoreline in the real place,
 * a paved walk is the most obvious man-made feature in view; here there was bare grass
 * running straight into the water.
 *
 * Approach: take the SAME surveyed shoreline the terrain is built from, offset it inland,
 * and lay a narrow paved strip along it. Because the path derives from the real shoreline
 * coordinates it follows every bay and headland, and it can never drift away from the bank.
 *
 * The strip is a ribbon a few metres wide, sitting just above the bank height, so it reads
 * as a path rather than a road. It is a single merged geometry — one draw call for the whole
 * lakeshore, as section 七 of the brief requires.
 */
import * as THREE from "three";
import { GeoBucket } from "./arch";
import type { MaterialLibrary } from "../materials/MaterialLibrary";
import type { Point2 } from "../core/types";

export interface PromenadeResult {
  group: THREE.Group;
  /** Total path length in metres (for reporting). */
  lengthM: number;
  /** Number of ribbon segments emitted. */
  segments: number;
  dispose: () => void;
}

/** How far inland the promenade centreline sits, metres. */
const INLAND_OFFSET = 5.0;
/** Half-width of the paved strip, metres (so the path is 5 m across). */
const HALF_WIDTH = 2.5;
/** Height above the local bank, metres. */
const PATH_LIFT = 0.22;
/** Skip stretches shorter than this, which are usually survey noise. */
const MIN_SEGMENT = 2.2;

/**
 * Build a promenade along a shoreline ring.
 *
 * `heightAt` is the terrain sampler: the path must ride on the actual bank, not on a flat
 * plane, or it would cut into the hillside where the shore rises.
 */
export function buildLakesidePromenade(
  mats: MaterialLibrary,
  ring: Point2[],
  heightAt: (x: number, z: number) => number,
  isWaterAt: (x: number, z: number) => boolean
): PromenadeResult {
  const bucket = new GeoBucket();
  const pavingMat = mats.paving();
  // Kerb: a slightly lighter dressed stone than the deck, so the edge line reads.
  const kerbMat = mats.dressedStone();

  let lengthM = 0;
  let segments = 0;

  // Walk the ring in order (it is already a closed polygon in scene metres).
  for (let i = 0; i < ring.length - 1; i++) {
    const a = ring[i];
    const b = ring[i + 1];
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const len = Math.hypot(dx, dz);
    if (len < MIN_SEGMENT) continue;

    // Inward normal. The ring runs counter-clockwise in the projected frame, so the
    // interior is to the left of the direction of travel.
    const nx = -dz / len;
    const nz = dx / len;

    // ADAPTIVE INWARD OFFSET.
    //
    // A fixed 5 m offset loses every tight concave bay: there the inward normal folds back
    // across the water and both ends land in the lake, so the segment was dropped — which is
    // why only 3.7 km of the ~5.5 km shore had a path. Here the offset grows in steps until
    // both ends are on land (up to a limit), so the path bends inland around tight bays
    // instead of vanishing.
    let ax = a[0];
    let az = a[1];
    let bx = b[0];
    let bz = b[1];
    let ok = false;
    for (let k = 0; k < 8; k++) {
      const off = INLAND_OFFSET + k * 2.5;
      const tax = a[0] + nx * off;
      const taz = a[1] + nz * off;
      const tbx = b[0] + nx * off;
      const tbz = b[1] + nz * off;
      if (!isWaterAt(tax + nx * HALF_WIDTH, taz + nz * HALF_WIDTH) ||
          !isWaterAt(tax, taz) || !isWaterAt(tbx, tbz)) {
        ax = tax; az = taz; bx = tbx; bz = tbz; ok = true; break;
      }
    }
    if (!ok) continue;

    const ay = heightAt(ax, az) + PATH_LIFT;
    const by = heightAt(bx, bz) + PATH_LIFT;

    // Quad corners: (a-) (a+) (b+) (b-), two triangles.
    const quad = new THREE.BufferGeometry();
    const verts = new Float32Array([
      ax - nx * HALF_WIDTH,
      ay,
      az - nz * HALF_WIDTH,
      ax + nx * HALF_WIDTH,
      ay,
      az + nz * HALF_WIDTH,
      bx + nx * HALF_WIDTH,
      by,
      bz + nz * HALF_WIDTH,
      bx - nx * HALF_WIDTH,
      by,
      bz - nz * HALF_WIDTH,
    ]);
    // UVs in metres so the paving texture tiles at a constant real-world scale.
    const uvs = new Float32Array([0, 0, 1, 0, 1, len / 4, 0, len / 4]);
    const idx = new Uint16Array([0, 1, 2, 0, 2, 3]);
    quad.setAttribute("position", new THREE.BufferAttribute(verts, 3));
    quad.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
    quad.setIndex(new THREE.BufferAttribute(idx, 1));
    quad.computeVertexNormals();
    bucket.add(pavingMat, quad);

    // KERB on each side.
    //
    // A paved strip lying flat on the grass reads as paint. Real lakeside paths are edged
    // with a raised kerb, and that thin line of shadow is most of what makes a path look
    // like built infrastructure rather than a decal. Each side gets a narrow raised band
    // (0.14 m wide, 0.09 m proud) which catches a highlight along its top and a shadow
    // against the grass.
    for (const side of [-1, 1]) {
      const ox = nx * HALF_WIDTH * side;
      const oz = nz * HALF_WIDTH * side;
      const eo = 0.14;
      const kerbVerts = new Float32Array([
        ax + ox, ay + 0.09, az + oz,
        ax + ox + nx * eo * side, ay + 0.09, az + oz + nz * eo * side,
        bx + ox + nx * eo * side, by + 0.09, bz + oz + nz * eo * side,
        bx + ox, by + 0.09, bz + oz,
      ]);
      const kerbUv = new Float32Array([0, 0, 1, 0, 1, len / 2, 0, len / 2]);
      const kg = new THREE.BufferGeometry();
      kg.setAttribute("position", new THREE.BufferAttribute(kerbVerts, 3));
      kg.setAttribute("uv", new THREE.BufferAttribute(kerbUv, 2));
      kg.setIndex(new THREE.BufferAttribute(new Uint16Array([0, 1, 2, 0, 2, 3]), 1));
      kg.computeVertexNormals();
      bucket.add(kerbMat, kg);
    }

    lengthM += len;
    segments++;
  }

  const group = new THREE.Group();
  group.name = "lakeside-promenade";
  bucket.flushInto(group, "promenade-");

  return {
    group,
    lengthM: Math.round(lengthM),
    segments,
    dispose: () => {
      group.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.geometry) m.geometry.dispose();
      });
      group.clear();
    },
  };
}
