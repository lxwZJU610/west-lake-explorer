import assert from "node:assert/strict";
import { createServer } from "vite";

const server = await createServer({ configFile: false, server: {
  middlewareMode: true, hmr: false, watch: null,
} });
try {
  const { makeRng } = await server.ssrLoadModule("/src/vegetation/placement.ts");
  // Measured default layout before (fec0904) and after (113f58a) the lagoon.
  // A change in the number of draws on the island must not move later islands.
  for (const count of [0, 1, 6643, 11480, 20000]) {
    const main = makeRng(1339);
    const original = makeRng(1339);
    const lagoon = makeRng(1339);
    for (let i = 0; i < 28724; ++i) {
      const expected = original();
      assert.equal(main(), expected);
      assert.equal(lagoon(), expected);
    }
    const island = main.fork(6643);
    for (let i = 0; i < count; ++i) assert.equal(island(), lagoon());
    for (let i = 0; i < 6643; ++i) original();
    for (let i = 0; i < 20000; ++i) assert.equal(main(), original());
  }
  console.log("Xiaoyingzhou stream and following island draws match both reference layouts");
} finally {
  await server.close();
}
