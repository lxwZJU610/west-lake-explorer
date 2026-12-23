// Run with Node 22.18+ from the project root.
import assert from "node:assert/strict";
import { Scene, PerspectiveCamera, Vector3 } from "three";
import { createPlanarReflection } from "../src/water/PlanarReflection.ts";

const views = [];
const renderer = {
  domElement: { width: 800, height: 600 },
  getRenderTarget: () => null,
  xr: { enabled: false },
  shadowMap: { autoUpdate: true },
  state: { buffers: { depth: { setMask() {} } } },
  clear() {},
  setRenderTarget() {},
  render(_, camera) {
    views.push(camera.position.toArray());
    assert.ok(camera.getWorldDirection(new Vector3()).y > 0);
  },
};
const scene = new Scene();
const camera = new PerspectiveCamera(60, 4 / 3, 0.1, 1000);
camera.position.set(11, 16, 25);
camera.lookAt(0, 3, 0);
const lake = createPlanarReflection(renderer, { updateIntervalMs: 0 }, 3);
const draw = (sun = 1) => lake.update(renderer, scene, camera, 0x8899aa, sun);
draw();
assert.deepEqual(views, [[11, -10, 25]]);
assert.equal(lake.renderTarget.depthBuffer, true);
assert.equal(renderer.shadowMap.autoUpdate, true);
draw();
assert.equal(views.length, 1, "reuse an unchanged view");
draw(2);
assert.equal(views.length, 2, "stationary lighting change");
camera.zoom = 2;
draw(2);
assert.equal(views.length, 3, "zoom change");
lake.setEnabled(false);
draw();
assert.equal(views.length, 3);
lake.setEnabled(true);
draw(2);
assert.equal(views.length, 4, "refresh after enabling reflections");
lake.dispose();
console.log("Planar reflection checks passed");
