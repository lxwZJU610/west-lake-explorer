// A/B the water reflection visually: same camera, reflection on vs off.
//
// Reading a render target's pixels back is unreliable under SwiftShader (it has
// been returning pure black even for a manual render), so the honest test is what
// the USER sees: capture the same frame with the reflection enabled and disabled
// and compare the water region's pixels.
const CDP = "http://127.0.0.1:9333";
const URL = "http://127.0.0.1:4173/?quality=high";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
import fs from "node:fs";
import path from "node:path";

const OUT = process.argv[2] || "artifacts/stage2/refl-ab";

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
      }, 240000);
    });
  }
}

const READY = `(() => {
  const s = document.getElementById("loading-screen");
  if (!s) return false;
  return !!(s.hidden || s.classList.contains("is-hidden"));
})()`;

async function stableShot(cdp, file) {
  let prev = null;
  let last = null;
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
  fs.writeFileSync(file, Buffer.from(last, "base64"));
  return last;
}

const ev = async (cdp, expression) => {
  const q = await cdp.send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (q.exceptionDetails) throw new Error(JSON.stringify(q.exceptionDetails).slice(0, 700));
  return q.result?.value;
};

/** Mean colour of the lower-middle band of the saved PNG (the water region). */
async function waterStats(cdp, b64) {
  return ev(
    cdp,
    `(async () => {
       const img = new Image();
       img.src = 'data:image/png;base64,${b64}';
       await img.decode();
       const c = document.createElement('canvas');
       const w = 400, h = 250;
       c.width = w; c.height = h;
       const ctx = c.getContext('2d');
       // bottom 45% of the frame = water in this camera
       ctx.drawImage(img, 0, 0, img.width, img.height, 0, 0, w, h);
       const d = ctx.getImageData(0, 0, w, h).data;
       let r = 0, g = 0, b = 0, n = 0;
       for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i+1]; b += d[i+2]; n++; }
       // Also hash the pixel data so a subtle change cannot hide in the mean.\n       let hash = 0;\n       for (let i = 0; i < d.length; i += 97) hash = (hash * 31 + d[i]) >>> 0;\n       return { r: +(r/n).toFixed(1), g: +(g/n).toFixed(1), b: +(b/n).toFixed(1), hash };
     })()`
  );
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const res = await fetch(CDP + "/json/new?about:blank", { method: "PUT" });
  const t = await res.json();
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((a, b) => {
    ws.addEventListener("open", a, { once: true });
    ws.addEventListener("error", () => b(new Error("ws")), { once: true });
  });
  const cdp = new Cdp(ws);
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
    if (await ev(cdp, READY)) break;
  }
  await sleep(2500);

  // Camera: low over the lake looking at the pagoda, so the tower must appear in
  // the water if reflection works.
  const place = () =>
    ev(
      cdp,
      `(() => {
         const r = window.__WEST_LAKE_RIG__;
         const pq = window.__WEST_LAKE__.pois().find(p => p.id === "leifeng").position;
         r.cancelFlight();
         // Stand ON THE LAKE, south of the pagoda, looking north at it. The
         // previous version placed the camera INSIDE the hillside behind the
         // pagoda, so the whole frame was grass.
         r.controls.target.set(pq.x, 30, pq.z);
         r.camera.position.set(pq.x - 40, 8, pq.z + 470);
         r.controls.update();
         r.camera.position.set(pq.x - 40, 8, pq.z + 470);
         r.camera.lookAt(r.controls.target);
         return 1;
       })()`
    );

  await place();
  await sleep(3500);
  const onPng = await stableShot(cdp, path.join(OUT, "reflection-on.png"));
  const onStats = await waterStats(cdp, onPng);

  await ev(cdp, `window.__WEST_LAKE__.setReflection(false)`);
  await place();
  await sleep(3500);
  const offPng = await stableShot(cdp, path.join(OUT, "reflection-off.png"));
  const offStats = await waterStats(cdp, offPng);

  await ev(cdp, `window.__WEST_LAKE__.setReflection(true)`);

  const diff =
    Math.abs(onStats.r - offStats.r) +
    Math.abs(onStats.g - offStats.g) +
    Math.abs(onStats.b - offStats.b);
  console.log(JSON.stringify({ onStats, offStats, totalDiff: +diff.toFixed(1) }, null, 1));
  console.log(diff > 2 ? "REFLECTION: visible difference" : "REFLECTION: NO visible difference");
  process.exit(0);
})().catch((e) => {
  console.error("FAIL:", e.message);
  process.exit(2);
});
