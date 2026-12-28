import assert from "node:assert/strict";
import { createServer } from "vite";
import * as THREE from "three";

const server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, watch: null } });
try {
  const { VegetationInstancer } = await server.ssrLoadModule("/src/vegetation/instancing.ts");
  const group = new THREE.Group();
  const inst = new VegetationInstancer(group);
  const camera = new THREE.PerspectiveCamera(90, 1, 0.1, 200);
  const mirror = camera.clone();
  const geometry = inst.own(new THREE.SphereGeometry(1));
  const material = inst.ownMaterial(new THREE.MeshBasicMaterial());
  const positions = [[0, 0, 20], [0, 0, -20], [21, 0, -20], [0, 0, -120]];
  const slot = {
    matrices: positions.map(p => new THREE.Matrix4().makeTranslation(...p)),
    phases: [1, 2, 3, 4],
    tints: positions.map((_, i) => new THREE.Color(i + 1, 0, 0)),
  };
  const tier = { fadeNear: 0, fadeFar: 110, castShadow: true, receiveShadow: true };
  const mesh = inst.createMesh("trees", geometry, material, slot.matrices, tier, slot);
  inst.trackTier(mesh, tier, slot);
  const attributes = [mesh.instanceMatrix, mesh.instanceColor, mesh.geometry.getAttribute("instancePhase")];
  function checkUploads(count) {
    for (const attribute of attributes) {
      assert.deepEqual(attribute.updateRanges, count ? [{ start: 0, count: count * attribute.itemSize }] : []);
    }
  }
  function check(visible, all) {
    inst.setCameraPosition(camera);
    inst.updateLod();
    assert.equal(mesh.count, all.length);
    assert.equal(mesh.castShadow, true);
    for (const view of [mirror, camera, mirror]) {
      mesh.onBeforeRender(null, null, view);
      const ids = [];
      for (let i = 0; i < mesh.count; i++) {
        const id = mesh.geometry.getAttribute("instancePhase").getX(i);
        ids.push(id);
        assert.equal(mesh.instanceColor.getX(i), id);
        const matrix = new THREE.Matrix4();
        mesh.getMatrixAt(i, matrix);
        assert.deepEqual(matrix.elements, slot.matrices[id - 1].elements);
      }
      if (view === camera) assert.deepEqual(ids, visible);
      else assert.deepEqual(ids.sort(), all);
      mesh.onAfterRender();
      assert.equal(mesh.count, all.length);
    }
  }
  // The crown touching the right edge must survive even though its centre is outside.
  check([2, 3], [1, 2, 3]);
  const offscreen = { getRenderTarget: () => ({}) };
  const versions = attributes.map(a => a.version);
  const checkMirror = (x, y, z, ids) => {
    mirror.lookAt(x, y, z);
    mirror.updateMatrixWorld();
    mesh.onBeforeRender(offscreen, null, mirror);
    assert.deepEqual(Array.from(attributes[2].array.slice(0, mesh.count)), ids);
    mesh.onAfterRender();
    assert.equal(mesh.count, 3);
    assert.deepEqual(attributes.map(a => a.version), versions);
  };
  // Main-visible order is 2,3 followed by the hidden tree 1.
  checkMirror(0, 0, 1, [2, 3, 1]);
  checkMirror(0, 0, -1, [2, 3]); // retain the crown touching the edge
  checkMirror(0, 1, 0, []);
  check([2, 3], [1, 2, 3]);
  // Two visible trees, three also needed by the mirror, capacity for four.
  checkUploads(3);
  for (const attribute of attributes) attribute.clearUpdateRanges();
  const version = mesh.instanceMatrix.version;
  check([2, 3], [1, 2, 3]);
  checkUploads(0);
  assert.equal(mesh.instanceMatrix.version, version);
  camera.lookAt(0, 0, 20);
  check([1], [1, 2, 3]);
  checkUploads(3);
  camera.lookAt(0, 20, 0);
  check([], [1, 2, 3]);
  camera.position.z = -100;
  camera.lookAt(0, 0, -120);
  check([4], [2, 3, 4]);
  // An unrendered larger update must survive a smaller pending update.
  camera.position.z = 120;
  camera.lookAt(0, 0, 0);
  check([1], [1]);
  checkUploads(3);
  for (const attribute of attributes) attribute.clearUpdateRanges();
  camera.position.z = -200;
  camera.lookAt(0, 0, 0);
  check([4], [4]);
  checkUploads(1);
  // Distant trees in front, behind and just touching the frustum. The sky
  // and shadow cameras must still see the whole active distance band.
  const distant = {
    matrices: [[0,0,700], [0,0,-700], [701,0,-700], [0,0,-459]]
      .map(p => new THREE.Matrix4().makeTranslation(...p)),
    phases: slot.phases, tints: slot.tints,
  };
  const farTier = { ...tier, fadeNear: 460, fadeFar: 40000, castShadow: false };
  const forest = inst.createMesh("distant", geometry, material, distant.matrices, farTier, distant);
  inst.trackTier(forest, farTier, distant);
  camera.position.set(0, 0, 0);
  camera.far = 26000;
  camera.updateProjectionMatrix();
  for (const [z, ids] of [[-1, [2,3]], [1, [1]], [-1, [2,3]]]) {
    camera.lookAt(0, 0, z);
    inst.setCameraPosition(camera);
    inst.updateLod();
    const phase = forest.geometry.getAttribute("instancePhase");
    forest.onBeforeRender(null, null, camera);
    assert.deepEqual(Array.from(phase.array.slice(0, forest.count)), ids);
    forest.onAfterRender();
    forest.onBeforeRender(null, null, mirror);
    assert.deepEqual(Array.from(phase.array.slice(0, forest.count)).sort(), [1,2,3]);
    forest.onAfterRender();
  }
  inst.dispose();
  console.log("Vegetation camera, edge, LOD, instance attributes and full pass counts OK");
} finally {
  await server.close();
}
