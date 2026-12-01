// Stage-one acceptance renders.
//
// Produces the organised acceptance material for the geographic skeleton:
//
//   10-map-model*.png     orthographic, north-up top-down views of the built
//                         scene at exactly the same extent as the OSM reference
//                         map, so the two can be compared pixel by pixel
//   20..28-*.png          perspective views: panorama, aerial, low altitude and
//                         one shot per key landmark, each from that scenic
//                         point's own configured camera
//   30-debug-*.png        close-ups with the geographic verification overlay on
//                         (shoreline / causeway centrelines / POI anchors)
//
// Writes artifacts/stage1-acceptance/acceptance-report.json with the scene
// statistics, the resolved scenic points and the exact camera of every shot.
//
// Usage: node tools/cdp-stage1-acceptance.mjs [cdpUrl] [pageUrl] [outDir]
import fs from "node:fs";
import path from "node:path";

const CDP = process.argv[2] || "http://127.0.0.1:9333";
// The headless test browser falls back to software rendering, which the
// app (correctly) maps to the lowest quality tier. Acceptance material must
// show the real high-quality path, so the tier is forced explicitly.
const URL = process.argv[3] || "http://127.0.0.1:4173/?quality=high";
const OUT = process.argv[4] || "artifacts/stage1-acceptance";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const reference = JSON.parse(
  fs.readFileSync(path.join(OUT, "reference-geometry.json"), "utf8")
);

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

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const res = await fetch(`${CDP}/json/new?about:blank`, { method: "PUT" });
  const target = await res.json();
  const cdp = await connect(target.webSocketDebuggerUrl);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");

  const errors = [];
  cdp.on("Runtime.exceptionThrown", (p) => errors.push(p?.exceptionDetails?.text || "exception"));
  cdp.on("Runtime.consoleAPICalled", (p) => {
    if (p.type === "error") errors.push((p.args || []).map((a) => a.value ?? a.description).join(" "));
  });

  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 1600,
    height: 1600,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await cdp.send("Page.navigate", { url: URL });

  // ---------------------------------------------------------------- boot ----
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
  check("scene boots and the loading overlay clears", ready);
  if (!ready) {
    console.error("boot failed; console errors:", errors.slice(0, 5));
    process.exit(2);
  }
  await sleep(2500);

  // ------------------------------------------------- chrome-free screenshots --
  await ev(
    cdp,
    `(() => {
      const style = document.createElement('style');
      style.id = 'acceptance-css';
      style.textContent = '#hud,#label-layer,#toast,#loading-screen,.overlay{display:none !important;}';
      document.head.appendChild(style);
      return 'ok';
    })()`
  );

  const manifest = {
    generatedBy: "tools/cdp-stage1-acceptance.mjs",
    url: URL,
    viewport: { width: 1600, height: 1600 },
    mapExtent: reference.mapExtent,
    shots: [],
    checks: {},
  };

  const shoot = async (name, note) => {
    const s = await cdp.send("Page.captureScreenshot", { format: "png" });
    const file = path.join(OUT, `${name}.png`);
    fs.writeFileSync(file, Buffer.from(s.data, "base64"));
    const stat = fs.statSync(file);
    manifest.shots.push({ name, note, bytes: stat.size });
    console.log(`shot ${name}  ${note}  (${(stat.size / 1024).toFixed(0)} kB)`);
  };

  // ------------------------------------------------------------- map views ---
  const { centreX, centreZ, halfSize, pixels } = reference.mapExtent;
  const orthoSpec = {
    kind: "ortho",
    centreX,
    centreZ,
    height: 4200,
    halfWidth: halfSize,
    halfHeight: halfSize,
  };

  // The map views use a swapped-in orthographic camera, but the planar water
  // reflection is still rendered from the interactive camera's mirrored view —
  // sampling it through a different projection paints bright sky patches on the
  // lake. Turn it off for the map shots (it is not part of what they measure).
  await ev(cdp, `(() => { window.__WEST_LAKE__.debug.setAll(false); window.__WEST_LAKE__.setReflection(false); return 'ok'; })()`);
  const mapping = await ev(cdp, `window.__WEST_LAKE__.setCamera(${JSON.stringify(orthoSpec)})`);
  await sleep(1200);
  check(
    "orthographic map camera is square at 1600 px",
    mapping && mapping.pixelsWide === pixels && mapping.pixelsHigh === pixels,
    JSON.stringify(mapping)
  );
  manifest.mapMapping = mapping;
  await shoot("10-map-model", "ortho top-down, north-up, model only");

  await ev(cdp, `(() => { window.__WEST_LAKE__.debug.setLayer('shoreline', true); return 'ok'; })()`);
  await sleep(700);
  await shoot("11-map-model-shoreline", "model + OSM shoreline overlay");

  await ev(cdp, `(() => { window.__WEST_LAKE__.debug.setLayer('causeways', true); window.__WEST_LAKE__.debug.setLayer('landmarks', true); return 'ok'; })()`);
  await sleep(700);
  await shoot("12-map-model-debug", "model + shoreline + causeway + landmark markers");

  // ------------------------------------------------ debug layer assertions --
  {
    const vis = await ev(cdp, `window.__WEST_LAKE__.debug.visibleLayers()`);
    check("debug overlay exposes 3 active layers", Array.isArray(vis) && vis.length === 3, JSON.stringify(vis));
    const counts = await ev(cdp, `window.__WEST_LAKE__.debug.counts()`);
    manifest.debugCounts = counts;
    check("shoreline layer built from all OSM rings", counts.shoreline >= 5, `${counts.shoreline} rings`);
    check("causeway layer marks every bridge span", counts.causeways === 6 + 2 + 1, `${counts.causeways} spans`);
    const marks = await ev(
      cdp,
      `(() => {
         const s = window.__WEST_LAKE_SCENE__;
         const g = s.getObjectByName('debug-overlay');
         return g ? { visible: g.visible, children: g.children.map(c => ({ n: c.name, v: c.visible })) } : null;
       })()`
    );
    check(
      "debug overlay group carries the three marker meshes",
      !!marks && marks.children.filter((c) => c.v).length === 3,
      JSON.stringify(marks)
    );
    const excluded = await ev(
      cdp,
      `(() => { const g = window.__WEST_LAKE_SCENE__.getObjectByName('debug-overlay'); return g ? g.userData.excludeFromExport === true : false; })()`
    );
    check("debug overlay is excluded from GLB export", excluded === true);
  }

  // ----------------------------------------------------- perspective views ---
  await ev(cdp, `(() => { window.__WEST_LAKE__.setCamera(null); window.__WEST_LAKE__.debug.setAll(false); window.__WEST_LAKE__.setReflection(true); return 'ok'; })()`);
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 1600,
    height: 1000,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await sleep(1200);

  const setRig = async (cam, tgt) => {
    await ev(
      cdp,
      `(() => {
        const rig = window.__WEST_LAKE_RIG__;
        rig.cancelFlight();
        rig.camera.position.set(${cam.x}, ${cam.y}, ${cam.z});
        rig.controls.target.set(${tgt.x}, ${tgt.y}, ${tgt.z});
        rig.controls.update();
        return 'ok';
      })()`
    );
    await sleep(900);
  };

  const presets = await ev(
    cdp,
    `(() => (window.__WEST_LAKE_CAMERA_PRESETS__ || null))()`
  );

  // Panorama / aerial / low altitude use fixed, documented viewpoints.
  const fixed = [
    ["20-panorama", { x: 620, y: 780, z: 1620 }, { x: -120, y: 0, z: -180 }, "全景鸟瞰 (HOME_VIEW)"],
    ["21-aerial-north", { x: 40, y: 620, z: -1450 }, { x: 0, y: 10, z: 320 }, "北望湖山"],
    ["22-low-altitude", { x: 980, y: 9, z: 760 }, { x: -420, y: 22, z: -520 }, "湖面低空：近水面视角"],
    ["23-lake-east-shore", { x: 1500, y: 120, z: 260 }, { x: -300, y: 10, z: -300 }, "东岸看湖心"],
  ];
  for (const [name, cam, tgt, note] of fixed) {
    await setRig(cam, tgt);
    await shoot(name, note);
  }

  // One shot from every scenic point's own configured camera, which also
  // exercises the derived 苏堤 / 白堤 camera placements.
  const pois = await ev(cdp, `window.__WEST_LAKE__.pois()`);
  check("scenic points resolved at runtime", Array.isArray(pois) && pois.length >= 14, `${pois?.length} points`);
  manifest.pois = pois;

  const baidi = pois.find((p) => p.id === "baidi");
  const sudi = pois.find((p) => p.id === "sudi");
  check("白堤 scenic point exists", !!baidi, baidi ? baidi.name : "missing");
  check(
    "苏堤 anchor is the derived centreline midpoint",
    !!sudi &&
      Math.abs(sudi.position.x - reference.causeways.sudi.midpoint[0]) < 0.01 &&
      Math.abs(sudi.position.z - reference.causeways.sudi.midpoint[1]) < 0.01,
    sudi ? `(${sudi.position.x.toFixed(1)}, ${sudi.position.z.toFixed(1)})` : "missing"
  );
  check(
    "白堤 anchor is the derived centreline midpoint",
    !!baidi &&
      Math.abs(baidi.position.x - reference.causeways.baidi.midpoint[0]) < 0.01 &&
      Math.abs(baidi.position.z - reference.causeways.baidi.midpoint[1]) < 0.01,
    baidi ? `(${baidi.position.x.toFixed(1)}, ${baidi.position.z.toFixed(1)})` : "missing"
  );

  const landmarkOrder = [
    "leifeng",
    "sudi",
    "baidi",
    "duanqiao",
    "santanyinyue",
    "baochuta",
    "gushan",
    "pinghuqiuyue",
  ];
  for (const id of landmarkOrder) {
    const poi = pois.find((p) => p.id === id);
    if (!poi) {
      check(`landmark ${id} exists`, false);
      continue;
    }
    await setRig(poi.camera, { x: poi.position.x, y: poi.position.y + 12, z: poi.position.z });
    await shoot(`3${String(landmarkOrder.indexOf(id)).padStart(2, "0")}-${id}`, `${poi.name}（景点自身机位）`);
  }

  // ------------------------------------------- debug close-ups (causeways) --
  await ev(
    cdp,
    `(() => { window.__WEST_LAKE__.debug.setLayer('causeways', true); window.__WEST_LAKE__.debug.setLayer('landmarks', true); window.__WEST_LAKE__.debug.setLayer('shoreline', true); return 'ok'; })()`
  );
  const closeups = [
    ["50-debug-sudi", { x: -600, y: 330, z: -520 }, { x: -330, y: 4, z: 420 }, "苏堤：中心线与六桥标记"],
    ["51-debug-baidi", { x: 240, y: 190, z: -700 }, { x: 540, y: 4, z: -1270 }, "白堤：中心线与断桥/锦带桥标记"],
    ["52-debug-leifeng", { x: 980, y: 260, z: 1900 }, { x: 640, y: 40, z: 1350 }, "雷峰塔：景点锚点标记"],
  ];
  for (const [name, cam, tgt, note] of closeups) {
    await setRig(cam, tgt);
    await shoot(name, note);
  }

  // ------------------------------------------------------------- statistics --
  const stats = await ev(
    cdp,
    `(() => {
       const el = document.getElementById('stats');
       return el ? el.textContent.replace(/\\s+/g, ' ').trim() : '';
     })()`
  );
  manifest.stats = stats;
  console.log("\nscene stats:", stats);

  const renderer = await ev(
    cdp,
    `(() => { const r = window.__WEST_LAKE_RENDERER__; return r ? { calls: r.info.render.calls, tris: r.info.render.triangles } : null; })()`
  );
  manifest.renderInfo = renderer;
  console.log("render info:", JSON.stringify(renderer));

  check("no runtime errors during the acceptance run", errors.length === 0, `${errors.length} errors`);
  if (errors.length) console.log(errors.slice(0, 8).join("\n"));

  manifest.checks = results;
  fs.writeFileSync(path.join(OUT, "acceptance-report.json"), JSON.stringify(manifest, null, 2), "utf8");
  console.log(`\n[acceptance] ${results.passed} passed, ${results.failed} failed`);
  if (results.failed) {
    for (const f of results.failures) console.log("  - " + f);
    process.exit(1);
  }
  process.exit(0);
})().catch((e) => {
  console.error("FAIL:", e);
  process.exit(2);
});
