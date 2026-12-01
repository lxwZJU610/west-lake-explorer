// Force the reflection to an extreme strength and capture the frame.
//
// This separates two hypotheses that look identical on screen:
//   A. the reflection TEXTURE is empty/black  -> forcing strength changes nothing
//   B. the reflection WORKS but is too subtle -> forcing strength changes the water
const CDP = "http://127.0.0.1:9333";
const URL = "http://127.0.0.1:4173/?quality=high";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
import fs from "node:fs";
import path from "node:path";

const OUT = process.argv[2] || "artifacts/stage2/refl-probe";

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
    if (q.exceptionDetails) throw new Error(JSON.stringify(q.exceptionDetails).slice(0, 600));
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

  // Camera low over the water looking at the pagoda from the south.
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

  const testTarget = await ev(`(() => {
    const refl = window.__WEST_LAKE_REFLECTION__;
    const rt = refl.renderTarget;
    if (!rt) return { ok: false, reason: "no target" };
    const renderer = window.__WEST_LAKE_RENDERER__;
    // The target is HalfFloatType, so reading into a Uint8Array reinterprets the
    // half-float bit patterns as bytes and reports pure black. Use the matching
    // float buffer and scale to 0-255 for comparison.
    const isHalf = rt.texture.type === 1016 || rt.texture.type === 1015;
    let buf;
    if (isHalf) buf = new Uint16Array(rt.width * rt.height * 4);
    else buf = new Uint8Array(rt.width * rt.height * 4);
    renderer.readRenderTargetPixels(rt, 0, 0, rt.width, rt.height, buf);
    let sum = 0, nonBlack = 0, maxV = 0;
    const n = buf.length / 4;
    for (let i = 0; i < buf.length; i += 4) {
      let v;
      if (isHalf) {
        // Decode IEEE-754 half float.
        const hf = (x) => {
          const s = (x & 0x8000) ? -1 : 1, e = (x >> 10) & 0x1f, f = x & 0x3ff;
          if (e === 0) return s * Math.pow(2, -14) * (f / 1024);
          if (e === 31) return f ? NaN : s * Infinity;
          return s * Math.pow(2, e - 15) * (1 + f / 1024);
        };
        v = ((hf(buf[i]) + hf(buf[i + 1]) + hf(buf[i + 2])) / 3) * 255;
      } else {
        v = (buf[i] + buf[i + 1] + buf[i + 2]) / 3;
      }
      sum += v;
      if (v > 8) nonBlack++;
      if (v > maxV) maxV = v;
    }
    return { ok: true, w: rt.width, h: rt.height,
      meanLuma: +(sum / n).toFixed(2),
      nonBlackPct: +((nonBlack / n) * 100).toFixed(1),
      maxLuma: maxV };
  })()`);
  console.log("reflection target: " + JSON.stringify(testTarget));

  const shot = async (name) => {
    let prev = null, last = null;
    for (let i = 0; i < 30; i++) {
      await sleep(320);
      const s = await cdp.send("Page.captureScreenshot", { format: "png" });
      last = s.data;
      const luma = await ev(
        cdp,
        "(async()=>{const i=new Image();i.src='data:image/png;base64," + s.data + "';await i.decode();" +
          "const c=document.createElement('canvas');c.width=120;c.height=76;const x=c.getContext('2d');" +
          "x.drawImage(i,0,0,120,76);const d=x.getImageData(0,0,120,76).data;let L=0,n=0;" +
          "for(let k=0;k<d.length;k+=4){L+=(d[k]+d[k+1]+d[k+2])/3;n++;}return +(L/n).toFixed(2);})()"
      );
      if (typeof luma === "number" && luma > 12 && prev !== null && Math.abs(luma - prev) < 2.5) break;
      prev = luma;
    }
    const file = path.join(OUT, name + ".png");
    fs.writeFileSync(file, Buffer.from(last, "base64"));
    const B64 = last;
    const stats = await ev(
      cdp,
      `(async () => {
         const B64 = "${B64}";
         const img = new Image();
         img.src = "data:image/png;base64," + B64;
         await img.decode();
         const c = document.createElement('canvas');
         const w = 400, h = 250;
         c.width = w; c.height = h;
         const ctx = c.getContext('2d');
         ctx.drawImage(img, 0, Math.round(img.height * 0.5), img.width,
                       Math.round(img.height * 0.5), 0, 0, w, h);
         const d = ctx.getImageData(0, 0, w, h).data;
         let r = 0, g = 0, b = 0, n = 0;
         for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i+1]; b += d[i+2]; n++; }
         return { r: +(r/n).toFixed(1), g: +(g/n).toFixed(1), b: +(b/n).toFixed(1) };
       })()`
    );
    console.log(`  ${name}: ${JSON.stringify(stats)}`);
    return stats;
  };

  console.log("=== baseline (strength 0.9) ===");
  const base = await shot("01-normal");

  // Force the material's own uniform to an absurd value, bypassing setReflection
  // so the per-frame call cannot reset it.
  console.log("=== forced strength 6.0 ===");
  await ev(`(() => {
    const s = window.__WATER_SHADER__;
    if (!s) return "no shader";
    s.uniforms.uReflectionStrength.value = 6.0;
    return "ok";
  })()`);
  await sleep(2500);
  await shot("02-force6");

  await ev(`(() => {
    const s = window.__WATER_SHADER__;
    if (!s) return 0;
    s.uniforms.uReflectionGain.value = 6.0;
    return 1;
  })()`);
  await sleep(2500);
  await shot("03-gain6");

  console.log("done");
  process.exit(0);
})().catch((e) => {
  console.error("FAIL:", e.message);
  process.exit(2);
});
