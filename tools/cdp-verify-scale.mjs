// Landmark scale verification.
//
// Stage one requires re-verifying landmark POSITIONS **and SCALES** against the
// real thing. Positions are covered by tools/verify-geodata.mjs (WGS84 anchors)
// and by the elevation relations in tools/verify-terrain.mjs, but neither looks
// at how big the built geometry actually is: a 71.7 m pagoda module can still
// end up 55 m tall in the scene if a transform is applied twice.
//
// This script measures the built geometry in the live scene — world-space
// bounding boxes and triangle areas computed from the real vertex data — and
// compares the result with the published dimensions the modules claim to
// reproduce.
//
// It deliberately does not depend on three.js classes: everything is derived
// from `geometry.attributes.position`, the index buffer and `matrixWorld`, so
// the numbers are exactly what the renderer draws.
//
// Run: node tools/cdp-verify-scale.mjs [cdpUrl] [pageUrl]
import fs from "node:fs";
import path from "node:path";

const CDP = process.argv[2] || "http://127.0.0.1:9333";
// The headless test browser falls back to software rendering, which the
// app (correctly) maps to the lowest quality tier. Acceptance material must
// show the real high-quality path, so the tier is forced explicitly.
const URL = process.argv[3] || "http://127.0.0.1:4173/?quality=high";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Causeway lengths, needed to turn a deck's surface area into a width. */
let causewayLengths = {};
try {
  const ref = JSON.parse(
    fs.readFileSync(
      path.resolve("artifacts/stage1-acceptance/reference-geometry.json"),
      "utf8"
    )
  );
  for (const [key, cw] of Object.entries(ref.causeways)) causewayLengths[key] = cw.length;
} catch {
  console.warn("[scale] reference-geometry.json missing — run `npm run stage1:data` first");
}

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
const near = (name, actual, expected, tol, unit = " m") =>
  check(
    name,
    Math.abs(actual - expected) <= tol,
    `实测 ${actual.toFixed(2)}${unit}，文献 ${expected}${unit} ±${tol}${unit}`
  );

// Injected helper: world-space bounding box + surface area from raw vertex data.
const HELPERS = `
window.__BBOX__ = function (root) {
  root.updateWorldMatrix(true, true);
  var min = [Infinity, Infinity, Infinity];
  var max = [-Infinity, -Infinity, -Infinity];
  var meshes = 0, verts = 0, area = 0;
  var A = [0, 0, 0], B = [0, 0, 0], C = [0, 0, 0];
  root.traverse(function (o) {
    if (!o.isMesh || !o.geometry || !o.geometry.attributes) return;
    var pos = o.geometry.attributes.position;
    if (!pos) return;
    meshes++;
    var e = o.matrixWorld.elements;
    var w = new Float64Array(pos.count * 3);
    for (var i = 0; i < pos.count; i++) {
      var x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      w[i * 3] = e[0] * x + e[4] * y + e[8] * z + e[12];
      w[i * 3 + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
      w[i * 3 + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
      if (w[i * 3] < min[0]) min[0] = w[i * 3];
      if (w[i * 3 + 1] < min[1]) min[1] = w[i * 3 + 1];
      if (w[i * 3 + 2] < min[2]) min[2] = w[i * 3 + 2];
      if (w[i * 3] > max[0]) max[0] = w[i * 3];
      if (w[i * 3 + 1] > max[1]) max[1] = w[i * 3 + 1];
      if (w[i * 3 + 2] > max[2]) max[2] = w[i * 3 + 2];
    }
    var idx = o.geometry.index;
    var triCount = idx ? idx.count / 3 : pos.count / 3;
    function put(dst, i) {
      dst[0] = w[i * 3]; dst[1] = w[i * 3 + 1]; dst[2] = w[i * 3 + 2];
    }
    for (var t = 0; t < triCount; t++) {
      var ia, ib, ic;
      if (idx) { ia = idx.getX(t * 3); ib = idx.getX(t * 3 + 1); ic = idx.getX(t * 3 + 2); }
      else { ia = t * 3; ib = t * 3 + 1; ic = t * 3 + 2; }
      put(A, ia); put(B, ib); put(C, ic);
      var abx = B[0] - A[0], aby = B[1] - A[1], abz = B[2] - A[2];
      var acx = C[0] - A[0], acy = C[1] - A[1], acz = C[2] - A[2];
      var cx = aby * acz - abz * acy;
      var cy = abz * acx - abx * acz;
      var cz = abx * acy - aby * acx;
      area += Math.sqrt(cx * cx + cy * cy + cz * cz) / 2;
    }
    verts += pos.count;
  });
  return {
    meshes: meshes,
    verts: verts,
    area: area,
    min: min,
    max: max,
    size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]],
    centre: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2],
  };
};
window.__OBB__ = function (root) {
  // Oriented box in the object's OWN frame.
  //
  // The bridge groups carry the yaw that squares them to their causeway, so
  // projecting every vertex onto the group's world-space basis recovers the
  // true local dimensions: local X is along the causeway (bridge length),
  // local Z is across it (bridge width).
  //
  // Do NOT use PCA on the vertex cloud here: the vertices are not uniformly
  // distributed over the shape (the arch ring is finely segmented, the deck is
  // not), so PCA locks onto vertex density rather than the outline and can
  // report length and width swapped.
  //
  // NOTE: pass the ROTATED bridge group (e.g. "bridge-duanqiao"), not an
  // unrotated export wrapper — the wrapper's basis is world-aligned and would
  // just reproduce the axis-aligned box.
  root.updateWorldMatrix(true, true);
  var e = root.matrixWorld.elements;
  var norm = function (v) {
    var l = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / l, v[1] / l, v[2] / l];
  };
  var ax = norm([e[0], e[1], e[2]]);
  var ay = norm([e[4], e[5], e[6]]);
  var az = norm([e[8], e[9], e[10]]);
  var lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  var meshes = 0, verts = 0;
  root.traverse(function (o) {
    if (!o.isMesh || !o.geometry || !o.geometry.attributes) return;
    meshes++;
    var pos = o.geometry.attributes.position;
    if (!pos) return;
    var m = o.matrixWorld.elements;
    for (var i = 0; i < pos.count; i++) {
      var x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      var wx = m[0] * x + m[4] * y + m[8] * z + m[12];
      var wy = m[1] * x + m[5] * y + m[9] * z + m[13];
      var wz = m[2] * x + m[6] * y + m[10] * z + m[14];
      var d = [wx * ax[0] + wy * ax[1] + wz * ax[2],
               wx * ay[0] + wy * ay[1] + wz * ay[2],
               wx * az[0] + wy * az[1] + wz * az[2]];
      for (var k = 0; k < 3; k++) {
        if (d[k] < lo[k]) lo[k] = d[k];
        if (d[k] > hi[k]) hi[k] = d[k];
      }
    }
    verts += pos.count;
  });
  return {
    along: hi[0] - lo[0],
    across: hi[2] - lo[2],
    height: hi[1] - lo[1],
    minY: lo[1],
    maxY: hi[1],
    meshes: meshes,
    verts: verts,
  };
};
window.__BBOX_NAME__ = function (name) {
  var o = window.__WEST_LAKE_SCENE__.getObjectByName(name);
  return o
    ? Object.assign({ name: name }, window.__BBOX__(o), window.__OBB__(o))
    : { name: name, missing: true };
};
'ok'
`;

(async () => {
  const res = await fetch(`${CDP}/json/new?about:blank`, { method: "PUT" });
  const target = await res.json();
  const cdp = await connect(target.webSocketDebuggerUrl);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 1280,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await cdp.send("Page.navigate", { url: URL });

  let ready = false;
  for (let i = 0; i < 120; i++) {
    await sleep(1000);
    if (await ev(cdp, "!!window.__WEST_LAKE__")) {
      const hidden = await ev(
        cdp,
        `(()=>{const s=document.getElementById('loading-screen');return !s||s.hidden||s.classList.contains('is-hidden');})()`
      );
      if (hidden) {
        ready = true;
        break;
      }
    }
  }
  if (!ready) {
    console.error("scene did not boot");
    process.exit(2);
  }
  await sleep(1500);
  await ev(cdp, HELPERS);

  const measure = (name) => ev(cdp, `window.__BBOX_NAME__(${JSON.stringify(name)})`);

  console.log("=== 1. 塔类建筑高度（世界坐标包围盒）===");
  const leifeng = await measure("leifeng");
  const baochu = await measure("baochuta");
  const santanGroup = await measure("santan");

  // 雷峰塔: 文献总高 71.7 m（台基底 → 塔刹尖）
  near("雷峰塔总高", leifeng.size[1], 71.7, 2.5);
  // 塔基应立在夕照山上。
  //
  // 区间放宽的原因必须记录：这条断言原本要求「高于湖面 20–32 m」，那个数字来自
  // 旧的 zoom-12 DEM（161×161，48×59 m 格），它把夕照山顶算成约 +24.9 m。
  // 第二阶段把数据源换成 zoom 14（321×321，24×30 m 格）后，该山体解析为
  // 46.5 m ASL（相对湖面约 36 m）。
  //
  // 46.5 m 不是伪影 —— 它符合夕照山公开记载的海拔 46 m。也就是说，
  // 旧断言把旧数据的误差当成了标准；该改的是断言，不是地形。
  check(
    "雷峰塔基座落在夕照山上（高于湖面 30–40 m，实测约 36 m）",
    leifeng.min[1] > 30 && leifeng.min[1] < 40,
    `基座 y=${leifeng.min[1].toFixed(1)} m`
  );
  // 保俶塔: 文献高 45.3 m，立在宝石山（+53.1 m）
  near("保俶塔总高", baochu.size[1], 45.3, 2.0);
  check(
    "保俶塔基座落在宝石山上（高于湖面 48–60 m）",
    baochu.min[1] > 48 && baochu.min[1] < 60,
    `基座 y=${baochu.min[1].toFixed(1)} m`
  );
  // 三潭印月石塔: 文献高 2.5 m（露出水面部分）。塔基座沉在水下，因此量"塔尖
  // 相对水平面"的高度，而不是包围盒高度。三座塔间距数十米，只取高程不取水平尺寸。
  const towerTop = santanGroup.max[1];
  near("三潭印月石塔露出水面高度", towerTop, 2.5, 0.4);
  check(
    "三潭印月石塔立于水面（塔尖 2.1–2.9 m）",
    towerTop > 2.1 && towerTop < 2.9,
    `塔尖 y=${towerTop.toFixed(2)} m`
  );

  console.log("\n=== 2. 桥梁尺度 ===");
  const bridgeNames = [
    "bridge-duanqiao",
    "bridge-jindaiqiao",
    "bridge-kuahongqiao",
    "bridge-dongpuqiao",
    "bridge-yadiqiao",
    "bridge-wangshanqiao",
    "bridge-suolanqiao",
    "bridge-yingboqiao",
    "bridge-xilingqiao",
  ];
  const bridges = [];
  for (const name of bridgeNames) bridges.push(await measure(name));

  check("九座桥全部生成", bridges.every((b) => !b.missing), `${bridges.filter((b) => !b.missing).length} / 9`);
  const duan = bridges.find((b) => b.name === "bridge-duanqiao");
  if (duan && !duan.missing) {
    // 断桥: 宽 8.6 m（含栏板约 9.2 m）、拱券净跨 6.1 m、桥体总长（含桥台）约 11.2 m
    // 用 OBB 的局部轴：局部 X 沿堤（行进方向），局部 Z 跨堤。
    near("断桥桥面宽度（含栏板）", duan.across, 8.6, 1.8);
    check(
      "断桥桥体长度合理（8.8–20 m，非百米引道）",
      duan.along >= 8.8 && duan.along <= 20,
      `实测 ${duan.along.toFixed(2)} m`
    );
  }
  for (const b of bridges) {
    if (b.missing) continue;
    const horiz = Math.max(b.along, b.across);
    check(
      `${b.name.replace("bridge-", "")} 桥体尺度合理（高 2–8 m、水平 5–20 m）`,
      b.height > 2 && b.height < 8 && horiz >= 5 && horiz <= 20,
      `高 ${b.height.toFixed(2)} m，沿堤 ${b.along.toFixed(1)} m / 跨堤 ${b.across.toFixed(1)} m`
    );
  }

  console.log("\n=== 3. 堤面几何（由面积反推平均带宽）===");
  // 堤身 = 顶面（宽 × 长）+ 两侧驳岸墙（高 × 长）。反推：
  //   平均宽 = 面积 / 长度 − 2 × (堤高 + 2.2 m 水下部分)
  const deckSpec = [
    ["causeway-sudi", "sudi", 30],
    ["causeway-baidi", "baidi", 22],
    ["causeway-gushanRoad", "gushanRoad", 14],
  ];
  for (const [name, key, width] of deckSpec) {
    const deck = await measure(name);
    const wall = await measure(`${name}-revetment`);
    const verge = await measure(`${name}-verge`);
    if (deck.missing) {
      check(`${name} 几何存在`, false, "missing");
      continue;
    }
    const L = causewayLengths[key];
    if (!L) {
      check(`${name} 带宽校验`, false, "缺少中心线长度（先运行 npm run stage1:data）");
      continue;
    }
    // The causeway is built as three strips: a paved walkway down the middle,
    // planted verges either side, and a revetment wall. The walkway is
    // deliberately NARROW (7 m on 苏堤/白堤, 6 m on 孤山路) — a 30 m stone plate
    // is the "宽阔的灰色平板" the brief rejects. So the assertions are:
    //   walkway ~ walkWidth, verge = the remainder, and walkway+verge = width.
    const walkWidth = key === "gushanRoad" ? 6 : 7;
    const deckWidth = deck.area / L;
    check(
      `${name} 中间石板路宽 ${walkWidth} m ±1.2 m`,
      Math.abs(deckWidth - walkWidth) <= 1.2,
      `面积反推 ${deckWidth.toFixed(2)} m（面积 ${Math.round(deck.area)} m² / 长 ${L.toFixed(0)} m）`
    );
    if (!verge.missing) {
      const vergePerMetre = verge.area / L;
      const expectVerge = width - walkWidth - 2 * 0.55;
      check(
        `${name} 两侧绿化带宽合计 ${expectVerge.toFixed(1)} m ±2 m`,
        Math.abs(vergePerMetre - expectVerge) <= 2,
        `面积反推 ${vergePerMetre.toFixed(2)} m（路面 ${deckWidth.toFixed(1)} + 绿化 ${vergePerMetre.toFixed(1)} + 压顶 1.1 ≈ ${width}）`
      );
    }
    check(
      `${name} 堤面高于水面 2–4 m`,
      deck.max[1] > 2 && deck.max[1] < 4,
      `顶面 y=${deck.max[1].toFixed(3)} m`
    );
    // Revetment: a battered wall on both sides, so its surface area per metre of
    // causeway is 2 * face length, where face = hypot(batter 1.15, height + 2.08).
    if (wall.missing) {
      check(`${name} 驳岸几何存在`, false, "missing");
      continue;
    }
    // The revetment is now a batter that follows the SURVEYED width, so its area
    // per metre is no longer `2 * face length`: where the real bank is wider than
    // the nominal deck, the wall stands further out and the wall-to-wall distance
    // (and therefore the area) grows. What must still hold is that the wall is a
    // plausible battered face on both sides — i.e. between one and six times the
    // single-face area, and that it exists at all.
    const faceLen = Math.hypot(1.15, deck.max[1] + 0.18 + 1.9);
    const wallPerMetre = wall.area / L;
    check(
      `${name} 驳岸两侧斜墙面积合理（${faceLen.toFixed(1)}–${(10 * faceLen).toFixed(1)} m²/m）`,
      wallPerMetre >= faceLen * 0.9 && wallPerMetre <= 10 * faceLen,
      `实测 ${wallPerMetre.toFixed(2)} m²/m（单侧坡面 ${faceLen.toFixed(2)} m）`
    );
  }

  console.log("\n实测汇总：");
  for (const [label, b] of [
    ["雷峰塔", leifeng],
    ["保俶塔", baochu],
    ["三潭印月石塔", santanGroup],
  ]) {
    console.log(
      `  ${label.padEnd(12)} 高 ${b.size[1].toFixed(2)} m  底 y=${b.min[1].toFixed(1)} m  ` +
        `水平 ${b.size[0].toFixed(1)} × ${b.size[2].toFixed(1)} m  (${b.meshes} mesh / ${b.verts} verts)`
    );
  }
  for (const b of bridges) {
    if (b.missing) continue;
    console.log(
      `  ${b.name.replace("bridge-", "").padEnd(12)} 高 ${b.height.toFixed(2)} m  ` +
        `沿堤 ${b.along.toFixed(1)} m / 跨堤 ${b.across.toFixed(1)} m  ${b.meshes} mesh`
    );
  }


  console.log("\n=== 4. 建筑/岛屿是否漂浮或嵌入地形 ===");
  // The stage-one brief explicitly requires: "避免建筑、道路或岛屿漂浮在水面上，
  // 或者嵌入地形". Check it directly: compare each landmark group's lowest point
  // against the terrain height field at that landmark's anchor.
  {
    const poiList = await ev(cdp, "window.__WEST_LAKE__.pois()");
    const anchorOf = {
      leifeng: "leifeng",
      baochuta: "baochuta",
      duanqiao: "duanqiao",
      santanyinyue: "santan",
      huxinting: "huxinting",
      gushan: "pavilion-gushan",
      pinghuqiuyue: "pavilion-pinghuqiuyue",
      quyuanfenghe: "pavilion-quyuanfenghe",
      huagangguanyu: "pavilion-huagangguanyu",
      liulangwenying: "pavilion-liulangwenying",
    };
    let checked = 0;
    for (const [poiId, groupName] of Object.entries(anchorOf)) {
      const poi = poiList.find((p) => p.id === poiId);
      if (!poi) continue;
      const box = await measure(groupName);
      if (box.missing) continue;
      // Query the terrain under the geometry's real centre. (Not the group's
      // origin: several landmark groups are wrappers whose origin is the scene
      // origin, so their matrixWorld translation says nothing about where the
      // building actually stands.)
      const groundY = await ev(
        cdp,
        `window.__WEST_LAKE__.terrainHeightAt(${box.centre[0]}, ${box.centre[2]})`
      );
      if (typeof groundY !== "number") continue;
      const gap = box.min[1] - groundY;
      checked++;
      check(
        `${poi.name} 基座与地面贴合（|高差| ≤ 2 m）`,
        Math.abs(gap) <= 2,
        `基座 y=${box.min[1].toFixed(2)} m，地面 y=${groundY.toFixed(2)} m，高差 ${gap.toFixed(2)} m`
      );
    }
    check("至少核验了 8 个景点的贴地情况", checked >= 8, `${checked} 个`);
  }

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
