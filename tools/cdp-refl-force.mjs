// Decisive test: crank the reflection uniform to an absurd value and see whether
// the rendered water changes at all.
//
// If the picture is identical at strength 0.9 and strength 50, then the reflection
// branch in the water shader is not contributing — regardless of the texture
// containing data.
const CDP = "http://127.0.0.1:9333";
const URL = "http://127.0.0.1:4173/?quality=high";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
import fs from "node:fs";
import path from "node:path";

const OUT = process.argv[2] || "artifacts/stage2/refl-force";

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
    if (q.exceptionDetails) throw new Error(JSON.stringify(q.exceptionDetails).slice(0, 700));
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

  // Freeze the camera at a low angle over the water, looking at the pagoda.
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
    const stats = await ev(
      `(async () => {
         const img = new Image();
         img.src = "data:image/png;base64," + ${JSON.stringify(last)};
         await img.decode();
         const c = document.createElement("canvas");
         const w = 300, h = 300;
         c.width = w; c.height = h;
         const ctx = c.getContext("2d");
         // water occupies the lower half of this framing
         ctx.drawImage(img, 0, Math.round(img.height * 0.52), img.width,
                       Math.round(img.height * 0.46), 0, 0, w, h);
         const d = ctx.getImageData(0, 0, w, h).data;
         let r = 0, g = 0, b = 0, n = 0;
         for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i+1]; b += d[i+2]; n++; }
         return { r: +(r/n).toFixed(2), g: +(g/n).toFixed(2), b: +(b/n).toFixed(2) };
       })()`
    );
    console.log(`  ${name}: ${JSON.stringify(stats)}`);
    return stats;
  };

  const normal = await shot("01-normal");

  // Bypass setReflection (it runs every frame and would overwrite us) by patching
  // the value on the compiled shader object, then force a re-render by nudging
  // the camera so reflection.update() runs again.
  const forced = await ev(`(() => {
    const shader = window.__WATER_SHADER__;
    if (!shader) return { ok: false };
    shader.uniforms.uReflectionStrength.value = 40.0;
    shader.uniforms.uReflectionGain.value = 8.0;
    return { ok: true, strength: shader.uniforms.uReflectionStrength.value };
  })()`);
  console.log("  forced uniforms: " + JSON.stringify(forced));
  await sleep(500);
  // Nudge camera to trigger a fresh reflection render.
  await ev(`(() => { const r = window.__WEST_LAKE_RIG__;
    r.camera.position.x += 3; r.controls.update(); return 1; })()`);
  await sleep(3000);
  const big = await shot("02-forced");

  const d =
    Math.abs(normal.r - big.r) + Math.abs(normal.g - big.g) + Math.abs(normal.b - big.b);
  console.log("\ncolor delta between normal and forced: " + d.toFixed(2));
  console.log(d > 3 ? "RESULT: reflected term IS contributing" : "RESULT: reflected term is NOT contributing");
  process.exit(0);
})().catch((e) => {
  console.error("FAIL:", e.message);
  process.exit(2);
});
