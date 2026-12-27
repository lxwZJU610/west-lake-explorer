import assert from "node:assert/strict";
import { createServer } from "vite";

const server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, watch: null } });
try {
  const { bootQuality, smallTouch } = await server.ssrLoadModule("/src/core/bootQuality.ts");
  const data = new Map();
  const storage = () => ({
    getItem: k => data.get(k) ?? null,
    setItem: (k, v) => data.set(k, v),
    removeItem: k => data.delete(k),
  });
  const check = (query, name, safe = false, store = storage) =>
    assert.deepEqual(bootQuality(query, () => "medium", store), { name, safe }, query);
  check("?quality=low", "low");
  check("", "medium");
  check("?quality=high&remember=1", "high");
  check("?safe=0&safe=1&quality=high&remember=1", "low", true);
  check("?quality=low", "low");
  check("", "high");
  check("?quality=auto", "medium");
  assert.equal(data.size, 0);
  data.set("westlake.quality.v1", "broken");
  check("", "medium");
  const denied = () => { throw Error("storage denied"); };
  check("", "medium", false, denied);
  check("?quality=high&remember=1", "high", false, denied);
  check("?quality=auto", "medium", false, denied);
  assert(smallTouch(true, 390, 844) && smallTouch(true, 844, 390));
  assert(!smallTouch(false, 390, 844) && !smallTouch(true, 1914, 653));
  console.log("Boot quality priorities, storage and touch checks passed");
} finally {
  await server.close();
}
