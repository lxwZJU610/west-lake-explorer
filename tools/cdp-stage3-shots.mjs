// Stage-three audit / acceptance shots for the four subjects named in the brief:
// 雷峰塔, 苏堤, 断桥, 三潭印月 — each at NEAR and MID range.
//
// The cameras are derived from the live scene (POI anchors, landmark bounding
// boxes) rather than typed in, so a shot always frames the real geometry even
// after the models change.
//
// Usage: node tools/cdp-stage3-shots.mjs [cdpUrl] [pageUrl] [outDir]
import fs from "node:fs";
import path from "node:path";

const CDP = process.argv[2] || "http://127.0.0.1:9333";
const URL = process.argv[3] || "http://127.0.0.1:4173/?quality=high";
const OUT = process.argv[4] || "artifacts/stage3";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.h = new Map();
    ws.addEventListener("message", (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id !== undefined && this.pending.has(m.id)) {
        const { resolve, reject } = this.pending.get(m.id);
        this.pending.delete(m.id);
        m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
      } else if (m.method && this.h.has(m.method)) for (const f of this.h.get(m.method)) f(m.params);
    });
  }
  on(m, f) {
    if (!this.h.has(m)) this.h.set(m, []);
    this.h.get(m).push(f);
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
      }, 180000);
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
    results.failures.push(`${name}${detail ? " — " + detail : ""}`);
    console.log(`  FAIL  ${name}${detail ? "  (" + detail + ")" : ""}`);
  }
}

// Measures a named subtree: world bbox, triangle count, mesh count.
const MEASURE = `
window.__SUBJ__ = function (name) {
  var root = window.__WEST_LAKE_SCENE__.getObjectByName(name);
  if (!root) return { missing: true, name: name };
  root.updateWorldMatrix(true, true);
  var min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  var tris = 0, meshes = 0, mats = {};
  root.traverse(function (o) {
    if (!o.isMesh || !o.geometry) return;
    meshes++;
    var g = o.geometry;
    tris += g.index ? g.index.count / 3 : g.attributes.position.count / 3;
    var m = o.material;
    if (m) mats[m.name || m.type] = (mats[m.name || m.type] || 0) + 1;
    var pos = g.attributes.position;
    var e = o.matrixWorld.elements;
    for (var i = 0; i < pos.count; i++) {
      var x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      var wx = e[0] * x + e[4] * y + e[8] * z + e[12];
      var wy = e[1] * x + e[5] * y + e[9] * z + e[13];
      var wz = e[2] * x + e[6] * y + e[10] * z + e[14];
      if (wx < min[0]) min[0] = wx;
      if (wy < min[1]) min[1] = wy;
      if (wz < min[2]) min[2] = wz;
      if (wx > max[0]) max[0] = wx;
      if (wy > max[1]) max[1] = wy;
      if (wz > max[2]) max[2] = wz;
    }
  });
  return {
    name: name, meshes: meshes, tris: Math.round(tris), materials: mats,
    min: min, max: max,
    size: [max[0]-min[0], max[1]-min[1], max[2]-min[2]],
    centre: [(min[0]+max[0])/2, (min[1]+max[1])/2, (min[2]+max[2])/2],
  };
};
'ok'
`;

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const res = await fetch(`${CDP}/json/new?about:blank`, { method: "PUT" });
  const target = await res.json();
  const cdp = await connect(target.webSocketDebuggerUrl);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  const errors = [];
  cdp.on("Runtime.exceptionThrown", (p) => errors.push(p?.exceptionDetails?.text || "exception"));
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 1600,
    height: 1000,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await cdp.send("Page.navigate", { url: URL });
  for (let i = 0; i < 120; i++) {
    await sleep(1000);
    if (await ev(cdp, "!!window.__WEST_LAKE__")) {
      const hidden = await ev(
        cdp,
        `(()=>{const s=document.getElementById('loading-screen');return !s||s.hidden||s.classList.contains('is-hidden');})()`
      );
      if (hidden) break;
    }
  }
  await sleep(2500);
  await ev(cdp, MEASURE);
  await ev(
    cdp,
    `(() => { const s=document.createElement('style'); s.id='s3css';
       // Hide the entire UI (panels, stats, toast, loading/error overlays) so an
       // acceptance shot shows ONLY the scene. Previously the POI panel covered
       // the left third of every frame.
       s.textContent =
         '#hud,#label-layer,#toast,.overlay,#panel-title,#panel-pois,#poi-info,' +
         '#panel-presets,#panel-tools,#stats,#attribution,#help-panel,#export-panel' +
         '{display:none !important;}';
       document.head.appendChild(s); return 'ok'; })()`
  );

  const setCam = async (cam, tgt) => {
    await ev(
      cdp,
      `(() => { const r=window.__WEST_LAKE_RIG__; r.cancelFlight();
        r.camera.position.set(${cam.x},${cam.y},${cam.z});
        r.controls.target.set(${tgt.x},${tgt.y},${tgt.z});
        r.controls.update(); return 'ok'; })()`
    );
    await sleep(950);
  };
  const shoot = async (name) => {
    const s = await cdp.send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(s.data, "base64"));
    console.log(`  shot  ${name}`);
  };

  console.log("\n=== 1. 主体几何存在性 ===");
  const subjects = {
    leifeng: "leifeng",
    sudi: "causeway-sudi",
    duanqiao: "bridge-duanqiao",
    santan: "santan",
    huxinting: "huxinting",
    baochuta: "baochuta",
  };
  const measured = {};
  for (const [label, name] of Object.entries(subjects)) {
    const m = await ev(cdp, `window.__SUBJ__(${JSON.stringify(name)})`);
    measured[label] = m;
    check(
      `${label} 有实际三维几何`,
      !m.missing && m.meshes > 0 && m.tris > 0,
      m.missing ? "missing" : `${m.meshes} mesh / ${m.tris} tri`
    );
  }

  console.log("\n=== 2. 关键比例 ===");
  const leifeng = measured.leifeng;
  if (leifeng && !leifeng.missing) {
    // Published: ~71.7 m total incl. terrace + finial.
    check(
      "雷峰塔总高 ≈ 71.7 m（±3 m）",
      Math.abs(leifeng.size[1] - 71.7) <= 3,
      `实测 ${leifeng.size[1].toFixed(2)} m`
    );
    // A stout pagoda: base diameter / height should be a believable 0.45-0.75.
    const ratio = Math.max(leifeng.size[0], leifeng.size[2]) / leifeng.size[1];
    check(
      "雷峰塔基座宽/总高比在 0.45–0.75（敦厚而非细瘦）",
      ratio >= 0.45 && ratio <= 0.75,
      `ratio=${ratio.toFixed(3)}（底 ${Math.max(leifeng.size[0], leifeng.size[2]).toFixed(1)} m）`
    );
    // Material variety: the brief forbids a single flat colour for everything.
    const matCount = leifeng.materials ? Object.keys(leifeng.materials).length : 0;
    check("雷峰塔使用 ≥6 种材质（避免单一高饱和色）", matCount >= 6, `${matCount} 种: ${Object.keys(leifeng.materials || {}).join(", ")}`);
  }

  const santan = measured.santan;
  if (santan && !santan.missing) {
    check(
      "三潭印月石塔组落在水面（塔尖 2.1–2.9 m）",
      santan.max[1] > 2.1 && santan.max[1] < 2.9,
      `塔尖 y=${santan.max[1].toFixed(2)} m`
    );
    // Three towers spread ~62 m apart => bbox of the group is ~70-90 m wide.
    check(
      "三潭印月三塔呈三角形展开（跨度 55–100 m）",
      Math.max(santan.size[0], santan.size[2]) >= 55 && Math.max(santan.size[0], santan.size[2]) <= 100,
      `跨度 ${Math.max(santan.size[0], santan.size[2]).toFixed(1)} m`
    );
  }

  const duan = measured.duanqiao;
  if (duan && !duan.missing) {
    // 断桥: 8.8 m long, 8.6 m wide; the modelled bridge body is ~11-15 m with
    // abutments. A flat slab would be one mesh with ~12 triangles.
    const horiz = Math.max(duan.size[0], duan.size[2]);
    check(
      "断桥有真实桥体（水平 8–20 m，非一块平板）",
      horiz >= 8 && horiz <= 20 && duan.tris >= 200,
      `水平 ${horiz.toFixed(1)} m / ${duan.tris} tri`
    );
  }

  console.log("\n=== 3. 标签锚点贴合建筑 ===");
  {
    const info = await ev(
      cdp,
      `(() => {
        const out = [];
        const pois = window.__WEST_LAKE__.pois();
        for (const p of pois) {
          const proxy = window.__WEST_LAKE_SCENE__.getObjectByName('poi-proxy-' + p.id);
          if (!proxy) { out.push({ id: p.id, missing: true }); continue; }
          proxy.getWorldPosition(proxy.__v || (proxy.__v = new (proxy.position.constructor)()));
          const v = proxy.__v;
          out.push({ id: p.id, name: p.name, x: v.x, y: v.y, z: v.z,
                     baseY: p.position.y, h: proxy.geometry.parameters ? proxy.geometry.parameters.height : null });
        }
        return out;
      })()`
    );
    // The right test is not "≤ 40 m" — a 71.7 m pagoda's label belongs at ~76 m.
    // What matters is that each label sits at ITS OWN building's height instead of
    // one shared value, and that nothing sits absurdly high above the terrain.
    const expected = {
      leifeng: 76, duanqiao: 8, sudi: 9, baidi: 10, santanyinyue: 6,
      huxinting: 14, gushan: 46, pinghuqiuyue: 8, quyuanfenghe: 8,
      huagangguanyu: 8, liulangwenying: 8, nanpingwanzhong: 30,
      shuangfengchayun: 300, baochuta: 50,
    };
    const wrong = info.filter((p) => {
      if (p.missing || p.h === null) return false;
      const want = expected[p.id];
      return typeof want === "number" && Math.abs(p.h - want) > 1;
    });
    check(
      "每个景点的标签锚点高度与自身建筑高度一致（不是同一个固定值）",
      wrong.length === 0,
      wrong.length
        ? wrong.map((p) => `${p.id}:${p.h}m≠${expected[p.id]}m`).join(", ")
        : `${info.length} 个景点，高度各不相同`
    );
    const distinct = new Set(info.filter((p) => !p.missing).map((p) => p.h));
    check(
      "标签高度不是统一固定值",
      distinct.size >= 8,
      `${distinct.size} 个不同高度`
    );
  }

  console.log("\n=== 4. 近景 / 中景截图 ===");
  const pois = await ev(cdp, `window.__WEST_LAKE__.pois()`);
  const poiOf = (id) => pois.find((p) => p.id === id);

  // --- 雷峰塔 ---
  {
    const lf = poiOf("leifeng");
    const c = measured.leifeng.centre;
    const top = measured.leifeng.max[1];
    // Near: stand ~85 m out at 30 m up, looking at the upper storeys.
    await setCam({ x: c[0] + 62, y: top * 0.55, z: c[2] + 62 }, { x: c[0], y: top * 0.55, z: c[2] });
    await shoot("10-leifeng-near");
    // Mid: ~420 m out, framing the tower against the hills behind it.
    await setCam({ x: lf.position.x + 300, y: 150, z: lf.position.z + 300 }, { x: c[0], y: top * 0.5, z: c[2] });
    await shoot("11-leifeng-mid");
  }

  // --- 苏堤 ---
  {
    const sd = poiOf("sudi");
    // Place the camera ON the causeway POLYLINE, not on an axis inferred from a
    // bounding box. 苏堤 is curved and ~2.8 km long, so a straight offset walks
    // off the deck and into the lake — which is why the earlier near shot was
    // almost entirely water.
    const lines = await ev(cdp, `window.__WEST_LAKE__.causewayCentrelines()`);
    const line = lines && lines.sudi;
    const mid = (f) => {
      const p = line[Math.min(line.length - 1, Math.round(f * (line.length - 1)))];
      return { x: p.x, z: p.z };
    };
    // Stand at ~35% along the causeway, look toward ~75%: this puts the walkway,
    // both tree ranks and the lake on either side into one frame.
    const from = mid(0.35);
    const to = mid(0.75);
    await setCam(
      { x: from.x, y: 3.4, z: from.z },
      { x: to.x, y: 3.0, z: to.z }
    );
    await shoot("20-sudi-near");
    // Mid: from the side and above, showing the embankment cutting across the lake.
    const side = mid(0.5);
    const nrm = (() => {
      const a = mid(0.48);
      const b = mid(0.52);
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const l = Math.hypot(dx, dz) || 1;
      return { x: -dz / l, z: dx / l };
    })();
    await setCam(
      { x: side.x + nrm.x * 320, y: 78, z: side.z + nrm.z * 320 },
      { x: side.x, y: 3, z: side.z }
    );
    await shoot("21-sudi-mid");
  }

  // --- 断桥 ---
  {
    const dq = poiOf("duanqiao");
    const c = measured.duanqiao.centre;
    // View ACROSS the bridge from the lake side, low, so the arch opening, the
    // parapets and the 白堤 embankment are all in frame.
    //
    // Standing on the deck (the previous framing) shows only paving: a bridge is
    // invisible from on top of itself. Because 断桥 is square to 白堤, the camera
    // must be BEAM-ON, i.e. off the causeway's side.
    const bd = measured.sudiBearing || null;
    void bd;
    // Read the bridge's own orientation and stand perpendicular to it.
    const yaw = await ev(
      cdp,
      `(() => {
         const g = window.__WEST_LAKE_SCENE__.getObjectByName('bridge-duanqiao');
         return g ? g.rotation.y : 0;
       })()`
    );
    // Local +X of the bridge runs along the causeway; the normal is +Z.
    const nx = Math.sin(yaw);
    const nz = Math.cos(yaw);
    await setCam(
      { x: c[0] + nx * 26, y: 5.2, z: c[2] + nz * 26 },
      { x: c[0], y: 2.6, z: c[2] }
    );
    await shoot("30-duanqiao-near");
    await setCam({ x: dq.position.x + 120, y: 42, z: dq.position.z + 140 }, { x: c[0], y: 3, z: c[2] });
    await shoot("31-duanqiao-mid");
  }

  // --- 三潭印月 ---
  //
  // The towers are 2.5 m tall and 62 m apart, so the framing has to be chosen for
  // a LOW subject: a camera 4.5 m up at 62 m reads them as specks. The near shot
  // now sits 2.2 m above the water, 34 m from the nearest tower, which fills the
  // frame while still showing the water and the island behind.
  {
    const st = poiOf("santanyinyue");
    const c = measured.santan.centre;
    const island = await ev(
      cdp,
      `(() => {
         const o = window.__WEST_LAKE_SCENE__.getObjectByName('island-top-小瀛洲');
         if (!o) return null;
         const v = new (o.position.constructor)();
         o.getWorldPosition(v);
         return { x: v.x, y: v.y, z: v.z };
       })()`
    );
    const aim = island ? { x: island.x, z: island.z } : { x: c[0], z: c[2] - 120 };
    const dx = c[0] - aim.x;
    const dz = c[2] - aim.z;
    const dl = Math.hypot(dx, dz) || 1;

    // Near: OUTSIDE the tower triangle looking inward, so two or three towers are
    // in frame rather than one at each edge.
    //
    // The towers sit on a 62 m equilateral triangle; standing 34 m from the centre
    // puts the nearest tower at ~28 m and the other two ~85 m away, at the extreme
    // edges of a 50-degree FOV. Standing ~55 m out and aiming at the triangle's
    // centre keeps all three in shot.
    // 90 m out and 6 m up: the triangle's 71 m diameter then subtends ~43 deg,
    // which fits inside the 50 deg FOV with the island behind it.
    const outward = 90;
    await setCam(
      { x: c[0] + (dx / dl) * outward, y: 6.5, z: c[2] + (dz / dl) * outward },
      { x: c[0] - (dx / dl) * 20, y: 1.4, z: c[2] - (dz / dl) * 20 }
    );
    await shoot("40-santan-near");

    // Close-up of a single tower: at 2.5 m tall it needs its own frame, and the
    // brief explicitly asks for the stone tower's own details (five apertures,
    // roof, finial, footing).
    {
      const poi = await ev(
        cdp,
        `(() => {
           const g = window.__WEST_LAKE_SCENE__.getObjectByName('santan');
           const tw = g && g.getObjectByName('santan-towers');
           if (!tw || !tw.children.length) return null;
           const v = new (tw.position.constructor)();
           tw.children[0].getWorldPosition(v);
           return { x: v.x, y: v.y, z: v.z };
         })()`
      );
      if (poi) {
        await setCam(
          { x: poi.x + 2.1, y: 1.9, z: poi.z + 2.1 },
          { x: poi.x, y: 1.25, z: poi.z }
        );
        await shoot("40b-santan-tower-closeup");
      }
    }

    // Mid: 55 m up, from beyond the far tower looking back at the triangle with
    // the island behind it.
    await setCam(
      { x: c[0] + (dx / dl) * 210, y: 55, z: c[2] + (dz / dl) * 210 },
      { x: (c[0] + aim.x) / 2, y: 2, z: (c[2] + aim.z) / 2 }
    );
    await shoot("41-santan-mid");
  }

  // --- 从苏堤看对岸地标（空间层次）---
  //
  // Aim at the LEIFENG TOWER itself. The previous version aimed at a fixed
  // +620 m offset from 苏堤, which is not where the pagoda is — the shot came out
  // as empty water with a distant shore.
  {
    const sd = poiOf("sudi");
    const lf = measured.leifeng.centre;
    const cam = { x: sd.position.x + 12, y: 7.5, z: sd.position.z + 90 };
    // Look at the tower's mid-height so it sits in the upper third of frame with
    // the lake between camera and tower (that gap IS the spatial relationship).
    await setCam(cam, { x: lf[0], y: lf[1] * 0.7, z: lf[2] });
    await shoot("50-from-sudi-to-leifeng");
    // A second, wider framing from higher up and further back, still aimed at the
    // tower so the causeway, the lake and the pagoda stack in one frame.
    await setCam(
      { x: cam.x - 120, y: 95, z: cam.z + 150 },
      { x: lf[0], y: lf[1] * 0.55, z: lf[2] }
    );
    await shoot("51-sudi-to-leifeng-wide");
  }

  console.log("\n=== 5. 性能 ===");
  const stats = await ev(
    cdp,
    `(() => { const r = window.__WEST_LAKE_RENDERER__;
       return r ? { calls: r.info.render.calls, tris: r.info.render.triangles } : null; })()`
  );
  console.log("  render:", JSON.stringify(stats));
  check("运行时无 JS 错误", errors.length === 0, `${errors.length} errors`);
  if (errors.length) console.log(errors.slice(0, 5).join("\n"));

  fs.writeFileSync(
    path.join(OUT, "stage3-report.json"),
    JSON.stringify({ measured, stats, checks: results, errors }, null, 2),
    "utf8"
  );
  console.log(`\n=== SUMMARY: ${results.passed} passed, ${results.failed} failed ===`);
  if (results.failed) {
    for (const f of results.failures) console.log("  - " + f);
    process.exit(1);
  }
  process.exit(0);
})().catch((e) => {
  console.error("FAIL:", e);
  process.exit(2);
});
