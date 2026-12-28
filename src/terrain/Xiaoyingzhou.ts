import * as THREE from "three";
import { LAKE_SHORELINE } from "../data/geodata.generated";
import { pointInRings } from "../core/geo";
import type { Point2 } from "../core/types";

// Select by geographic containment rather than the ordering of exported ways.
function containing(rings: Point2[][], x: number, z: number) {
  const ring = rings.filter(r => pointInRings(x, z, [r])).sort((a,b) => a.length-b.length)[0];
  if (!ring) throw new Error("Missing Xiaoyingzhou shoreline");
  return ring;
}
export const rim = containing(LAKE_SHORELINE.holes, 260, 400);
const lagoon = containing(LAKE_SHORELINE.outer, 155, 480);
const islet = containing(LAKE_SHORELINE.holes, 197, 614);
const land = [rim, lagoon, islet];
export const bankY = 1.05;
export function islandWater(x: number, z: number): boolean | undefined {
  if (x < 42 || x > 365 || z < 363 || z > 701 || !pointInRings(x,z,[rim])) return;
  return !pointInRings(x,z,land);
}

// The folded inner ring already describes both arms of the central embankment.
// Retain the open channels between pools and the separate southern islet.
export function islandBank() {
  const path = (ring: Point2[]) => ring.slice(0,-1).map(([x,z]) => new THREE.Vector2(x,-z));
  const main = new THREE.Shape(path(rim));
  main.holes.push(new THREE.Path(path(lagoon)));
  const geo = new THREE.ExtrudeGeometry([main, new THREE.Shape(path(islet))], {
    depth: bankY + 2, bevelEnabled: false,
  });
  geo.rotateX(-Math.PI/2).translate(0,-2,0);
  const p = geo.attributes.position;
  const colors = [];
  for (let i=0;i<p.count;i++) {
    const top = geo.attributes.normal.getY(i) > 0.5;
    const c = new THREE.Color(top ? 0x53643c : 0x696251);
    c.multiplyScalar(p.getY(i)<0 ? .24 : .85+.14*Math.cos(p.getX(i)*.21+p.getZ(i)*.13));
    colors.push(c.r,c.g,c.b);
  }
  geo.setAttribute("color",new THREE.Float32BufferAttribute(colors,3));
  return geo;
}
