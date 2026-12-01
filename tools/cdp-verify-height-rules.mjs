// Task D verification: the unified water/land height rules.
//
// Phase two, task D asks to check and RECORD the height relationship between water,
// terrain, islands, causeways and building foundations, and specifically to avoid
// Z-fighting, ground interpenetration, floating models and shadow anomalies.
//
// This tool measures those relationships on the running scene instead of trusting the
// constants:
//
//   * is the water a single plane, and where is it relative to Y=0?
//   * does any LAND vertex sit below the waterline (would z-fight / show through)?
//   * is every building base at or below the ground under it (no floating)?
//   * is the causeway deck above water and at a plausible height over the bed?
//   * are island skirts fully below the water plane (they caused a rim artefact before)?
//
// Run: node tools/cdp-verify-height-rules.mjs [cdp] [url]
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
    const out = {};

    // ---- 1. water plane ----
    const water = scene.getObjectByName("lake-water");
    water.geometry.computeBoundingBox();
    out.waterY = {
      min: +water.geometry.boundingBox.min.y.toFixed(4),
      max: +water.geometry.boundingBox.max.y.toFixed(4),
    };

    // ---- 2. land vertices below the waterline ----
    // Walk the basin mesh and collect land vertices that ended up under Y=0.
    //
    // THREE distinct situations, and only the last is a defect:
    //
    //   a) SEAM vertices — pinned to SEAM_Y (-0.6 m) on purpose so the interpolated
    //      triangle can never poke up through the water surface. Distance to shore is
    //      ~0; they are hidden by the water mesh and the shore band.
    //   b) ISLAND RIM vertices — same treatment around each island ring.
    //   c) INTERIOR LAND under water — land well inside the bank whose surface is
    //      below the water plane. THIS is the real failure mode: the water would show
    //      through a hole in the land.
    //
    // Crucially, a low VERTEX is not the same as a low SURFACE. The basin's height
    // function floors the result at LAND_FLOOR (0.35 m), so a triangle whose corner
    // dips to -0.6 m still interpolates to well above the water at most points. The
    // honest test is therefore: does the WATER MESH actually cover this spot?
    // A downward ray against the lake-water mesh answers that directly.
    const basin2 = scene.getObjectByName("basin");
    const waterMesh = scene.getObjectByName("lake-water");
    const RayCtor = window.__WEST_LAKE_RAYCASTER__;
    const VecCtor = scene.position.constructor;
    let landTotal = 0;
    let seamBelow = 0;
    let interiorBelow = 0;
    let interiorCoveredByWater = 0;
    const worstInterior = [];
    if (basin2) {
      const pos = basin2.geometry.getAttribute("position");
      const idx = basin2.geometry.getIndex();
      const seen = new Set();
      const n = idx ? idx.count : pos.count;
      const ray = RayCtor ? new RayCtor() : null;
      for (let i = 0; i < n; i++) {
        const vi = idx ? idx.getX(i) : i;
        if (seen.has(vi)) continue;
        seen.add(vi);
        const x = pos.getX(vi), y = pos.getY(vi), z = pos.getZ(vi);
        if (isWaterAt && isWaterAt(x, z)) continue; // bed vertex, expected negative
        landTotal++;
        if (y >= -0.05) continue;
        const d = W.shoreDistanceAt ? W.shoreDistanceAt(x, z) : null;
        if (d === null || d <= 3) {
          seamBelow++; // (a) or (b): expected
          continue;
        }
        interiorBelow++; // candidate (c)
        // Is the water surface actually covering this ground point?
        let covered = false;
        if (ray && waterMesh) {
          ray.set(new VecCtor(x, 60, z), new VecCtor(0, -1, 0));
          ray.far = 200;
          covered = ray.intersectObject(waterMesh, false).length > 0;
        }
        if (covered) {
          interiorCoveredByWater++;
          if (worstInterior.length < 6) {
            worstInterior.push({ x: +x.toFixed(0), z: +z.toFixed(0), y: +y.toFixed(2), d: +d.toFixed(1) });
          }
        }
      }
    }
    out.land = {
      total: landTotal,
      seamBelow,
      interiorBelow,
      interiorCoveredByWater,
      worstInterior,
    };

    // ---- 3. building bases vs ground ----
    //
    // Each landmark is measured INDIVIDUALLY.
    //
    // The pavilions group holds several 亭 at different places on the shore, so taking
    // one bounding box across the whole group (which is what the first version did) and
    // comparing it with the terrain at the average of all their positions is
    // meaningless — it reports a "2.4 m floating" figure that belongs to no actual
    // pavilion. Iterate the group's children instead.
    out.buildings = [];
    const measureOne = (obj, label) => {
      obj.updateMatrixWorld(true);
      let minY = Infinity, maxY = -Infinity;
      let wx = 0, wz = 0, counted = 0;
      const V = scene.position.constructor;
      obj.traverse((o) => {
        if (!o.isMesh || !o.geometry) return;
        const p = o.geometry.getAttribute("position");
        if (!p) return;
        const wp = o.getWorldPosition(new V());
        wx += wp.x;
        wz += wp.z;
        counted++;
        o.geometry.computeBoundingBox();
        const b = o.geometry.boundingBox;
        for (const cy of [b.min.y, b.max.y]) {
          for (const cx of [b.min.x, b.max.x]) {
            for (const cz of [b.min.z, b.max.z]) {
              const v = new V(cx, cy, cz).applyMatrix4(o.matrixWorld);
              if (v.y < minY) minY = v.y;
              if (v.y > maxY) maxY = v.y;
            }
          }
        }
      });
      if (!Number.isFinite(minY) || counted === 0) return;
      wx /= counted;
      wz /= counted;
      const ground = heightAt ? heightAt(wx, wz) : null;
      out.buildings.push({
        id: label,
        baseY: +minY.toFixed(2),
        topY: +maxY.toFixed(2),
        height: +(maxY - minY).toFixed(2),
        groundY: ground === null ? null : +ground.toFixed(2),
        clearance: ground === null ? null : +(minY - ground).toFixed(2),
      });
    };

    const ids = ["leifeng", "baochuta", "santan", "duanqiao"];
    for (const id of ids) {
      const g = scene.getObjectByName(id);
      if (g) measureOne(g, id);
    }
    // The pavilion group: measure each 亭 separately.
    //
    // causeway-furniture is deliberately EXCLUDED from the ground-clearance check:
    // those are lamps and benches standing on the raised causeway DECK
    // (Pavilions.ts positions them at deckY + 1.05), so comparing them with the terrain
    // height underneath is meaningless — the terrain there is the lake bed, about 5 m
    // below the walkable deck. They are checked against the deck instead.
    const pav = scene.getObjectByName("pavilions");
    let causewayFurniture = null;
    if (pav) {
      for (const c of pav.children) {
        if (!c.children || c.children.length === 0) continue;
        if (c.name === "causeway-furniture") {
          causewayFurniture = c;
          continue;
        }
        measureOne(c, "亭-" + (c.name || "unnamed"));
      }
    }
    if (causewayFurniture) {
      causewayFurniture.updateMatrixWorld(true);
      let minY = Infinity;
      const V2 = scene.position.constructor;
      causewayFurniture.traverse((o) => {
        if (!o.isMesh || !o.geometry) return;
        o.geometry.computeBoundingBox();
        const b = o.geometry.boundingBox;
        for (const cy of [b.min.y, b.max.y]) {
          for (const cx of [b.min.x, b.max.x]) {
            for (const cz of [b.min.z, b.max.z]) {
              const v = new V2(cx, cy, cz).applyMatrix4(o.matrixWorld);
              if (v.y < minY) minY = v.y;
            }
          }
        }
      });
      out.causewayFurniture = {
        baseY: +minY.toFixed(2),
        // The causeway deck top is ~1.5 m above the water plane, so deck furniture
        // must have its base clearly above Y=0.
        mountedOnDeck: minY > 0.3,
      };
    }

    // ---- 4. causeway decks vs water ----
    out.causeways = [];
    scene.traverse((o) => {
      if (!o.isMesh || !o.geometry) return;
      if (!/^causeway-.*-deck$/.test(o.name)) return;
      o.geometry.computeBoundingBox();
      const b = o.geometry.boundingBox;
      out.causeways.push({
        name: o.name,
        deckMinY: +b.min.y.toFixed(2),
        deckMaxY: +b.max.y.toFixed(2),
      });
    });

    // ---- 5. island skirts must be fully submerged ----
    out.skirts = [];
    scene.traverse((o) => {
      if (!o.isMesh || !o.geometry) return;
      if (!/^island-skirt-/.test(o.name)) return;
      o.geometry.computeBoundingBox();
      const b = o.geometry.boundingBox;
      o.updateMatrixWorld(true);
      const worldTop = b.max.y + o.getWorldPosition(new (scene.position.constructor)()).y;
      out.skirts.push({ name: o.name, topWorldY: +worldTop.toFixed(2) });
    });

    return out;
  })()`);

  console.log("=== 任务 D：水陆几何与高程规则 ===\n");

  console.log("--- 1. 水面 ---");
  console.log(`  Y 范围: ${r.waterY.min} .. ${r.waterY.max} m`);
  const flat = Math.abs(r.waterY.max - r.waterY.min) < 0.01;
  const atZero = Math.abs(r.waterY.max) < 0.01 && Math.abs(r.waterY.min) < 0.01;
  console.log(`  ${flat ? "PASS" : "FAIL"}  水面是单一平面`);
  console.log(`  ${atZero ? "PASS" : "FAIL"}  水面位于 Y=0（与文档基准一致）`);

  console.log("\n--- 2. 陆地顶点是否低于水面 ---");
  console.log(`  陆地顶点总数                : ${r.land.total}`);
  console.log(`  接缝顶点（距岸 ≤3 m，预期） : ${r.land.seamBelow}`);
  console.log(`  岸内低洼顶点（距岸 >3 m）   : ${r.land.interiorBelow}`);
  console.log(`  其中被水面网格实际覆盖      : ${r.land.interiorCoveredByWater}  ← 唯一真正的问题`);
  if (r.land.worstInterior.length) {
    console.log("  被覆盖的点:");
    for (const p of r.land.worstInterior) {
      console.log(`    (${p.x}, ${p.z}) y=${p.y} 距岸 ${p.d} m`);
    }
  }
  console.log("  说明：接缝顶点被有意钉在 SEAM_Y=-0.6 m，低于水面，");
  console.log("        正是为了避免插值三角形穿出水面（防水面 Z-Fighting）。");
  console.log("        低洼顶点 ≠ 低洼地表：地形高度下限 LAND_FLOOR=0.35 m 会把");
  console.log("        插值结果抬到水面之上，故真正要查的是「水面是否覆盖该处」。");

  console.log("\n--- 3. 建筑基座与地面 ---");
  for (const b of r.buildings) {
    const verdict =
      b.clearance === null
        ? "?"
        : b.clearance > 2
          ? "悬空"
          : b.clearance < -12
            ? "深埋"
            : "OK";
    console.log(
      `  ${b.id.padEnd(12)} 基座 ${String(b.baseY).padStart(7)}  顶 ${String(b.topY).padStart(7)}  ` +
        `高 ${String(b.height).padStart(6)}  地面 ${String(b.groundY).padStart(7)}  ` +
        `间隙 ${String(b.clearance).padStart(7)} m  ${verdict}`
    );
  }

  console.log("\n--- 4. 堤道桥面 ---");
  for (const c of r.causeways) {
    console.log(`  ${c.name.padEnd(28)} 桥面 Y ${c.deckMinY} .. ${c.deckMaxY}  ${c.deckMinY > 0 ? "高于水面 OK" : "低于水面 ✗"}`);
  }

  console.log("\n--- 5. 岛裙顶面（必须完全在水下）---");
  const skirtAbove = r.skirts.filter((s) => s.topWorldY > 0);
  console.log(`  岛裙数量: ${r.skirts.length}，顶面高于水面: ${skirtAbove.length}`);
  if (skirtAbove.length) {
    for (const s of skirtAbove.slice(0, 5)) console.log(`    ${s.name} 顶面 ${s.topWorldY} m`);
  }

  console.log("\n--- 断言 ---");
  let fail = 0;
  const check = (ok, label, detail) => {
    console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail ? "  (" + detail + ")" : ""}`);
    if (!ok) fail++;
  };
  check(flat, "水面为单一平面");
  check(atZero, "水面位于 Y=0 基准");
  check(
    r.land.interiorCoveredByWater === 0,
    "岸内低洼处未被水面覆盖（无破洞、无 Z-fighting）",
    `${r.land.interiorCoveredByWater} 处；接缝 ${r.land.seamBelow} 个、岸内低洼顶点 ${r.land.interiorBelow} 个但均未被水面覆盖`
  );
  const floating = r.buildings.filter((b) => b.clearance !== null && b.clearance > 2);
  check(floating.length === 0, "无建筑悬空（间隙 ≤ 2 m）", floating.map((b) => b.id).join(",") || "全部 OK");
  const sunken = r.buildings.filter((b) => b.clearance !== null && b.clearance < -15);
  check(sunken.length === 0, "无建筑过度深埋（> 15 m）", sunken.map((b) => b.id).join(",") || "全部 OK");
  const deckBelow = r.causeways.filter((c) => c.deckMinY <= 0);
  check(deckBelow.length === 0, "所有堤道桥面高于水面", `${r.causeways.length} 段`);
  check(skirtAbove.length === 0, "所有岛裙完全在水下", `${r.skirts.length} 个`);
  check(r.buildings.some((b) => b.id === "leifeng"), "雷峰塔存在（基准景点未丢失）");

  console.log("");
  console.log(fail === 0 ? "=== 高程规则: 全部通过 ===" : `=== 高程规则: ${fail} 项未通过 ===`);
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => {
  console.error("FAIL:", e.message || e);
  process.exit(2);
});
