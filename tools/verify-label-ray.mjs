import assert from "node:assert/strict";
import { createServer } from "vite";
import * as THREE from "three";

const server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, watch: null } });
try {
  const { makeLabelRayTest } = await server.ssrLoadModule("/src/interaction/LabelRay.ts");
  const geo = new THREE.BoxGeometry(1, 2, 1).translate(0, 1, 0);
  const mat = new THREE.MeshBasicMaterial();
  const trees = new THREE.InstancedMesh(geo, mat, 80);
  trees.name = "trees";
  const house = new THREE.Mesh(geo, mat);
  house.name = "house";
  house.position.set(0, 0, -2);
  house.updateMatrixWorld();
  const objects = [trees, house];
  const owns = (name, id) => name === id;
  const blocked = makeLabelRayTest(objects, owns);
  const cachedBox = geo.boundingBox;
  assert.ok(cachedBox, "Static occluder bounds should be cached");
  const ray = new THREE.Raycaster();
  let positives = 0, total = 0;
  for (let step = 0; step < 6; step++) {
    trees.count = step === 3 ? 0 : step === 4 ? 20 : 80;
    for (let i = 0; i < trees.count; i++) {
      const local = new THREE.Matrix4().makeRotationY(i / 5).scale(new THREE.Vector3(1, 1 + i % 3, .8));
      local.setPosition((i % 10 - 5) * 3 + step, 0, -6 - Math.floor(i / 10) * 3);
      trees.setMatrixAt(i, local);
    }
    trees.instanceMatrix.needsUpdate = true;
    trees.boundingSphere = null;
    trees.position.x = step;
    trees.updateMatrixWorld();
    for (let i = -50; i <= 50; i++) {
      ray.set(new THREE.Vector3(0, 1, 0), new THREE.Vector3(i / 25, 0, -1).normalize());
      ray.far = i % 3 ? 40 : 4;
      ray.layers.set(step === 5 ? 1 : 0);
      for (const id of ["house", "trees", "other"]) {
        geo.boundingBox = null;
        const expected = ray.intersectObjects(objects, false).some(h => !owns(h.object.name, id));
        geo.boundingBox = cachedBox;
        assert.equal(blocked(ray, id), expected);
        positives += Number(expected);
        total++;
      }
    }
  }
  assert.ok(positives > 0 && positives < total);
  // Large meshes exercise the range rejection path. A partial last range,
  // draw-range changes and vertex edits must agree with Three's full raycast.
  for (const indexed of [true, false]) {
    const plane = new THREE.PlaneGeometry(20, 14, 27, 17);
    const geometry = indexed ? plane : plane.toNonIndexed();
    const block = new THREE.Mesh(geometry, mat);
    block.name = "district";
    block.scale.set(1.4, .9, 1);
    const test = makeLabelRayTest([block], owns);
    for (let stage = 0; stage < 5; stage++) {
      block.position.set(stage - 2, 1, -20);
      block.rotation.y = stage * .15;
      block.updateMatrixWorld();
      mat.side = stage === 1 ? THREE.BackSide : THREE.DoubleSide;
      if (stage === 3) geometry.setDrawRange(384, 768);
      if (stage === 4) {
        geometry.setDrawRange(0, Infinity);
        geometry.translate(5, 2, 0);
      }
      const before = { ...geometry.drawRange };
      for (let i = 0; i < 250; i++) {
        ray.layers.set(i % 17 ? 0 : 1);
        ray.near = i % 13 ? 0 : 25;
        ray.far = i % 7 ? 80 : 17;
        ray.set(new THREE.Vector3(), new THREE.Vector3(i % 23 - 11, i % 19 - 9, -20).normalize());
        const expected = ray.intersectObject(block, false).length > 0;
        assert.equal(test(ray, "other"), expected, JSON.stringify({ indexed, stage, i }));
        assert.equal(test(ray, "district"), false);
        total++;
        if (expected) positives++;
      }
      assert.deepEqual(geometry.drawRange, before);
    }
    geometry.dispose();
    if (!indexed) plane.dispose();
  }
  console.log("Occlusion checks matched", total, "including", positives, "blocked probes");
  trees.dispose();
  geo.dispose();
  mat.dispose();
} finally {
  await server.close();
}
