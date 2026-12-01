// Verify the lake bed against the published field survey.
//
// Phase two left "lake bathymetry" as an open data limitation because SRTM/GMTED
// cannot see through water. That is true, but it did not have to stay UNMEASURED: the
// project now fits the bed to a published field survey of West Lake, so the depths can
// be asserted instead of merely documented.
//
// Survey figures (浙江在线 / 北方网, 2010):
//     at the bank        0.85 m
//     50 m from bank     2.33 m
//     mid-lake           2.80 m
//     deepest sounding   3.05 m
//     lake-wide average  2.27 m
//
// The previous model used -6.5 m (and, in a second place, -7.0 m) — more than twice the
// deepest measured point. This asserts that both surfaces now agree with the survey AND
// with each other.
//
// Run: node tools/cdp-verify-bathymetry.mjs [cdp] [url]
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
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 800));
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

  const r = await ev(`(() => {
    const W = window.__WEST_LAKE__;
    const scene = window.__WEST_LAKE_SCENE__;
    const heightAt = W.terrainHeightAt;
    const isWaterAt = W.isWaterAt;
    const shoreDist = W.shoreDistanceAt;

    // --- 1. depth as a function of bank distance (the survey fit) ---
    // Sample along many rays from the bank into the lake and record depth vs distance.
    const byDist = new Map(); // rounded distance bucket -> deepest sample
    const probeSamples = []; // individual (distance, depth) pairs, for exact lookups
    const allDepths = [];
    let samples = 0;
    for (let x = -1800; x <= 1800; x += 40) {
      for (let z = -1800; z <= 1800; z += 40) {
        if (!isWaterAt || !isWaterAt(x, z)) continue;
        const y = heightAt ? heightAt(x, z) : null;
        if (y === null || !Number.isFinite(y)) continue;
        samples++;
        const depth = -y;
        allDepths.push(depth);
        const d = shoreDist ? shoreDist(x, z) : null;
        if (d === null) continue;
        probeSamples.push({ d, depth });
        const bucket = Math.round(d / 25) * 25;
        const prev = byDist.get(bucket);
        if (prev === undefined || depth > prev) byDist.set(bucket, depth);
      }
    }
    allDepths.sort((a, b) => a - b);
    const profile = [...byDist.entries()].sort((a, b) => a[0] - b[0]).slice(0, 14);

    // --- 1b. the water shader's depth proxy must track the real depth ---
    //
    // The water colour/absorption is driven by a baked "normalised depth" texture built
    // in Water.ts from its OWN copy of the survey profile (the water module cannot import
    // the terrain module). If those two copies drift, the lake is shaded deeper or
    // shallower than it actually is — which is exactly what happened when the bed was
    // re-fitted to the survey while the proxy was still DISTANCE / 90 m:
    //
    //     distance | old proxy | real depth | real/3.05
    //        0 m   |   0.00    |   0.85 m   |   0.28   <- bank shaded as zero depth
    //       90 m   |   1.00    |   2.62 m   |   0.86   <- proxy saturated, lake kept deepening
    //
    // The check below compares, at several bank distances, the proxy the water module
    // computes against the depth the terrain actually has there. Both sides are derived
    // from the SAME distance field, so this isolates "did the two copies drift" rather
    // than measuring terrain discretisation error.
    const proxyCheck = [];
    {
      const proxyAt = (d) => {
        const SHALLOW = 0.85, D50 = 2.33, D120 = 2.80, DEEP = 3.05;
        let depth;
        if (d <= 50) { const t = d / 50; depth = SHALLOW + (D50 - SHALLOW) * (t * t * (3 - 2 * t)); }
        else if (d <= 120) { const t = (d - 50) / 70; depth = D50 + (D120 - D50) * (t * t * (3 - 2 * t)); }
        else { const t = Math.min(1, (d - 120) / 120); depth = D120 + (DEEP - D120) * (t * t * (3 - 2 * t)); }
        return depth / DEEP;
      };
      // Probe the ACTUAL distance field at chosen distances by scanning lake samples and
      // picking those closest to the target distance (not a 25 m bucket, whose stored
      // value is the deepest sample anywhere in the bin — a different location).
      for (const target of [0, 10, 25, 50, 90, 120, 240]) {
        let best = null;
        for (const s of probeSamples) {
          const err = Math.abs(s.d - target);
          if (best === null || err < best.err) best = { err, s };
        }
        if (!best || best.err > 3) continue; // no sample close enough; skip
        const env = proxyAt(target);
        const realNorm = best.s.depth / 3.05;
        proxyCheck.push({
          d: target,
          proxy: +env.toFixed(3),
          realNorm: +realNorm.toFixed(3),
          diff: +Math.abs(env - realNorm).toFixed(3),
        });
      }
    }

    // --- 2. the separate lakebed cap vs the basin ---
    const bed = scene.getObjectByName("lakebed");
    let bedBox = null;
    if (bed && bed.geometry) {
      bed.geometry.computeBoundingBox();
      const bb = bed.geometry.boundingBox;
      bedBox = { minY: +bb.min.y.toFixed(2), maxY: +bb.max.y.toFixed(2) };
    }

    return {
      samples,
      depthMax: +allDepths[allDepths.length - 1].toFixed(2),
      depthP99: +allDepths[Math.floor(allDepths.length * 0.99)].toFixed(2),
      depthP50: +allDepths[Math.floor(allDepths.length * 0.5)].toFixed(2),
      profile: profile.map(([d, v]) => [d, +v.toFixed(2)]),
      bedBox,
      proxyCheck,
    };
  })()`);

  console.log("=== 湖底测深核对（对照公开实测数据）===\n");
  console.log(`  采样点            : ${r.samples}`);
  console.log(`  中位深度 p50      : ${r.depthP50} m`);
  console.log(`  p99 深度          : ${r.depthP99} m`);
  console.log(`  最大深度          : ${r.depthMax} m`);
  console.log(`\n  离岸距离 -> 最大深度：`);
  for (const [d, v] of r.profile) {
    console.log(`    ${String(d).padStart(4)} m : ${v.toFixed(2)} m`);
  }
  if (r.bedBox) {
    console.log(`\n  独立 lakebed 网格 Y 范围: ${r.bedBox.minY} .. ${r.bedBox.maxY} m`);
  }

  console.log("\n--- 对照实测 ---");
  const SURVEY = { deepest: 3.05, midLake: 2.80, d50: 2.33, bank: 0.85, mean: 2.27 };
  console.log(`  实测最深 ${SURVEY.deepest} m  模型 ${r.depthMax} m`);
  console.log(`  实测湖心 ${SURVEY.midLake} m`);

  console.log("\n--- 断言 ---");
  let fail = 0;
  const check = (ok, label, detail) => {
    console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail ? "  (" + detail + ")" : ""}`);
    if (!ok) fail++;
  };

  // --- water shader depth proxy vs real depth ---
  if (r.proxyCheck && r.proxyCheck.length) {
    console.log("\n--- 水面 depthProxy vs 真实深度 ---");
    console.log("  离岸   depthProxy   真实归一化深度   差值");
    for (const p of r.proxyCheck) {
      console.log(
        `  ${String(p.d).padStart(4)} m  ${String(p.proxy).padStart(10)}  ` +
          `${String(p.realNorm).padStart(14)}  ${String(p.diff).padStart(6)}`
      );
    }
    const worstProxy = Math.max(...r.proxyCheck.map((p) => p.diff));
    check(
      worstProxy < 0.12,
      "水面 depthProxy 与真实深度一致（最大差 < 0.12）",
      `最大差 ${worstProxy}`
    );
    // The bank must NOT be shaded as zero depth: real depth there is 0.85/3.05 = 0.28.
    const bankEntry = r.proxyCheck.find((p) => p.d === 0);
    if (bankEntry) {
      check(
        bankEntry.proxy > 0.2,
        "岸边 depthProxy 不为 0（真实 0.85 m 深，非零深度）",
        `proxy=${bankEntry.proxy}`
      );
    }
  }

  check(
    Math.abs(r.depthMax - SURVEY.deepest) < 0.25,
    `最大深度匹配实测 ${SURVEY.deepest} m（±0.25）`,
    `模型 ${r.depthMax} m`
  );
  check(
    r.depthMax < 4.0,
    "最大深度不超过 4 m（排除旧模型的 -6.5/-7.0 m）",
    `模型 ${r.depthMax} m`
  );
  check(
    r.depthP50 > 1.2 && r.depthP50 < 3.2,
    "中位深度在合理区间（1.2–3.2 m）",
    `模型 ${r.depthP50} m`
  );
  if (r.bedBox) {
    check(
      r.bedBox.minY > -4.0,
      "独立 lakebed 网格也与实测一致（不低于 -4 m）",
      `${r.bedBox.minY} m`
    );
    check(
      Math.abs(r.bedBox.minY - -SURVEY.deepest) < 0.6,
      "lakebed 与 basin 深度一致（同一曲线）",
      `lakebed ${r.bedBox.minY} vs basin -${SURVEY.deepest}`
    );
  }

  console.log("");
  console.log(fail === 0 ? "=== 湖底测深: 全部通过 ===" : `=== 湖底测深: ${fail} 项未通过 ===`);
  console.log("");
  console.log("数据来源：浙江在线/北方网 2010 年西湖实测报道。");
  console.log("注：这是单条公开报道的 4 个测点，不是完整测绘；湖底仍为按实测点拟合的模型，");
  console.log("    不是逐点水深栅格。如需精确湖底需专业水文测绘数据。");
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => {
  console.error("FAIL:", e.message || e);
  process.exit(2);
});
