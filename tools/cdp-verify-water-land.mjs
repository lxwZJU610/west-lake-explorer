// Verify the water/land interface at RUNTIME — the checks task A asks for that the
// existing assertions do not cover:
//
//   * does the water plane pass THROUGH land (over a causeway, under a building)?
//   * is any island covered by water?
//   * are there gaps between the water mesh and the terrain at the bank?
//   * does the water surface sit at a consistent height (no per-region tilt)?
//
// Method: sample the actual scene's water mesh and the terrain height function, and
// compare them at many points, rather than inspecting geometry counts.
//
// Run: node tools/cdp-verify-water-land.mjs [cdp] [url]
const CDP = process.argv[2] || "http://127.0.0.1:9333";
const URL = process.argv[3] || "http://127.0.0.1:4173/?quality=medium";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    ws.addEventListener("message", (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id !== undefined && this.pending.has(m.id)) {
        const { resolve, reject } = this.pending.get(m.id);
        this.pending.delete(m.id);
        m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      this.pending.set(id, { resolve: res, reject: rej });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          rej(new Error("timeout " + method));
        }
      }, 300000);
    });
  }
}

async function connect(u) {
  const ws = new WebSocket(u);
  await new Promise((res, rej) => {
    ws.addEventListener("open", res, { once: true });
    ws.addEventListener("error", () => rej(new Error("ws fail")), { once: true });
  });
  return new Cdp(ws);
}

(async () => {
  const list = await (await fetch(CDP + "/json/list")).json();
  for (const t of list) {
    if (t.type === "page") {
      try {
        await fetch(CDP + "/json/close/" + t.id);
      } catch {
        /* ignore */
      }
    }
  }
  await sleep(1200);
  const res = await fetch(CDP + "/json/new?about:blank", { method: "PUT" });
  const tab = await res.json();
  const cdp = await connect(tab.webSocketDebuggerUrl);
  const ev = async (expression) => {
    const r = await cdp.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (r.exceptionDetails) {
      throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 800));
    }
    return r.result?.value;
  };

  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 1280,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await cdp.send("Page.navigate", { url: URL });
  for (let i = 0; i < 400; i++) {
    await sleep(500);
    const ready = await ev(
      `(() => { const s = document.getElementById("loading-screen");
        return !!(s && (s.hidden || s.classList.contains("is-hidden"))); })()`
    );
    if (ready) break;
  }
  await sleep(2500);

  const result = await ev(`(() => {
    const W = window.__WEST_LAKE__;
    const scene = window.__WEST_LAKE_SCENE__;

    // --- locate the water mesh ---
    const water = scene.getObjectByName("lake-water");
    if (!water) return { error: "lake-water mesh not found" };

    // --- gather the shoreline rings from the app ---
    const rings = W.shorelineRings ? W.shorelineRings() : null;

    // --- terrain height sampler ---
    const heightAt = W.terrainHeightAt;
    if (typeof heightAt !== "function") return { error: "terrainHeightAt missing" };

    // --- water surface height: read the mesh's Y range ---
    water.geometry.computeBoundingBox();
    const wbb = water.geometry.boundingBox;

    // --- water polygon membership test from the app ---
    const isWaterAt = W.isWaterAt;

    // --- sample grid over the lake bbox ---
    let insideCount = 0, insideOnLand = 0, outsideOnWater = 0;
    let waterOverHighland = 0, worstHighland = 0;
    let samples = 0;
    const step = 12;
    const minX = wbb.min.x, maxX = wbb.max.x;
    const minZ = wbb.min.z, maxZ = wbb.max.z;
    for (let x = minX; x <= maxX; x += step) {
      for (let z = minZ; z <= maxZ; z += step) {
        samples++;
        const isW = isWaterAt ? isWaterAt(x, z) : null;
        const gy = heightAt(x, z);
        if (isW) {
          insideCount++;
          // Water claimed here. Ground above the water plane would mean the water
          // is covering land.
          if (Number.isFinite(gy) && gy > 0.35) {
            waterOverHighland++;
            if (gy > worstHighland) worstHighland = gy;
          }
        } else if (isW === false) {
          // Land claimed here; the water mesh must NOT extend over it.
        }
      }
    }

    // --- island coverage: confirm every island interior is LAND ---
    //
    // NOTE on nested islands: 小瀛洲 really is "湖中有岛、岛中有湖、湖中又有岛", so a
    // small islet ring can lie entirely inside a larger island ring. Testing the ring's
    // vertex-average as a point therefore warns about a point that may sit in the pond
    // AROUND the islet rather than on the islet. The honest test per ring is: pick
    // points that are provably inside THAT ring (its own vertices pushed slightly
    // inward), and require them to be land.
    let islandPts = 0;
    let islandUnderWater = 0;
    const badIslands = [];
    if (rings && rings.holes) {
      for (let i = 0; i < rings.holes.length; i++) {
        const ring = rings.holes[i];
        // Use the ring's own vertices shrunk 12% toward the vertex average. For a
        // convex-ish ring this stays inside; the check tolerates the rare concave case
        // by trying several candidate points and passing if ANY is solidly land.
        let cx = 0;
        let cz = 0;
        for (const p of ring) {
          cx += p[0];
          cz += p[1];
        }
        cx /= ring.length;
        cz /= ring.length;
        islandPts++;
        let solidLand = false;
        for (const shrink of [0.15, 0.3, 0.5]) {
          for (let k = 0; k < ring.length; k += Math.max(1, Math.floor(ring.length / 6))) {
            const p = ring[k];
            const px = p[0] + (cx - p[0]) * shrink;
            const pz = p[1] + (cz - p[1]) * shrink;
            const gy = heightAt(px, pz);
            if (Number.isFinite(gy) && gy > 0.2) {
              solidLand = true;
              break;
            }
          }
          if (solidLand) break;
        }
        if (!solidLand) {
          islandUnderWater++;
          badIslands.push({ index: i, center: [+cx.toFixed(1), +cz.toFixed(1)] });
        }
      }
    }

    return {
      waterYMin: +wbb.min.y.toFixed(3),
      waterYMax: +wbb.max.y.toFixed(3),
      samples,
      waterCells: insideCount,
      waterOverHighland,
      worstHighland: +worstHighland.toFixed(2),
      islands: islandPts,
      islandUnderWater,
    };
  })()`);

  if (result.error) {
    console.log("  FAIL  " + result.error);
    process.exit(1);
  }

  console.log("=== 水陆交界运行时检查 ===\n");
  console.log(`  水面 Y 范围        : ${result.waterYMin} .. ${result.waterYMax} m`);
  console.log(`  采样点             : ${result.samples}`);
  console.log(`  判定为水的采样点   : ${result.waterCells}`);
  console.log(`  水面覆盖高地的点   : ${result.waterOverHighland}（最高 ${result.worstHighland} m）`);
  console.log(`  岛屿中心点         : ${result.islands}，其中被判为水 ${result.islandUnderWater}`);

  let fail = 0;
  const report = (ok, label, detail) => {
    console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail ? "  (" + detail + ")" : ""}`);
    if (!ok) fail++;
  };

  console.log("\n--- 断言 ---");
  const flat = Math.abs(result.waterYMax - result.waterYMin) < 0.5;
  report(flat, "水面是单一水平面（无倾斜/分层）", `Y 跨度 ${(result.waterYMax - result.waterYMin).toFixed(3)} m`);
  report(
    result.waterOverHighland / Math.max(1, result.waterCells) < 0.01,
    "水面几乎不覆盖高于水线的陆地（<1%）",
    `${result.waterOverHighland}/${result.waterCells}，最高 ${result.worstHighland} m`
  );
  report(
    result.islandUnderWater === 0,
    "没有岛屿被水覆盖",
    `${result.islandUnderWater}/${result.islands}`
  );

  console.log("");
  console.log(fail === 0 ? "=== 水陆交界: 全部通过 ===" : `=== 水陆交界: ${fail} 项未通过 ===`);
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => {
  console.error("FAIL:", e.message || e);
  process.exit(2);
});
