import assert from "node:assert/strict";
import * as THREE from "three";
import { createServer } from "vite";

const server = await createServer({ configFile: false, server: {
  middlewareMode: true, hmr: false, watch: null,
} });
try {
  const { islandShadowReuse } = await server.ssrLoadModule("/src/lighting/IslandShadowReuse.ts");
  const scene = new THREE.Scene();
  const sun = new THREE.DirectionalLight();
  sun.castShadow = true;
  sun.shadow.map = new THREE.WebGLRenderTarget(64, 64);
  scene.add(sun, sun.target);
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(235, 6, 458);
  const renderer = {
    clippingPlanes: [],
    shadowMap: { enabled: true, autoUpdate: true, type: THREE.PCFShadowMap },
  };
  const geometry = new THREE.BoxGeometry();
  const material = new THREE.MeshBasicMaterial();
  const lod = new THREE.LOD();
  lod.name = "xiaoying-north";
  lod.position.set(249, 0, 427);
  for (const distance of [0, 178]) {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = true;
    lod.addLevel(mesh, distance, .08);
  }
  const trees = new THREE.InstancedMesh(geometry, material, 2);
  trees.castShadow = true;
  scene.add(lod, trees);
  const cache = islandShadowReuse(scene, sun);
  let checks = 0;
  function expect(reuse, reason) {
    scene.updateMatrixWorld(true);
    camera.updateMatrixWorld(true);
    cache.begin(renderer, camera);
    assert.equal(!sun.shadow.autoUpdate, reuse, reason);
    cache.finish();
    assert(sun.shadow.autoUpdate && renderer.shadowMap.autoUpdate);
    checks++;
  }
  function refresh(reason) {
    expect(false, reason);
    expect(true, reason + " after fresh render");
  }
  refresh("cold start");
  camera.position.x += .16;
  expect(true, "fixed shadow target and same casters");
  trees.instanceMatrix.needsUpdate = true;
  refresh("new instance transforms");
  trees.count = 1;
  refresh("changed distance band");
  trees.visible = false;
  refresh("visibility");
  trees.visible = true;
  refresh("return to view");
  sun.position.x += .5;
  refresh("sun angle");
  sun.target.position.z += .01;
  refresh("shadow target");
  sun.shadow.camera.zoom = 2;
  sun.shadow.camera.updateProjectionMatrix();
  refresh("light projection");
  sun.shadow.mapSize.set(1024, 1024);
  refresh("resolution");
  camera.layers.enable(5);
  refresh("layer mask");
  geometry.attributes.position.needsUpdate = true;
  refresh("geometry");
  material.alphaTest = .5;
  material.alphaMap = new THREE.Texture();
  refresh("cutout");
  material.alphaMap.offset.set(.15, .2);
  refresh("cutout transform");
  camera.position.set(204, 7, 643);
  refresh("switch to far building LOD");
  assert.equal(lod.getCurrentLevel(), 1);
  camera.position.set(235, 6, 458);
  refresh("return to near building LOD");
  assert.equal(lod.getCurrentLevel(), 0);
  for (const position of [[22,4,1436], [139,5,-272], [235,460,458]]) {
    camera.position.set(...position);
    expect(false, "outside local pass");
    expect(false, "no reuse outside local pass");
  }
  camera.position.set(235,6,458);
  refresh("re-enter island");
  renderer.shadowMap.enabled = false;
  expect(false, "low tier");
  renderer.shadowMap.enabled = true;
  refresh("enable shadows");
  sun.visible = false;
  expect(false, "night");
  sun.visible = true;
  refresh("day");
  sun.shadow.needsUpdate = true;
  expect(false, "explicit refresh");
  sun.shadow.needsUpdate = false;
  refresh("re-armed");
  cache.invalidate();
  refresh("context restore");
  trees.customDepthMaterial = new THREE.MeshDepthMaterial();
  expect(false, "unsupported custom depth");
  expect(false, "unsupported custom depth remains live");
  console.log(checks, "shadow invalidation and boundary checks passed");
} finally {
  await server.close();
}
