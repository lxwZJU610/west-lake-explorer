import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "vite";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

const server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, watch: null } });
try {
  const load = path => server.ssrLoadModule("/src/" + path + ".ts");
  const { minimumHeight, VIEW_MODES } = await load("controls/ViewConstraints");
  const { buildBridges } = await load("buildings/Bridges");
  const { isWater } = await load("core/geo");
  const { LAKE_SHORELINE: lake } = await load("data/geodata.generated");
  const water = (x, z) => isWater(x, z, lake.outer, lake.holes);
  const stone = new THREE.MeshStandardMaterial();
  const mats = { dressedStone: () => stone, paving: () => stone };
  const bytes = await readFile("public/models/yingbo-bridge-study.glb");
  const { scene } = await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length), "");
  const { createWalkableSurfaceAt } = await load("controls/WalkableSurface");
  const group = new THREE.Group();
  const terrain = { group, heightAt: () => 12.75, isWaterAt: water };
  const built = buildBridges(mats, terrain, scene);
  const bridge = built.groups.find(b => b.id === "yingboqiao");
  const hit = (b, x, z) => {
    b.object.updateMatrixWorld(true);
    const ray = new THREE.Raycaster(new THREE.Vector3(x, 15, z), new THREE.Vector3(0, -1, 0));
    return ray.intersectObject(b.object)[0]?.point.y;
  };
  const x = 27.255, z = 1449.72;
  const eye = VIEW_MODES.eye;
  assert.equal(water(x, z), true);
  const deck = hit(bridge, x, z);
  assert.ok(deck > 3);
  const sampler = {
    walkableSurfaceAt: createWalkableSurfaceAt(terrain, [bridge.placed], 11000),
    isWaterAt: water, obstacleHeightAt: () => 0,
  };
  const actual = minimumHeight(sampler, x, z, eye);
  console.log({ deck, actual, expected: deck + eye.eyeHeight });
  // Centre falls on a tile joint. Allow the depth of the joint.
  assert.ok(Math.abs(actual - (deck + eye.eyeHeight)) < 0.05, "camera dropped below Yingbo paving");
  const at = sampler.walkableSurfaceAt;
  assert.equal(at(x, z).kind, "bridge");
  assert.equal(sampler.isWaterAt(x, z), true);
  assert.equal(at(6000, z), null);
  assert.equal(at(NaN, z), null);
  assert.equal(water(3200, 3200), false);
  assert.deepEqual(at(3200, 3200), { kind: "terrain", height: 12.75 });
  assert.equal(at(0, 0), null);
  assert.equal(minimumHeight(sampler, 0, 0, eye), eye.eyeHeight);
  assert.equal(minimumHeight({ ...sampler, obstacleHeightAt: () => 9 }, x, z, eye), 9 + eye.eyeHeight);

  const world = (b, along, across) => b.object.localToWorld(new THREE.Vector3(along, 0, across));
  function checkDeck(b, sample, along, across) {
    const p = world(b, along, across);
    const surface = sample(p.x, p.z);
    assert.equal(surface?.kind, "bridge");
    const y = hit(b, p.x, p.z);
    assert.ok(Math.abs(surface.height - y) < 0.05, JSON.stringify({along, across, surface, y}));
    assert.ok(Math.abs(minimumHeight({ ...sampler, walkableSurfaceAt: sample }, p.x, p.z, eye) - y - eye.eyeHeight) < 0.05);
  }
  for (const side of [-1, 1]) {
    checkDeck(bridge, at, 0.5, side * 3.15);
    const outside = world(bridge, 0, side * 3.9);
    assert.equal(water(outside.x, outside.z), true);
    assert.equal(at(outside.x, outside.z), null);
    // Independent flat approach fixture abutting each end of the real model.
    const path = new THREE.Mesh(new THREE.PlaneGeometry(4, 7), stone);
    path.name = "causeway-sudi";
    path.rotation.order = "YXZ";
    path.rotation.set(-Math.PI / 2, bridge.object.rotation.y, 0);
    path.position.copy(world(bridge, side * 10, 0));
    path.position.y = 2.4;
    group.add(path);
  }
  const route = createWalkableSurfaceAt(terrain, [bridge.placed], 11000);
  for (const side of [-1, 1]) {
    const p = world(bridge, side * 8.55, 0.4);
    const approach = route(p.x, p.z);
    assert.equal(approach.kind, "causeway");
    assert.ok(Math.abs(approach.height - 2.4) < 1e-5);
    checkDeck(bridge, route, side * 8.45, 0.4);
    const q = world(bridge, side * 8.45, 0.4);
    assert.ok(Math.abs(route(q.x, q.z).height - approach.height) < 0.03);
  }
  const fallback = buildBridges(mats, terrain);
  const old = fallback.groups.find(b => b.id === "yingboqiao");
  const procedural = createWalkableSurfaceAt(terrain, [old.placed], 11000);
  for (const along of [-6, -3, 0, 3, 6]) checkDeck(old, procedural, along, 0);
  // Reproduce a real WASD descent, including the last step onto the path.
  const { CameraRig } = await load("controls/CameraRig");
  for (const b of [bridge, old]) {
    const sample = createWalkableSurfaceAt(terrain, [b.placed], 11000);
    for (const sign of [-1, 1]) {
      const camera = new THREE.PerspectiveCamera();
      const crest = world(b, 0, 0);
      const end = world(b, sign * (b === bridge ? 8.55 : 6), 0);
      camera.position.copy(crest);
      camera.position.y = sample(crest.x, crest.z).height + eye.eyeHeight;
      const target = end.clone();
      target.y = camera.position.y;
      camera.lookAt(target);
      const rig = Object.assign(Object.create(CameraRig.prototype), {
        camera, controls: { target }, sampler: { ...sampler, walkableSurfaceAt: sample },
        wasdEnabled: true, heldKeys: new Set(["w"]), mode: "eye", walkSpeed: 1,
      });
      const distance = Math.hypot(end.x - crest.x, end.z - crest.z);
      for (let i = 0; i < 60; i++) rig.applyWalk(distance * 1000 / 60);
      const expected = b === bridge ? 2.4 : hit(b, end.x, end.z);
      assert.ok(Math.abs(camera.position.y - expected - eye.eyeHeight) < 0.05, "WASD retained crest height");
      camera.position.copy(crest);
      camera.position.y = 15;
      rig.applyWalk(200);
      assert.equal(camera.position.y, 15, "free orbit must stay elevated");
    }
  }
  console.log("Passed model, fallback, edges, transitions, terrain, water, obstacles and misses");
  fallback.dispose();
  built.dispose();
} finally {
  await server.close();
}
