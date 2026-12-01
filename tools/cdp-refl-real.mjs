// Place the camera over REAL water and verify the reflection branch executes.
//
// Earlier attempts computed the camera position from the pagoda anchor plus a
// fixed offset, which repeatedly landed on 夕照山's slope (terrain +8 m) instead of
// on the lake. This version asks the terrain where the water actually is.
const CDP = "http://127.0.0.1:9333";
const URL = "http://127.0.0.1:4173/?quality=high";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
import fs from "node:fs";
import path from "node:path";

const OUT = process.argv[2] || "artifacts/stage2/refl-real";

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

const READY = `(() => {
  const s = document.getElementById("loading-screen");
  return !!(s && (s.hidden || s.classList.contains("is-hidden")));
})()`;

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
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
  await sleep(1500);
  const res = await fetch(CDP + "/json/new?about:blank", { method: "PUT" });
  const t = await res.json();
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((a, b) => {
    ws.addEventListener("open", a, { once: true });
    ws.addEventListener("error", () => b(new Error("ws")), { once: true });
  });
  const cdp = new Cdp(ws);
  const ev = async (expression) => {
    const q = await cdp.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (q.exceptionDetails) throw new Error(JSON.stringify(q.exceptionDetails).slice(0, 800));
    return q.result?.value;
  };
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 1600,
    height: 1000,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await cdp.send("Page.navigate", { url: URL });
  for (let i = 0; i < 360; i++) {
    await sleep(500);
    if (await ev(READY)) break;
  }
  await sleep(2500);

  // 1. Find a genuine water point by scanning a grid over the lake basin.
  const water = await ev(`(() => {
    const h = window.__WEST_LAKE__.terrainHeightAt;
    const pq = window.__WEST_LAKE__.pois().find(p => p.id === "leifeng").position;
    // The pagoda sits on a peninsula, so a 900 m fan around it contains almost no
    // open water. Search the whole lake basin instead and rank candidates by how
    // much water lies between them and the pagoda.
    let best = null;
    for (let x = -2000; x <= 2000; x += 40) {
      for (let z = -2000; z <= 2400; z += 40) {
        const y = h(x, z);
        if (y === null || y > -1.5) continue;      // deep water only
        const d = Math.hypot(x - pq.x, z - pq.z);
        if (d < 250 || d > 2600) continue;
        // No sight-line test: any ray from open water to the pagoda crosses the
        // shoreline, so a "nothing higher than 10 m along the ray" test rejects
        // every candidate. What matters is only that the camera is over deep
        // water; the pagoda is 71 m tall and visible over the intervening bank.
        if (!best || d < best.d) best = { x, z, d, y };
      }
    }
    return { pq, best };
  })()`);
  console.log("water point: " + JSON.stringify(water));
  if (!water.best) {
    console.log("FAIL: no deep water point with clear sight line");
    process.exit(1);
  }

  const { x: wx, z: wz } = water.best;
  const { pq } = water;

  // 2. Patch the water shader to visualise the reflection branch.
  const patched = await ev(`(() => {
    const scene = window.__WEST_LAKE_SCENE__;
    const mesh = scene.getObjectByName("lake-water");
    if (!mesh) return { ok: false, reason: "no lake-water" };
    const mat = mesh.material;
    const prev = mat.onBeforeCompile;
    mat.onBeforeCompile = function (shader) {
      prev.call(this, shader);
      const marker = "gl_FragColor.a *= mix(0.97, 1.0, edgeFade);";
      if (!shader.fragmentShader.includes(marker)) {
        window.__PATCH_MISS__ = true;
        return;
      }
      window.__PATCH_OK__ = true;
      shader.fragmentShader = shader.fragmentShader.replace(
        marker,
        marker + "\\n" +
        "  {\\n" +
        "    vec4 cp = uReflectionMatrix * vec4(vLakeWorldPos, 1.0);\\n" +
        "    vec2 uv = cp.xy / max(cp.w, 1e-4);\\n" +
        "    bool inside = (uv.x > 0.0 && uv.x < 1.0 && uv.y > 0.0 && uv.y < 1.0);\\n" +
        "    vec3 rt = texture2D(uReflectionMap, clamp(uv, 0.0, 1.0)).rgb;\\n" +
        "    float lum = dot(rt, vec3(0.333));\\n" +
        "    vec3 outc = inside ? (lum > 0.02 ? vec3(0.1, 1.0, 0.2) : vec3(0.1, 0.3, 1.0))\\n" +
        "                       : vec3(1.0, 0.1, 1.0);\\n" +
        "    gl_FragColor = vec4(outc, 1.0);\\n" +
        "  }\\n"
      );
    };
    mat.needsUpdate = true;
    return { ok: true };
  })()`);
  console.log("patch: " + JSON.stringify(patched));

  // 3. Camera on the water, aimed at the pagoda, low angle.
  await ev(`(() => {
    const r = window.__WEST_LAKE_RIG__;
    r.cancelFlight();
    r.controls.target.set(${pq.x}, 1.5, ${pq.z});
    r.camera.position.set(${wx}, 3.0, ${wz});
    r.controls.update();
    r.camera.position.set(${wx}, 3.0, ${wz});
    r.camera.lookAt(${pq.x}, 1.5, ${pq.z});
    return 1;
  })()`);
  await sleep(4500);

  const cam = await ev(`(() => {
    const p = window.__WEST_LAKE_RIG__.camera.position;
    return { pos: [+p.x.toFixed(0), +p.y.toFixed(1), +p.z.toFixed(0)],
             groundY: window.__WEST_LAKE__.terrainHeightAt(p.x, p.z),
             patchOk: window.__PATCH_OK__ === true, patchMiss: window.__PATCH_MISS__ === true };
  })()`);
  console.log("camera: " + JSON.stringify(cam));

  // 4. Capture.
  let prev = null, last = null;
  for (let i = 0; i < 30; i++) {
    await sleep(340);
    const s = await cdp.send("Page.captureScreenshot", { format: "png" });
    last = s.data;
    const luma = await ev(
      "(async()=>{const i=new Image();i.src='data:image/png;base64," + last + "';await i.decode();" +
        "const c=document.createElement('canvas');c.width=120;c.height=76;const x=c.getContext('2d');" +
        "x.drawImage(i,0,0,120,76);const d=x.getImageData(0,0,120,76).data;let L=0,n=0;" +
        "for(let k=0;k<d.length;k+=4){L+=(d[k]+d[k+1]+d[k+2])/3;n++;}return +(L/n).toFixed(2);})()"
    );
    if (typeof luma === "number" && luma > 10 && prev !== null && Math.abs(luma - prev) < 2.5) break;
    prev = luma;
  }
  fs.writeFileSync(path.join(OUT, "01-uv-debug.png"), Buffer.from(last, "base64"));

  const tally = await ev(`(async () => {
    const img = new Image();
    img.src = "data:image/png;base64," + ${JSON.stringify(last)};
    await img.decode();
    const c = document.createElement("canvas");
    const w = 400, h = 250; c.width = w; c.height = h;
    const ctx = c.getContext("2d");
    ctx.drawImage(img, 0, 0, img.width, img.height, 0, 0, w, h);
    const d = ctx.getImageData(0, 0, w, h).data;
    let green = 0, blue = 0, magenta = 0, other = 0;
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i], g = d[i+1], b = d[i+2];
      if (r > 100 && g < 90 && b > 100) magenta++;
      else if (g > 150 && r < 120 && b < 120) green++;
      else if (b > 150 && r < 90 && g < 120) blue++;
      else other++;
    }
    const n = d.length / 4;
    return { greenPct: +(green/n*100).toFixed(1), bluePct: +(blue/n*100).toFixed(1),
             magentaPct: +(magenta/n*100).toFixed(1), otherPct: +(other/n*100).toFixed(1) };
  })()`);
  console.log("frame tally: " + JSON.stringify(tally));
  process.exit(0);
})().catch((e) => {
  console.error("FAIL:", e.message);
  process.exit(2);
});
