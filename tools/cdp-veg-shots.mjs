// Vegetation-module before/after captures + scene diagnostics.
//
// Why a separate harness from tools/cdp-stage2-shots.mjs:
//   * this one serves `dist-veg` on 4174 / CDP 9334, so it never touches the
//     other workstream's dist/ + 4173/9333 pair;
//   * it adds a `diag` mode that inspects the live vegetation InstancedMeshes
//     (geometry, material, per-instance ground contact) so a visual defect can
//     be attributed to placement, LOD tiering or material instead of guessed at.
//
// Usage:
//   node tools/cdp-veg-shots.mjs <outDir> [mode]
//     mode = shots        fixed 5-camera set (default)
//            diag         dump vegetation mesh / material / placement report
//            shots:<mut>  mutate materials first, then shoot
//                         mut = noalpha | repeat | novertexcolor | nofoliage
//            solo:<name>  hide everything except one vegetation mesh and put
//                         the camera next to one of its instances
import fs from "node:fs";
import path from "node:path";

const OUT = process.argv[2] || "artifacts/stage2/veg/before";
const MODE = process.argv[3] || "shots";
const CDP = process.env.VEG_CDP || "http://127.0.0.1:9334";
const URL = process.env.VEG_URL || "http://127.0.0.1:4174/";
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
  const r = await cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 1200));
  return r.result?.value;
};

/** Fixed acceptance viewpoints: [name, camera, target, note]. */
const SHOTS = [
  ["30-foliage-close", { x: -350, y: 4, z: 352 }, { x: -372, y: 3.5, z: 432 }, "近景树冠：黑叶/缺面/悬空"],
  ["31-trees-causeway", { x: -300, y: 22, z: 250 }, { x: -360, y: 3, z: 430 }, "苏堤行道树：间距/朝向/冠幅"],
  ["32-trees-hill", { x: -300, y: 60, z: -700 }, { x: -700, y: 40, z: -950 }, "山坡林：疏密与层次"],
  ["33-trees-far", { x: 900, y: 420, z: 900 }, { x: -1500, y: 200, z: -1600 }, "远景山林：天际线林地覆盖"],
  ["34-shore-willow", { x: 240, y: 8, z: 300 }, { x: 120, y: 3, z: 520 }, "湖岸柳树：贴地/朝向"],
];

/** Walk every InstancedMesh under the vegetation group. */
const VEG_WALK = `
(() => {
  const scene = window.__WEST_LAKE_SCENE__;
  if (!scene) return { error: 'no scene' };
  let root = null;
  scene.traverse((o) => { if (!root && o.name === 'vegetation') root = o; });
  if (!root) return { error: 'no vegetation group' };
  const out = [];
  root.traverse((o) => {
    if (!o.isInstancedMesh) return;
    const g = o.geometry;
    const tri = g.index ? g.index.count / 3 : g.attributes.position.count / 3;
    const m = o.material;
    out.push({
      name: o.name,
      visible: o.visible,
      count: o.count,
      trisPerInstance: Math.round(tri),
      totalTris: Math.round(tri) * o.count,
      hasPhase: !!g.attributes.instancePhase,
      mat: m.name || m.type,
      matProps: {
        map: !!m.map,
        wrap: m.map ? m.map.wrapS : null,
        alphaTest: m.alphaTest,
        vertexColors: m.vertexColors,
        side: m.side,
        color: m.color ? m.color.getHexString() : null,
        metalness: m.metalness,
        transparent: m.transparent,
      },
      bbox: g.boundingBox ? { minY: g.boundingBox.min.y, maxY: g.boundingBox.max.y,
                               minX: g.boundingBox.min.x, maxX: g.boundingBox.max.x } : null,
    });
  });
  return out;
})()`;

/**
 * Compare each instance base against the terrain height field.
 * A positive delta = the instance origin sits ABOVE the ground (floating);
 * negative = buried. Only tree species are checked; lotus sits on water.
 */
const VEG_GROUND = `
(() => {
  const scene = window.__WEST_LAKE_SCENE__;
  const api = window.__WEST_LAKE__;
  let root = null;
  scene.traverse((o) => { if (!root && o.name === 'vegetation') root = o; });
  const hAt = (x, z) => api.terrainHeightAt(x, z);
  const report = {};
  root.traverse((o) => {
    if (!o.isInstancedMesh) return;
    const arr = o.instanceMatrix.array;
    let floating = 0, buried = 0, maxFloat = 0, maxSink = 0, checked = 0;
    const worst = [];
    for (let i = 0; i < o.count; i++) {
      const x = arr[i * 16 + 12], y = arr[i * 16 + 13], z = arr[i * 16 + 14];
      const h = hAt(x, z);
      if (h === null || h === undefined) continue;
      checked++;
      const d = y - h;
      if (d > 1.5) { floating++; if (d > maxFloat) maxFloat = d; }
      if (d < -1.0) { buried++; if (-d > maxSink) maxSink = -d; }
      if ((d > 3 || d < -2) && worst.length < 6) worst.push({ x: +x.toFixed(1), z: +z.toFixed(1), y: +y.toFixed(2), h: +h.toFixed(2), d: +d.toFixed(2) });
    }
    report[o.name] = { checked, floating, buried, maxFloat: +maxFloat.toFixed(1), maxSink: +maxSink.toFixed(1), worst };
  });

  return report;
})()`;

const MUTATIONS = {
  noalpha: `
    (() => {
      const scene = window.__WEST_LAKE_SCENE__;
      let root = null; scene.traverse((o) => { if (!root && o.name === 'vegetation') root = o; });
      const seen = new Set();
      root.traverse((o) => {
        if (!o.isInstancedMesh || seen.has(o.material)) return;
        seen.add(o.material);
        o.material.map = null;
        o.material.alphaTest = 0;
        o.material.needsUpdate = true;
      });
      return 'noalpha applied to ' + seen.size + ' materials';
    })()`,
  repeat: `
    (() => {
      const scene = window.__WEST_LAKE_SCENE__;
      let root = null; scene.traverse((o) => { if (!root && o.name === 'vegetation') root = o; });
      const seen = new Set();
      root.traverse((o) => {
        if (!o.isInstancedMesh || seen.has(o.material)) return;
        seen.add(o.material);
        if (o.material.map) { o.material.map.wrapS = o.material.map.wrapT = 1000; o.material.map.needsUpdate = true; }
        o.material.needsUpdate = true;
      });
      return 'repeat applied to ' + seen.size + ' materials';
    })()`,
  novertexcolor: `
    (() => {
      const scene = window.__WEST_LAKE_SCENE__;
      let root = null; scene.traverse((o) => { if (!root && o.name === 'vegetation') root = o; });
      const seen = new Set();
      root.traverse((o) => {
        if (!o.isInstancedMesh || seen.has(o.material)) return;
        seen.add(o.material);
        o.material.vertexColors = false;
        o.material.needsUpdate = true;
      });
      return 'novertexcolor applied to ' + seen.size + ' materials';
    })()`,
  highalpha: `
    (() => {
      const scene = window.__WEST_LAKE_SCENE__;
      let root = null; scene.traverse((o) => { if (!root && o.name === 'vegetation') root = o; });
      const seen = new Set();
      root.traverse((o) => { if (!o.isInstancedMesh || seen.has(o.material)) return; seen.add(o.material); o.material.alphaTest = 0.95; o.material.needsUpdate = true; });
      return 'highalpha ' + seen.size;
    })()`,
  frontonly: `
    (() => {
      const scene = window.__WEST_LAKE_SCENE__;
      let root = null; scene.traverse((o) => { if (!root && o.name === 'vegetation') root = o; });
      const seen = new Set();
      root.traverse((o) => { if (!o.isInstancedMesh || seen.has(o.material)) return; seen.add(o.material); o.material.side = 0; o.material.needsUpdate = true; });
      return 'frontonly ' + seen.size;
    })()`,
  noshadow: `
    (() => {
      const scene = window.__WEST_LAKE_SCENE__;
      let root = null; scene.traverse((o) => { if (!root && o.name === 'vegetation') root = o; });
      let n = 0;
      root.traverse((o) => { if (o.isInstancedMesh) { o.receiveShadow = false; o.castShadow = false; n++; } });
      return 'noshadow on ' + n + ' meshes';
    })()`,
  white: `
    (() => {
      const scene = window.__WEST_LAKE_SCENE__;
      let root = null; scene.traverse((o) => { if (!root && o.name === 'vegetation') root = o; });
      const seen = new Set();
      root.traverse((o) => {
        if (!o.isInstancedMesh || seen.has(o.material)) return;
        seen.add(o.material);
        o.material.color.setRGB(1, 1, 1);
        o.material.needsUpdate = true;
      });
      return 'white applied';
    })()`,
};

/** Isolate one mesh: hide the rest, aim the camera at one of its instances. */
const soloExpr = (target) => `
(() => {
  const scene = window.__WEST_LAKE_SCENE__;
  const rig = window.__WEST_LAKE_RIG__;
  let root = null; scene.traverse((o) => { if (!root && o.name === 'vegetation') root = o; });
  const meshes = [];
  root.traverse((o) => { if (o.isInstancedMesh) meshes.push(o); });
  const target = meshes.find((m) => m.name === ${JSON.stringify(target)});
  if (!target) return { error: 'no mesh ' + ${JSON.stringify(target)}, names: meshes.map((m) => m.name) };
  // REMOVE the sibling meshes rather than hiding them: the per-frame LOD update
  // re-asserts .visible, so hiding alone is undone on the next frame.
  for (const m of meshes) if (m !== target) m.parent.remove(m);
  target.visible = true;
  const arr = target.instanceMatrix.array;
  let best = null;
  for (let i = 0; i < target.count; i++) {
    const x = arr[i * 16 + 12], y = arr[i * 16 + 13], z = arr[i * 16 + 14];
    const d = Math.hypot(x + 360, z - 430);
    if (!best || d < best.d) best = { x, y, z, d, i };
  }
  rig.cancelFlight();
  const cam = { x: best.x + 11, y: best.y + 6, z: best.z + 11 };
  rig.camera.position.set(cam.x, cam.y, cam.z);
  rig.controls.target.set(best.x, best.y + 4.5, best.z);
  rig.controls.update();
  return { target: target.name, instance: best.i, at: best };
})()`;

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

  let ready = false;
  for (let i = 0; i < 150; i++) {
    await sleep(1000);
    if (await ev(cdp, "!!(window.__WEST_LAKE__ && window.__WEST_LAKE__.ready)")) {
      const hidden = await ev(
        cdp,
        `(()=>{const s=document.getElementById('loading-screen');return !s||s.hidden||s.classList.contains('is-hidden');})()`
      );
      if (hidden) { ready = true; break; }
    }
  }
  if (!ready) console.log("WARN: page not reported ready; continuing");
  await sleep(2500);

  await ev(
    cdp,
    `(() => { const s=document.createElement('style'); s.id='shot-css';
       s.textContent='#hud,#label-layer,#toast,.overlay,.loading-screen{display:none !important}';
       document.head.appendChild(s); return 'ok'; })()`
  );

  const setCam = async (cam, tgt) => {
    await ev(
      cdp,
      `(() => { const r = window.__WEST_LAKE_RIG__; r.cancelFlight();
         r.camera.position.set(${cam.x}, ${cam.y}, ${cam.z});
         r.controls.target.set(${tgt.x}, ${tgt.y}, ${tgt.z});
         r.controls.update(); return 'ok'; })()`
    );
    await sleep(1000);
  };
  const shoot = async (name) => {
    const s = await cdp.send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(s.data, "base64"));
    console.log(`shot ${name}`);
  };
  const stats = async () => {
    const s = await ev(
      cdp,
      `(() => { const r = window.__WEST_LAKE_RENDERER__;
         return r ? { calls: r.info.render.calls, tris: r.info.render.triangles,
                      geoms: r.info.memory.geometries, textures: r.info.memory.textures } : null; })()`
    );
    const counts = await ev(cdp, "window.__WEST_LAKE__.counts()");
    return { render: s, counts };
  };

  if (MODE.startsWith("diag")) {
    const meshes = await ev(cdp, VEG_WALK);
    const ground = await ev(cdp, VEG_GROUND);
    const st = await stats();
    fs.writeFileSync(path.join(OUT, "veg-diag.json"), JSON.stringify({ meshes, ground, stats: st, errors }, null, 2));
    console.log("meshes:", Array.isArray(meshes) ? meshes.length : meshes);
    console.log(JSON.stringify({ stats: st.render, counts: st.counts }, null, 1));
    if (Array.isArray(meshes)) {
      for (const m of meshes) {
        console.log(
          `${m.name.padEnd(26)} vis=${m.visible ? 1 : 0} n=${String(m.count).padStart(5)} ` +
            `tri=${String(m.trisPerInstance).padStart(4)} tot=${String(m.totalTris).padStart(8)} ` +
            `mat=${m.mat} map=${m.matProps.map ? 1 : 0} aT=${m.matProps.alphaTest} vc=${m.matProps.vertexColors ? 1 : 0}`
        );
      }
    }
    for (const [k, v] of Object.entries(ground || {})) {
      if (v.floating || v.buried)
        console.log(`GROUND ${k.padEnd(24)} float=${v.floating} buried=${v.buried} maxFloat=${v.maxFloat} maxSink=${v.maxSink}`);
    }
    console.log("runtime errors:", errors.length);
    process.exit(errors.length ? 1 : 0);
  }

  if (MODE.startsWith("solo:")) {
    // MODE = solo:<meshName>[:<mutation>]
    const parts = MODE.slice(5).split(":");
    const target = parts[0];
    const mut = parts[1] || process.env.VEG_MUT || "";
    if (mut) {
      const expr = MUTATIONS[mut];
      if (!expr) throw new Error("unknown mutation " + mut);
      console.log(await ev(cdp, expr));
      await sleep(400);
    }
    const info = await ev(cdp, soloExpr(target));
    console.log("solo:", JSON.stringify(info));
    await sleep(1500);
    await shoot(`solo-${target}${mut ? "-" + mut : ""}`);
    process.exit(0);
  }

  if (MODE.startsWith("shots:")) {
    const mut = MODE.slice(6);
    const expr = MUTATIONS[mut];
    if (!expr) throw new Error("unknown mutation " + mut);
    console.log(await ev(cdp, expr));
    await sleep(800);
  }

  if (MODE.startsWith("eval:")) {
    const file = MODE.slice(5);
    const src = fs.readFileSync(file, "utf8");
    const out = await ev(cdp, src);
    console.log(JSON.stringify(out, null, 2));
    process.exit(0);
  }

  for (const [name, cam, tgt, note] of SHOTS) {
    await setCam(cam, tgt);
    await shoot(name);
    console.log(`     ${note}`);
  }

  const st = await stats();
  console.log("stats:", JSON.stringify(st.render));
  fs.writeFileSync(
    path.join(OUT, `shots-${MODE.replace(/[:]/g, "-")}.json`),
    JSON.stringify({ mode: MODE, shots: SHOTS.map(([name, cam, tgt, note]) => ({ name, cam, tgt, note })), stats: st, errors }, null, 2)
  );
  console.log("runtime errors:", errors.length);
  process.exit(errors.length ? 1 : 0);
})().catch((e) => {
  console.error("FAIL:", e);
  process.exit(2);
});
