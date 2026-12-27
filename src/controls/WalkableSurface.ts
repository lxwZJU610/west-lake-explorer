import * as THREE from "three";
import { sampleBridgeDeckHeight, type PlacedBridge } from "../buildings/Bridges";
import type { TerrainResult } from "../terrain/Terrain";

export type WalkableSurface = { kind: "bridge" | "causeway" | "terrain"; height: number };

// Only the static deck and verge triangles are candidates. The nominal causeway
// width also covers open water beside an arch. Cache actual bounds once at boot.
export function createWalkableSurfaceAt(
  terrain: Pick<TerrainResult, "group" | "heightAt" | "isWaterAt">,
  bridges: readonly PlacedBridge[],
  size: number,
) {
  const faces: { triangle: THREE.Triangle; bounds: THREE.Box3 }[] = [];
  terrain.group.updateWorldMatrix(true, true);
  for (const mesh of terrain.group.children) {
    if (!(mesh instanceof THREE.Mesh) || (mesh.name !== "xiaoying-north-deck" &&
        !/^causeway-(sudi|baidi|gushanRoad)(-verge)?$/.test(mesh.name))) continue;
    const { index, attributes } = mesh.geometry;
    const vertex = (i: number) => new THREE.Vector3()
      .fromBufferAttribute(attributes.position, index ? index.getX(i) : i).applyMatrix4(mesh.matrixWorld);
    for (let i = 0; i < (index?.count ?? attributes.position.count); i += 3) {
      const triangle = new THREE.Triangle(vertex(i), vertex(i + 1), vertex(i + 2));
      faces.push({ triangle, bounds: new THREE.Box3().setFromPoints([triangle.a, triangle.b, triangle.c]) });
    }
  }
  const ray = new THREE.Ray(new THREE.Vector3(), new THREE.Vector3(0, -1, 0));
  const hit = new THREE.Vector3();
  return function walkableSurfaceAt(x: number, z: number): WalkableSurface | null {
    if (!Number.isFinite(x) || !Number.isFinite(z) || Math.max(Math.abs(x), Math.abs(z)) > size / 2) return null;
    for (const bridge of bridges) {
      const height = sampleBridgeDeckHeight(bridge, x, z);
      if (height !== undefined) return { kind: "bridge", height };
    }
    for (const { triangle: t, bounds: b } of faces) {
      if (x < b.min.x || x > b.max.x || z < b.min.z || z > b.max.z) continue;
      ray.origin.set(x, b.max.y + 1, z);
      if (ray.intersectTriangle(t.a, t.b, t.c, false, hit)) return { kind: "causeway", height: hit.y };
    }
    if (terrain.isWaterAt(x, z)) return null;
    const height = terrain.heightAt(x, z);
    return Number.isFinite(height) ? { kind: "terrain", height } : null;
  };
}
