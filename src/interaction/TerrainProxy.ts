import * as THREE from "three";

// The static basin is indexed in grid order, with holes cut at the shore.
// Bound contiguous runs of whole triangles. Never reconnect across a hole.
export function createTerrainProxy(basin: THREE.Mesh): THREE.Mesh | null {
  const position = basin.geometry.getAttribute("position");
  const index = basin.geometry.getIndex();
  if (!position || !index || !index.count) return null;

  const stride = 32 * 3;
  const leaves: THREE.Box3[] = [];
  const groups: THREE.Box3[] = [];
  const point = new THREE.Vector3();
  for (let start = 0; start < index.count; start += stride) {
    const box = new THREE.Box3();
    const end = Math.min(start + stride, index.count);
    for (let i = start; i < end; i++) {
      box.expandByPoint(point.fromBufferAttribute(position, index.getX(i)));
    }
    if (leaves.length % 32 === 0) groups.push(new THREE.Box3());
    groups[groups.length - 1].union(box);
    leaves.push(box);
  }

  // Only the proxy owns this draw range. The renderer's geometry is untouched.
  const view = new THREE.BufferGeometry();
  view.setAttribute("position", position);
  view.setIndex(index);
  view.computeBoundingSphere();
  const proxy = new THREE.Mesh(view, basin.material);
  proxy.name = "terrain-occlusion-proxy";
  const inverse = new THREE.Matrix4();
  const local = new THREE.Ray();
  const segment = new THREE.Box3();
  const endpoint = new THREE.Vector3();
  proxy.raycast = (caster, hits) => {
    proxy.matrixWorld.copy(basin.matrixWorld);
    local.copy(caster.ray).applyMatrix4(inverse.copy(proxy.matrixWorld).invert());
    // A label ray stops short of its anchor. Reject boxes wholly beyond
    // that finite segment before testing the infinite local ray.
    const finite = Number.isFinite(caster.far);
    if (finite) {
      caster.ray.at(caster.far, endpoint).applyMatrix4(inverse);
      segment.set(local.origin, local.origin).expandByPoint(endpoint).expandByScalar(1e-6);
    }
    for (let i = 0; i < groups.length; i++) {
      if (finite && !segment.intersectsBox(groups[i])) continue;
      if (!local.intersectsBox(groups[i])) continue;
      const end = Math.min((i + 1) * 32, leaves.length);
      for (let j = i * 32; j < end; j++) {
        if (finite && !segment.intersectsBox(leaves[j])) continue;
        if (!local.intersectsBox(leaves[j])) continue;
        view.setDrawRange(j * stride, Math.min(stride, index.count - j * stride));
        THREE.Mesh.prototype.raycast.call(proxy, caster, hits);
      }
    }
  };
  return proxy;
}
