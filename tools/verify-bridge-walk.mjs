import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "vite";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

const server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, watch: null } });
try {
  const load = path => server.ssrLoadModule("/src/" + path + ".ts");
  const { minimumHeight, VIEW_MODES } = await load("controls/ViewConstraints");
  const { buildBridges, sampleBridgeDeckHeight } = await load("buildings/Bridges");
  const { isWater } = await load("core/geo");
  const { LAKE_SHORELINE: lake } = await load("data/geodata.generated");
  const water = (x, z) => isWater(x, z, lake.outer, lake.holes);
  const stone = new THREE.MeshStandardMaterial();
  const mats = { dressedStone: () => stone, paving: () => stone };
  const bytes = await readFile("public/models/yingbo-bridge-study.glb");
  const { scene } = await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length), "");
  const terrain = { heightAt: () => -2, isWaterAt: water };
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
    heightAt: (a, b) => sampleBridgeDeckHeight(bridge.placed, a, b),
    isWaterAt: water, obstacleHeightAt: () => 0,
  };
  const actual = minimumHeight(sampler, x, z, eye);
  console.log({ deck, actual, expected: deck + eye.eyeHeight });
  // Centre falls on a tile joint. Allow the depth of the joint.
  assert.ok(Math.abs(actual - (deck + eye.eyeHeight)) < 0.05, "camera dropped below Yingbo paving");
  built.dispose();
} finally {
  await server.close();
}
