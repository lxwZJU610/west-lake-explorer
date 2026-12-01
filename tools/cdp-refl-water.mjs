// Reflection visibility test from a camera that is verifiably OVER WATER.
//
// Every previous attempt placed the camera using the pagoda's anchor plus an
// offset, which put it on the hillside BEHIND the shore in some runs — so the
// frame contained no water at all and the reflection could not possibly show.
//
// This version first ASKS the scene where the water is (terrain.isWaterAt), then
// places the camera above an actually-water point and aims it at the pagoda.
const CDP = "http://127.0.0.1:9333";
const URL = "http://127.0.0.1:4173/?quality=high";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
import fs from "node:fs";
import path from "node:path";

const OUT = process.argv[2] || "artifacts/stage2/refl-water";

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

  // Find a water point between the pagoda and the lake centre, then stand a few
  // metres above it.
  const placement = await ev(`(() => {
    const terrain = window.__WEST_LAKE__.terrainHeightAt;
    const isWater = (x, z) => {
      const y = terrain(x, z);
      return y !== null && y < -0.2;
    };
    const pq = window.__WEST_LAKE__.pois().find(p => p.id === "leifeng").position;
    // Walk from the pagoda toward the lake centre until we are on water.
    const cx = 0, cz = 0;
    let ux = cx - pq.x, uz = cz - pq.z;
    const L = Math.hypot(ux, uz) || 1;
    ux /= L; uz /= L;
    let found = null;
    for (let d = 80; d <= 1400; d += 10) {
      const x = pq.x + ux * d;
      const z = pq.z + uz * d;
      if (isWater(x, z)) { found = { x, z, d }; break; }
    }
    return { pq, found, ux, uz };
  })()`);
  console.log("placement: " + JSON.stringify(placement));
  if (!placement.found) {
    console.log("FAIL: no water point found along the transect");
    process.exit(1);
  }

  const camX = placement.found.x;
  const camZ = placement.found.z;
  // OrbitControls owns the camera's spherical coordinates around `target`, so
  // writing `camera.position` and calling `update()` snaps it back. Compute the
  // desired offset and feed it through the controls' own spherical state instead.
  await ev(`(() => {
    const r = window.__WEST_LAKE_RIG__;
    r.cancelFlight();
    const tx = ${placement.pq.x}, ty = 2, tz = ${placement.pq.z};
    const cx = ${camX}, cy = 4.5, cz = ${camZ};
    r.controls.target.set(tx, ty, tz);
    // Offset from target; the controls will keep this radius/angle.
    const off = { x: cx - tx, y: cy - ty, z: cz - tz };
    const radius = Math.hypot(off.x, off.y, off.z);
    const theta = Math.atan2(off.x, off.z);
    const phi = Math.acos(Math.max(-1, Math.min(1, off.y / radius)));
    r.controls.minDistance = Math.min(r.controls.minDistance, radius);
    r.camera.position.set(cx, cy, cz);
    r.controls.update();
    // Re-assert after update in case it re-derived the position.
    r.camera.position.set(cx, cy, cz);
    r.camera.lookAt(tx, ty, tz);
    return { radius, theta, phi, minPolar: r.controls.minPolarAngle, maxPolar: r.controls.maxPolarAngle };
  })()`);
  await sleep(4500);

  const check = await ev(`(() => {
    const r = window.__WEST_LAKE_RIG__;
    const p = r.camera.position;
    const y = window.__WEST_LAKE__.terrainHeightAt(p.x, p.z);
    return { camPos: [+p.x.toFixed(0), +p.y.toFixed(0), +p.z.toFixed(0)],
             terrainUnderCamera: y === null ? null : +y.toFixed(2),
             overWater: y !== null && y < -0.2 };
  })()`);
  console.log("camera: " + JSON.stringify(check));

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
    return last;
  };

  await shot("01-reflection-on");
  await ev(`window.__WEST_LAKE__.setReflection(false)`);
  await sleep(2500);
  await ev(`(() => { const r = window.__WEST_LAKE_RIG__;
    r.camera.position.x += 1.5; r.controls.update(); return 1; })()`);
  await sleep(2500);
  await shot("02-reflection-off");
  await ev(`window.__WEST_LAKE__.setReflection(true)`);

  console.log("done");
  process.exit(0);
})().catch((e) => {
  console.error("FAIL:", e.message);
  process.exit(2);
});
