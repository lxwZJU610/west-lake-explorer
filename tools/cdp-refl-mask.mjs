// Instrument the water shader in the live page: force gl_FragColor to visualise
// the reflection mask, so it is obvious whether the branch is entered and what
// reflUV/reflAmount evaluate to.
const CDP = "http://127.0.0.1:9333";
const URL = "http://127.0.0.1:4173/?quality=high";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
import fs from "node:fs";
import path from "node:path";

const OUT = process.argv[2] || "artifacts/stage2/refl-mask";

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

  await ev(`(() => {
    const r = window.__WEST_LAKE_RIG__;
    const pq = window.__WEST_LAKE__.pois().find(p => p.id === "leifeng").position;
    r.cancelFlight();
    r.controls.target.set(pq.x, 26, pq.z);
    r.camera.position.set(pq.x - 50, 9, pq.z + 430);
    r.controls.update();
    r.camera.position.set(pq.x - 50, 9, pq.z + 430);
    r.camera.lookAt(r.controls.target);
    return 1;
  })()`);
  await sleep(4000);

  const shot = async (name) => {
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
      if (typeof luma === "number" && luma > 12 && prev !== null && Math.abs(luma - prev) < 2.5) break;
      prev = luma;
    }
    fs.writeFileSync(path.join(OUT, name + ".png"), Buffer.from(last, "base64"));
    console.log("  wrote " + name);
  };

  // Replace the water fragment shader with an instrumented build. The original
  // onBeforeCompile is replaced, so everything is re-declared here.
  const patch = await ev(`(() => {
    const scene = window.__WEST_LAKE_SCENE__;
    const water = scene.getObjectByName("lake-water");
    if (!water) return { ok: false, reason: "no water" };
    const mat = water.material;
    const prev = mat.onBeforeCompile;
    mat.onBeforeCompile = function (shader) {
      // Let the original inject all its uniforms/functions first.
      prev.call(this, shader);
      // Now post-process the assembled source: replace the final alpha line with a
      // visualisation of the reflection branch.
      const marker = "gl_FragColor.a *= mix(0.97, 1.0, edgeFade);";
      if (!shader.fragmentShader.includes(marker)) return;
      shader.fragmentShader = shader.fragmentShader.replace(
        marker,
        marker +
        "\\n#ifdef DEBUG_REFL\\n" +
        "  {\\n" +
        "    vec4 cp2 = uReflectionMatrix * vec4(vLakeWorldPos, 1.0);\\n" +
        "    vec2 uv2 = cp2.xy / max(cp2.w, 1e-4);\\n" +
        "    vec3 show = vec3(step(0.0, uv2.x) * step(uv2.x, 1.0), step(0.0, uv2.y) * step(uv2.y, 1.0), 0.0);\\n" +
        "    if (uv2.x < 0.0 || uv2.x > 1.0 || uv2.y < 0.0 || uv2.y > 1.0) {\\n" +
        "      show = vec3(1.0, 0.0, 1.0);\\n" +
        "    }\\n" +
        "    vec3 rt = texture2D(uReflectionMap, clamp(uv2, 0.0, 1.0)).rgb;\\n" +
        "    gl_FragColor.rgb = rt;\\n" +
        "  }\\n" +
        "#endif\\n"
      );
      shader.uniforms.DEBUG_REFL = { value: 1 };
      // Define the DEBUG_REFL macro so the block compiles in.
      shader.fragmentShader = "#define DEBUG_REFL\\n" + shader.fragmentShader;
    };
    mat.needsUpdate = true;
    return { ok: true };
  })()`);
  console.log("patch: " + JSON.stringify(patch));

  await sleep(500);
  await ev(`(() => { const r = window.__WEST_LAKE_RIG__;
    r.camera.position.x += 2; r.controls.update(); return 1; })()`);
  await sleep(4000);
  await shot("01-reflection-uv-visualised");

  // Report what the mask shows.
  const analysis = await ev(`(async () => {
    return "see png";
  })()`);
  void analysis;
  console.log("done");
  process.exit(0);
})().catch((e) => {
  console.error("FAIL:", e.message);
  process.exit(2);
});
