// Measure how much of the rendered hillside reads as bare soil/rock.
//
// The satellite calibration says the real 北高峰-南高峰 ridge system is 89.6%
// vegetated with only 6.2% bare ground. This tool measures the same statistic on the
// RENDERED scene so the material thresholds can be checked against that number
// instead of against an opinion.
//
// Method: put the camera in an orthographic-ish top-down view over the hills, capture
// a frame, and classify the terrain pixels with the same colour rules the satellite
// script uses. Compares the bare fraction.
//
// Run: node tools/audit-hill-materials.mjs [cdpUrl] [pageUrl]
const CDP = process.argv[2] || "http://127.0.0.1:9333";
const URL = process.argv[3] || "http://127.0.0.1:4173/?quality=high";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
import fs from "node:fs";
import path from "node:path";

const OUT = process.argv[4] || "artifacts/hill-materials";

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

const ev = async (conn, expression) => {
  const r = await conn.send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 900));
  return r.result?.value;
};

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
  await sleep(1200);
  const res = await fetch(CDP + "/json/new?about:blank", { method: "PUT" });
  const t = await res.json();
  const cdp = await connect(t.webSocketDebuggerUrl);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 1600,
    height: 1000,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await cdp.send("Page.navigate", { url: URL });
  for (let i = 0; i < 400; i++) {
    await sleep(500);
    const ready = await ev(
      cdp,
      `(() => { const s = document.getElementById("loading-screen");
        return !!(s && (s.hidden || s.classList.contains("is-hidden"))); })()`
    );
    if (ready) break;
  }
  await sleep(2000);

  // Hide UI and look down on the western ridge system from above.
  await ev(
    cdp,
    `(() => {
       const s = document.createElement("style");
       s.textContent = "#hud,#label-layer,.overlay,#panel-pois,#poi-info,#stats,#attribution" +
                       ",#help-panel,#export-panel{display:none!important}";
       document.head.appendChild(s);
       return 1;
     })()`
  );
  await ev(cdp, `window.__WEST_LAKE__.debug.setAll(false)`);

  // Top-down over the hills west of the lake (北高峰 / 南高峰).
  await ev(
    cdp,
    `(() => {
       const r = window.__WEST_LAKE_RIG__;
       r.cancelFlight();
       r.controls.target.set(-1500, 0, 700);
       r.camera.position.set(-1500, 2400, 720);
       r.controls.update();
       r.camera.position.set(-1500, 2400, 720);
       r.camera.lookAt(-1500, 0, 700);
       return 1;
     })()`
  );
  await sleep(4500);

  // Capture a stable frame.
  let prev = null;
  let last = null;
  for (let i = 0; i < 30; i++) {
    await sleep(340);
    const s = await cdp.send("Page.captureScreenshot", { format: "png" });
    last = s.data;
    const luma = await ev(
      cdp,
      "(async()=>{const i=new Image();i.src='data:image/png;base64," + last + "';await i.decode();" +
        "const c=document.createElement('canvas');c.width=120;c.height=76;const x=c.getContext('2d');" +
        "x.drawImage(i,0,0,120,76);const d=x.getImageData(0,0,120,76).data;let L=0,n=0;" +
        "for(let k=0;k<d.length;k+=4){L+=(d[k]+d[k+1]+d[k+2])/3;n++;}return +(L/n).toFixed(2);})()"
    );
    if (typeof luma === "number" && luma > 10 && prev !== null && Math.abs(luma - prev) < 2.5) break;
    prev = luma;
  }
  fs.writeFileSync(path.join(OUT, "hills-topdown.png"), Buffer.from(last, "base64"));

  // Classify the frame with the SAME rules as the satellite script.
  const stats = await ev(
    cdp,
    `(async () => {
       const img = new Image();
       img.src = "data:image/png;base64," + ${JSON.stringify(last)};
       await img.decode();
       const W = 400, H = 250;
       const c = document.createElement("canvas");
       c.width = W; c.height = H;
       const ctx = c.getContext("2d");
       ctx.drawImage(img, 0, 0, img.width, img.height, 0, 0, W, H);
       const d = ctx.getImageData(0, 0, W, H).data;
       let veg = 0, bare = 0, built = 0, water = 0, other = 0;
       for (let i = 0; i < d.length; i += 4) {
         const r = d[i], g = d[i+1], b = d[i+2];
         const mx = Math.max(r,g,b), mn = Math.min(r,g,b);
         const sat = mx === 0 ? 0 : (mx - mn) / mx;
         if (b > r + 10 && b > 30) water++;
         else if (g >= r && g >= b && sat >= 0.14) veg++;
         else if (mx > 145 && sat < 0.20) built++;
         else if (mx < 95) other++;
         else bare++;
       }
       const n = d.length / 4;
       return {
         vegPct: +(veg/n*100).toFixed(2),
         barePct: +(bare/n*100).toFixed(2),
         builtPct: +(built/n*100).toFixed(2),
         waterPct: +(water/n*100).toFixed(2),
         otherPct: +(other/n*100).toFixed(2),
       };
     })()`
  );

  console.log("=== 渲染画面（俯视西部山体）材质占比 ===");
  console.log(JSON.stringify(stats, null, 1));
  console.log("");
  console.log("=== 对照：真实影像（同区域）===");
  console.log("  植被 89.59%  裸地 6.23%  建成 0.93%  其他 3.25%");
  console.log("");
  const ok = stats.barePct <= 15;
  console.log(
    ok
      ? `裸地占比 ${stats.barePct}% —— 与真实 6.2% 同量级，阈值合理 ✔`
      : `裸地占比 ${stats.barePct}% —— 明显高于真实 6.2%，阈值仍偏激进 ✘`
  );
  process.exit(ok ? 0 : 1);
})().catch((e) => {
  console.error("FAIL:", e.message || e);
  process.exit(2);
});
