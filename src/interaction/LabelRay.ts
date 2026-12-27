import * as THREE from "three";

// Label occlusion needs one blocker, not a sorted list of every intersection.
// Reuse the per-instance world spheres across the rays in a visibility pass.
export function makeLabelRayTest(objects: THREE.Object3D[], owns: (name: string, id: string) => boolean) {
  const local = new THREE.Matrix4();
  const sphere = new THREE.Sphere();
  const hits: THREE.Intersection[] = [];
  const tests = objects.map(object => {
    if (!(object instanceof THREE.InstancedMesh) || object.raycast !== THREE.InstancedMesh.prototype.raycast) {
      // Three checks a cached local box before testing individual triangles.
      // A sphere alone admits many rays over low, wide city blocks.
      if (object instanceof THREE.Mesh && !(object instanceof THREE.InstancedMesh)
          && !(object instanceof THREE.SkinnedMesh) && !object.morphTargetInfluences
          && object.raycast === THREE.Mesh.prototype.raycast && !object.geometry.boundingBox) {
        object.geometry.computeBoundingBox();
      }
      return (ray: THREE.Raycaster) => {
        hits.length = 0;
        ray.intersectObject(object, false, hits);
        return hits.length !== 0;
      };
    }
    const single = new THREE.Mesh(object.geometry, object.material);
    const world = new THREE.Matrix4();
    let version = -1, count = -1;
    let bounds = new Float64Array(0);
    return (ray: THREE.Raycaster) => {
      if (!object.layers.test(ray.layers) || !object.count) return false;
      // Match the group-level rejection in THREE.InstancedMesh.raycast.
      if (!object.boundingSphere) object.computeBoundingSphere();
      sphere.copy(object.boundingSphere!).applyMatrix4(object.matrixWorld);
      if (!ray.ray.intersectsSphere(sphere)) return false;
      if (version !== object.instanceMatrix.version || count !== object.count || !world.equals(object.matrixWorld)) {
        world.copy(object.matrixWorld);
        version = object.instanceMatrix.version;
        count = object.count;
        if (bounds.length < count * 4) bounds = new Float64Array(count * 4);
        if (!object.geometry.boundingSphere) object.geometry.computeBoundingSphere();
        for (let i = 0; i < count; i++) {
          object.getMatrixAt(i, local);
          single.matrixWorld.multiplyMatrices(world, local);
          sphere.copy(object.geometry.boundingSphere!).applyMatrix4(single.matrixWorld);
          sphere.center.toArray(bounds, i * 4);
          bounds[i * 4 + 3] = sphere.radius;
        }
      }
      for (let i = 0; i < count; i++) {
        sphere.center.fromArray(bounds, i * 4);
        sphere.radius = bounds[i * 4 + 3];
        if (!ray.ray.intersectsSphere(sphere)) continue;
        object.getMatrixAt(i, local);
        single.matrixWorld.multiplyMatrices(world, local);
        hits.length = 0;
        single.raycast(ray, hits);
        if (hits.length) return true;
      }
      return false;
    };
  });
  return (ray: THREE.Raycaster, id: string) =>
    tests.some((test, i) => !owns(objects[i].name, id) && test(ray));
}
