// Force the water to display its reflection UV coordinates and the branch state,
// so the reason the reflection term is discarded becomes visible.
//
// Colours:
//   magenta = reflUV outside [0,1]  (branch rejected by the bounds check)
//   green   = inside [0,1], shows the sampled reflection texture
//   blue    = inside [0,1] but the sampled texture is black
const CDP = "http://127.0.0.1:9333";
const URL = "http://127.0.0.1:4173/?quality=high";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
import fs from "node:fs";
import path from "node:path";

const OUT = process.argv[2] || "artifacts/stage2/refl-uv";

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

  // Camera on the water, looking across the lake at the pagoda, low angle so the
  // lake fills the lower half of the frame.
  await ev(`(() => {
    const r = window.__WEST_LAKE_RIG__;
    const pq = window.__WEST_LAKE__.pois().find(p => p.id === "leifeng").position;
    r.cancelFlight();
    r.controls.target.set(pq.x, 2, pq.z);
    const cx = pq.x - 60, cy = 4.5, cz = pq.z + 520;
    r.camera.position.set(cx, cy, cz);
    r.controls.update();
    r.camera.position.set(cx, cy, cz);
    r.camera.lookAt(pq.x, 2, pq.z);
    return 1;
  })()`);
  await sleep(4000);

  const info = await ev(`(() => {
    const p = window.__WEST_LAKE_RIG__.camera.position;
    return { pos: [+p.x.toFixed(0), +p.y.toFixed(1), +p.z.toFixed(0)],
             groundY: window.__WEST_LAKE__.terrainHeightAt(p.x, p.z) };
  })()`);
  console.log("camera: " + JSON.stringify(info));

  const patch = await ev(`(() => {
    const scene = window.__WEST_LAKE_SCENE__;
    const water = scene.getObjectByName("lake-water");
    if (!water) return "no water";
    const mat = water.material;
    const prev = mat.onBeforeCompile;
    mat.onBeforeCompile = function (shader) {
      prev.call(this, shader);
      const marker = "gl_FragColor.a *= mix(0.97, 1.0, edgeFade);";
      if (!shader.fragmentShader.includes(marker)) return "no marker";
      shader.fragmentShader = shader.fragmentShader.replace(
        marker,
        marker + "\\n" +
        "  {\\n" +
        "    vec4 cp = uReflectionMatrix * vec4(vLakeWorldPos, 1.0);\\n" +
        "    vec2 uv = cp.xy / max(cp.w, 1e-4);\\n" +
        "    bool inside = (uv.x > 0.0 && uv.x < 1.0 && uv.y > 0.0 && uv.y < 1.0);\\n" +
        "    vec3 rt = texture2D(uReflectionMap, clamp(uv, 0.0, 1.0)).rgb;\\n" +
        "    float rtLum = dot(rt, vec3(0.333));\\n" +
        "    vec3 outc = inside ? (rtLum > 0.02 ? vec3(0.0, 1.0, 0.0) : vec3(0.0, 0.2, 1.0))\\n" +
        "                       : vec3(1.0, 0.0, 1.0);\\n" +
        "    gl_FragColor.rgb = outc;\\n" +
        "    gl_FragColor.a = 1.0;\\n" +
        "  }\\n"
      );
    };
    mat.needsUpdate = true;
    return "ok";
  })()`);
  console.log("patch: " + patch);

  await sleep(600);
  await ev(`(() => { const r = window.__WEST_LAKE_RIG__;
    r.camera.position.x += 1.5; r.controls.update(); return 1; })()`);
  await sleep(4000);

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
  const file = path.join(OUT, "01-uv-debug.png");
  fs.writeFileSync(file, Buffer.from(last, "base64"));
  console.log("wrote " + file);

  // Count the colours in the water half to quantify the outcome.
  const tally = await ev(`(async () => {
    const img = new Image();
    img.src = "data:image/png;base64," + ${JSON.stringify(last)};
    await img.decode();
    const c = document.createElement("canvas");
    const w = 400, h = 250;
    c.width = w; c.height = h;
    const ctx = c.getContext("2d");
    ctx.drawImage(img, 0, Math.round(img.height * 0.55), img.width,
                  Math.round(img.height * 0.45), 0, 0, w, h);
    const d = ctx.getImageData(0, 0, w, h).data;
    let magenta = 0, green = 0, blue = 0, other = 0;
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i], g = d[i+1], b = d[i+2];
      if (r > 120 && g < 80 && b > 120) magenta++;
      else if (g > 120 && r < 80) green++;
      else if (b > 120 && r < 80) blue++;
      else other++;
    }
    const n = d.length / 4;
    return { magentaPct: +(magenta/n*100).toFixed(1), greenPct: +(green/n*100).toFixed(1),
             bluePct: +(blue/n*100).toFixed(1), otherPct: +(other/n*100).toFixed(1) };
  })()`);
  console.log("water-half tally: " + JSON.stringify(tally));
  process.exit(0);
})().catch((e) => {
  console.error("FAIL:", e.message);
  process.exit(2);
});
