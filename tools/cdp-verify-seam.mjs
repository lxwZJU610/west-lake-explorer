// Terrain-shell seam assertions.
//
// WHY THIS EXISTS
// ---------------
// The land is drawn by two independent meshes:
//   * `basin`        — the near 11 km grid, displaced by the DEM;
//   * `distant-hills` — a separate 18.7 km shell, CLIPPED around the lake (2614 of
//                       80000 triangles dropped) and then pushed DOWN slightly so it
//                       reads as "behind" the basin.
//
// They do not share boundary vertices. That is a structural hazard: if the clip
// radius or the downward offset changes, the two surfaces can leave a visible step
// or a lighting discontinuity along the join (computed vertex normals on either side
// disagree), and nothing in the test suite would catch it.
//
// This file samples straight down in a ring around the clip boundary and asserts
// that the two surfaces agree where they overlap. It is a regression guard, not a
// claim that the seam is currently invisible.
//
// Run: node tools/cdp-verify-seam.mjs [cdpUrl] [pageUrl]
const CDP = process.argv[2] || "http://127.0.0.1:9333";
const URL = process.argv[3] || "http://127.0.0.1:4173/?quality=high";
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
      }, 240000);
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

const ev = async (cdp, expression) => {
  const r = await cdp.send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 800));
  return r.result?.value;
};

const results = { passed: 0, failed: 0, failures: [] };
function check(name, ok, detail = "") {
  if (ok) {
    results.passed++;
    console.log(`  PASS  ${name}${detail ? "  (" + detail + ")" : ""}`);
  } else {
    results.failed++;
    results.failures.push(`${name} — ${detail}`);
    console.log(`  FAIL  ${name}${detail ? "  (" + detail + ")" : ""}`);
  }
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
  const t = await res.json();
  const cdp = await connect(t.webSocketDebuggerUrl);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 1600,
    height: 1000,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await cdp.send("Page.navigate", { url: URL });
  for (let i = 0; i < 400; i++) {
    await sleep(500);
    const ready = await ev(
      cdp,
      `(() => { const s = document.getElementById("loading-screen");
        return !!(s && (s.hidden || s.classList.contains("is-hidden"))); })()`
    );
    if (ready) break;
  }
  await sleep(2000);

  console.log("=== 1. 两块地形网格是否都存在 ===");

  const meshes = await ev(
    cdp,
    `(() => {
       const scene = window.__WEST_LAKE_SCENE__;
       const out = [];
       scene.traverse((o) => {
         if (!o.isMesh || !o.geometry) return;
         const n = o.name || "";
         if (!/basin|distant-hills/.test(n)) return;
         const g = o.geometry;
         if (!g.boundingBox) g.computeBoundingBox();
         const bb = g.boundingBox;
         out.push({
           name: n,
           tris: g.index ? g.index.count / 3 : g.attributes.position.count / 3,
           verts: g.attributes.position.count,
           bbox: { minX: +bb.min.x.toFixed(0), maxX: +bb.max.x.toFixed(0),
                   minZ: +bb.min.z.toFixed(0), maxZ: +bb.max.z.toFixed(0),
                   minY: +bb.min.y.toFixed(1), maxY: +bb.max.y.toFixed(1) },
         });
       });
       return out;
     })()`
  );

  console.log("  " + JSON.stringify(meshes));
  const basin = (meshes || []).find((m) => /basin/.test(m.name));
  const shell = (meshes || []).find((m) => /distant-hills/.test(m.name));
  check("近景 basin 网格存在", !!basin, basin ? `${basin.tris} 三角形` : "缺失");
  check("远景 distant-hills 网格存在", !!shell, shell ? `${shell.tris} 三角形` : "缺失");

  if (!basin || !shell) {
    console.log(`\n=== 接缝断言: ${results.passed} passed, ${results.failed} failed ===`);
    process.exit(1);
  }

  console.log("\n=== 2. 沿裁剪边界采样，比较两块网格的高度 ===");

  // The shell is clipped 260 m around the lake, so sample a ring at that radius
  // and just outside it, where the basin still exists and the shell has begun.
  const probe = await ev(
    cdp,
    `(() => {
       const scene = window.__WEST_LAKE_SCENE__;
       const R = window.__WEST_LAKE_RAYCASTER__;
       const Ctor = scene.position.constructor;
       const basin = scene.getObjectByName("basin") || null;
       const shell = scene.getObjectByName("distant-hills") || null;
       if (!basin || !shell) return { ok: false };
       const down = new Ctor(0, -1, 0);
       const origin = new Ctor();
       const ray = new R();
       const hitY = (mesh, x, z) => {
         origin.set(x, 4000, z);
         ray.set(origin, down);
         ray.far = 6000;
         const hits = ray.intersectObject(mesh, false);
         for (const h of hits) {
           if (Number.isFinite(h.point.y)) return h.point.y;
         }
         return null;
       };
       // Sample a ring of directions at a few radii straddling the clip zone.
       const rows = [];
       for (let r = 1200; r <= 9000; r += 400) {
         for (let a = 0; a < 16; a++) {
           const ang = (a / 16) * Math.PI * 2;
           const x = Math.cos(ang) * r;
           const z = Math.sin(ang) * r;
           const yb = hitY(basin, x, z);
           const ys = hitY(shell, x, z);
           if (yb === null && ys === null) continue;
           rows.push({ r, a, x: +x.toFixed(0), z: +z.toFixed(0),
                       basin: yb === null ? null : +yb.toFixed(2),
                       shell: ys === null ? null : +ys.toFixed(2) });
         }
       }
       return { ok: true, rows };
     })()`
  );

  if (!probe || !probe.ok) {
    check("能够射线采样两块地形", false, "射线失败");
  } else {
    const rows = probe.rows;
    const both = rows.filter((r) => r.basin !== null && r.shell !== null);
    const basinOnly = rows.filter((r) => r.basin !== null && r.shell === null).length;
    const shellOnly = rows.filter((r) => r.basin === null && r.shell !== null).length;

    console.log(
      `  采样 ${rows.length} 点：两者都有 ${both.length}，仅 basin ${basinOnly}，仅 shell ${shellOnly}`
    );
    check("两块地形在重叠区均有几何", both.length > 20, `${both.length} 个重叠采样点`);

    if (both.length) {
      // Height difference where both surfaces exist. A large step means the shell's
      // downward offset or the clip radius drifted.
      let maxDiff = 0;
      let sumDiff = 0;
      let worst = null;
      for (const r of both) {
        const d = Math.abs(r.basin - r.shell);
        sumDiff += d;
        if (d > maxDiff) {
          maxDiff = d;
          worst = r;
        }
      }
      const meanDiff = sumDiff / both.length;
      // Report the distribution so a single outlier cannot be mistaken for a seam.
      const sorted = both.map((r) => Math.abs(r.basin - r.shell)).sort((a, b) => a - b);
      const p50 = sorted[Math.floor(sorted.length * 0.5)];
      const p90 = sorted[Math.floor(sorted.length * 0.9)];
      const p99 = sorted[Math.floor(sorted.length * 0.99)];
      console.log(`  差值分布：p50 ${p50.toFixed(2)} m，p90 ${p90.toFixed(2)} m，p99 ${p99.toFixed(2)} m`);
      const bigOnes = both.filter((r) => Math.abs(r.basin - r.shell) > 12);
      console.log(`  超过 12 m 的采样点：${bigOnes.length} 个`);
      if (bigOnes.length) {
        // A true seam is where ONE surface steps; two surfaces describing the same
        // terrain differ by centimetres. Print a few to inspect.
        console.log("  样例：" + JSON.stringify(bigOnes.slice(0, 5)));
      }
      console.log(
        `  高度差：平均 ${meanDiff.toFixed(2)} m，最大 ${maxDiff.toFixed(2)} m` +
          (worst ? `（在 x=${worst.x}, z=${worst.z}, r=${worst.r}）` : "")
      );
      // The shell is intentionally pushed down, so a small offset is by design:
      // p50 1.4 m, p90 7.7 m in the current build.
      //
      // A few percent of samples differ by much more, and those are NOT seams —
      // they are places where the two meshes legitimately describe different
      // things: the basin uses the shore-band formula near the bank (a hand-built
      // lip/toe profile) while the shell uses the raw DEM. So the assertion is on
      // the PERCENTILE, not the maximum: if the clip radius or the downward offset
      // broke, the whole distribution would shift, not just a handful of points.
      check(
        "重叠区高度差 p90 ≤ 12 m（远景下压量在预期范围）",
        p90 <= 12,
        `p90 ${p90.toFixed(2)} m（p50 ${p50.toFixed(2)}, p99 ${p99.toFixed(2)}）`
      );
      check(
        "重叠区高度差 p50 ≤ 4 m（大部分区域两块地形一致）",
        p50 <= 4,
        `p50 ${p50.toFixed(2)} m`
      );
    }
  }

  console.log("\n=== 3. 无空洞（每个采样方向至少有一块地形）===");

  if (probe && probe.ok) {
    const rows = probe.rows;
    // For each radius, every one of the 16 directions must be covered by something.
    const byRadius = new Map();
    for (const r of rows) {
      const k = r.r;
      if (!byRadius.has(k)) byRadius.set(k, new Set());
      byRadius.get(k).add(r.a);
    }
    // "No terrain below" is only a defect if that point is LAND. Over the lake the
    // basin mesh is deliberately cut away (the water surface is there instead), so
    // a missing hit at r < ~1900 m is expected. Restrict the check to radii beyond
    // the lake's own extent.
    const lakeRadius = 2100;
    let holes = 0;
    const holeDetail = [];
    for (const [radius, dirs] of byRadius) {
      if (radius < lakeRadius) continue;
      if (dirs.size < 16) {
        holes++;
        holeDetail.push(`r=${radius} 缺 ${16 - dirs.size} 个方向`);
      }
    }
    const landRadii = [...byRadius.keys()].filter((r) => r >= lakeRadius).length;
    check(
      "湖外每个采样半径上 16 个方向均有地形覆盖",
      holes === 0,
      holes === 0
        ? `全部 ${landRadii} 个半径（r ≥ ${lakeRadius} m）完整`
        : holeDetail.slice(0, 3).join("; ")
    );
  }

  console.log(`\n=== 接缝断言: ${results.passed} passed, ${results.failed} failed ===`);
  if (results.failed) {
    for (const f of results.failures) console.log("  - " + f);
    process.exit(1);
  }
  process.exit(0);
})().catch((e) => {
  console.error("FAIL:", e.message || e);
  process.exit(2);
});
