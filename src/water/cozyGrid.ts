import * as T from "three";
import { cozyBounds } from "./cozyBounds";

// Continue the official polar grid from its existing last ring. No overlap or second surface.
export function extendGrid(g: T.BufferGeometry, far: number) {
  const segs: number = g.userData.segs;
  const radii: number[] = g.userData.ringRadii;
  const pos = g.getAttribute("position");
  const index = g.getIndex();
  if (!index || !Number.isInteger(segs) || segs < 16 || pos.count !== 1 + segs*radii.length)
    throw Error("Unexpected Cozywater grid layout");
  const coords = Array.from(pos.array);
  const indices = Array.from(index.array);
  let radius = radii[radii.length-1];
  while (radius < far) {
    radius *= 1.12;
    const offset = coords.length / 3;
    for (let i=0; i<segs; i++) {
      const angle = 2*Math.PI*i/segs;
      coords.push(radius*Math.cos(angle),0,radius*Math.sin(angle));
      const a = offset+i, b = offset+(i+1)%segs;
      indices.push(a-segs,b-segs,a,b-segs,b,a);
    }
    radii.push(radius);
  }
  g.setAttribute("position",new T.Float32BufferAttribute(coords,3));
  g.setIndex(indices);
  g.computeBoundingSphere();
  return radius;
}

// Ring-major index order lets us skip complete dry bands without new buffers.
// Keep one guard band for displacement and polygon chord error.
export function trimGrid(g: T.BufferGeometry, x: number, z: number) {
  const {x0,z0,sizeX,sizeZ} = cozyBounds;
  const dx = Math.abs(x - x0 - sizeX / 2);
  const dz = Math.abs(z - z0 - sizeZ / 2);
  const near = Math.hypot(Math.max(0, dx-sizeX/2), Math.max(0,dz-sizeZ/2));
  const far = Math.hypot(dx+sizeX/2,dz+sizeZ/2);
  const rings: number[] = g.userData.ringRadii;
  const segments: number = g.userData.segs;
  let first = 0, end = rings.length;
  while (first+1 < end && rings[first+1] < near-1) first++;
  while (end > first+1 && rings[end-2] > far+1) end--;
  const offset = (n: number) => n === 0 ? 0 : (2*n-1)*segments*3;
  g.setDrawRange(offset(first), offset(end)-offset(first));
}
