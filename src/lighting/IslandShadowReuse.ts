import * as THREE from "three";
import { islandWater } from "../terrain/Xiaoyingzhou";

// PCF depth uses the unanimated tree geometry in this scene. Only reuse a
// completed pass when every depth input matches, including off-camera trees.
// Reflections have their own camera and never enter this path.
export function islandShadowReuse(scene: THREE.Scene, sun: THREE.DirectionalLight) {
  const shadow = sun.shadow;
  const previous: unknown[] = [];
  let n = 0, changed = false, unsupported = false, paused = false;
  function record(value: unknown) {
    if (previous[n] !== value) changed = true;
    previous[n++] = value;
  }
  function matrix(m: THREE.Matrix4 | THREE.Matrix3) {
    for (const value of m.elements) record(value);
  }
  function surface(m: THREE.Material) {
    record(m);
    record(m.version);
    record(m.visible);
    record(m.side);
    record(m.shadowSide);
    record(m.alphaTest);
    if (m.clipShadows || m.alphaHash || ("displacementMap" in m && m.displacementMap)) unsupported = true;
    if (m.alphaTest > 0) {
      for (const map of ["map" in m && m.map, "alphaMap" in m && m.alphaMap]) {
        record(map);
        if (map instanceof THREE.Texture) {
          if (map.matrixAutoUpdate) map.updateMatrix();
          record(map.version);
          matrix(map.matrix);
        }
      }
    }
  }
  function capture(o: THREE.Object3D) {
    if (!o.castShadow || o instanceof THREE.Light) return;
    if (!(o instanceof THREE.Mesh) || o instanceof THREE.SkinnedMesh ||
        o.morphTargetInfluences || o.customDepthMaterial ||
        o.onBeforeShadow !== THREE.Object3D.prototype.onBeforeShadow) {
      unsupported = true;
      return;
    }
    record(o);
    matrix(o.matrixWorld);
    record(o.layers.mask);
    if (o instanceof THREE.InstancedMesh) {
      record(o.count);
      record(o.instanceMatrix);
      record(o.instanceMatrix.version);
    }
    const geo = o.geometry;
    record(geo);
    record(geo.index);
    record(geo.index?.version);
    record(geo.drawRange.start);
    record(geo.drawRange.count);
    for (const a of [geo.attributes.position, geo.attributes.uv]) {
      record(a);
      if (a) record(a instanceof THREE.InterleavedBufferAttribute ? a.data.version : a.version);
    }
    if (Array.isArray(o.material)) {
      for (const g of geo.groups) {
        record(g.start); record(g.count); record(g.materialIndex);
      }
      o.material.forEach(surface);
    } else surface(o.material);
  }

  function finish() {
    if (paused) shadow.autoUpdate = true;
    paused = false;
  }
  function begin(r: THREE.WebGLRenderer, camera: THREE.Camera) {
    finish();
    const map = r.shadowMap;
    if (!map.enabled || !map.autoUpdate || !sun.castShadow || !sun.visible ||
        !shadow.autoUpdate || !shadow.map || shadow.needsUpdate || map.needsUpdate ||
        map.type !== THREE.PCFShadowMap || r.clippingPlanes.length ||
        camera.position.y > 150 || islandWater(camera.position.x, camera.position.z) === undefined) {
      previous.length = 0;
      return;
    }
    // Three resolves LOD after scene.onBeforeRender. Resolve the island's
    // casting LOD before comparing visible inputs as well.
    const north = scene.getObjectByName("xiaoying-north");
    if (!(north instanceof THREE.LOD)) { previous.length = 0; return; }
    north.update(camera);
    n = 0;
    changed = unsupported = false;
    matrix(sun.matrixWorld);
    matrix(sun.target.matrixWorld);
    matrix(shadow.camera.projectionMatrix);
    record(camera.layers.mask);
    record(shadow.map);
    record(shadow.mapSize.x);
    record(shadow.mapSize.y);
    scene.traverseVisible(capture);
    if (!unsupported && !changed && n === previous.length) {
      paused = true;
      shadow.autoUpdate = false;
    }
    previous.length = unsupported ? 0 : n;
  }
  function invalidate() {
    finish();
    previous.length = 0;
  }
  return { begin, finish, invalidate };
}
