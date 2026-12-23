// Exercise the same two terrain layers used by the tower and hillside planting.
import assert from "node:assert/strict";
import * as THREE from "three";
import { createServer } from "vite";

const server = await createServer({
  configFile: false, appType: "custom",
  server: { middlewareMode: true, hmr: false, watch: null },
});
try {
  const { landmarkSurface } = await server.ssrLoadModule("/src/vegetation/placement.ts");
  const group = new THREE.Group();
  function plane(name, height) {
    const g = new THREE.PlaneGeometry(4, 4, 2, 2);
    g.rotateX(-Math.PI / 2);
    for (let i = 0; i < 9; i++) g.attributes.position.setY(i, height);
    const mesh = new THREE.Mesh(g);
    mesh.name = name;
    group.add(mesh);
    return g;
  }
  plane("basin", 10);
  const shell = plane("distant-hills", 30);
  const triangles = Array.from(shell.index.array);
  // Remove the first half of one cell and the second half of its neighbour.
  shell.setIndex(triangles.slice(3, 9).concat(triangles.slice(12)));
  shell.attributes.position.setY(8, 50);
  const at = landmarkSurface(group);
  assert.equal(at(-1.5, -1.5), 10);
  assert.equal(at(-0.5, -0.5), 30);
  assert.equal(at(0.5, -1.5), 30);
  assert.equal(at(1.5, -0.5), 10);
  assert.equal(at(1.5, 1.5), 40);
  assert.equal(at(1.5, 1.5, 52), 52);
  assert.equal(at(-1.5, -1.5, 15), 15);
  console.log("7 hillside surface checks passed");
} finally {
  await server.close();
}
