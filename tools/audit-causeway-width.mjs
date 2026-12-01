// Report what measureCausewayWidths actually returns, before any capping.
//
// The stage-four assertion compares the MODELLED half-width against the OSM median.
// After raising the cap from 1.15x to 1.6x the modelled width barely moved
// (13.2 -> 13.8 m), which means the measured values themselves are below the
// OSM median — the cap was not the limiter.
const CDP = "http://127.0.0.1:9333";
const URL = "http://127.0.0.1:4173/?quality=high";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 900));
  return r.result?.value;
};

(async () => {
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

  // Measure the actual land half-width around the 白堤 centreline, independently of
  // the app's own probe: march along the perpendicular and test terrain height.
  const out = await ev(
    cdp,
    `(() => {
       const scene = window.__WEST_LAKE_SCENE__;
       const lines = window.__WEST_LAKE__.causewayCentrelines();
       const h = window.__WEST_LAKE__.terrainHeightAt;
       void 0;

       const measure = (key) => {
         const line = lines[key];
         if (!line || line.length < 2) return null;
         const widths = [];
         const STEP = 0.5;
         const MAX = 80;
         for (let i = 0; i < line.length; i++) {
           const a = line[Math.max(0, i - 1)];
           const b = line[Math.min(line.length - 1, i + 1)];
           let tx = b.x - a.x, tz = b.z - a.z;
           const L = Math.hypot(tx, tz) || 1;
           tx /= L; tz /= L;
           const nx = -tz, nz = tx;
           const p = line[i];
           // Land test: the terrain here is the lake bed under the water, so the
           // deck height is irrelevant. What matters is where the LAKE SURFACE stops.
           // Use the app own water polygon test instead of terrain height.
           const isWater = (x, z) => {
             const y = h(x, z);
             return y !== null && y < -0.2;
           };
           const march = (sx, sz) => {
             let last = 0;
             for (let d = 0; d <= MAX; d += STEP) {
               if (isWater(p.x + sx * d, p.z + sz * d)) break;
               last = d;
             }
             return last;
           };
           const l = march(nx, nz);
           const r = march(-nx, -nz);
           widths.push(l + r);
         }
         widths.sort((a, b) => a - b);
         const median = widths[Math.floor(widths.length / 2)];
         const p10 = widths[Math.floor(widths.length * 0.1)];
         const p90 = widths[Math.floor(widths.length * 0.9)];
         return { n: widths.length, median: +median.toFixed(1),
                  p10: +p10.toFixed(1), p90: +p90.toFixed(1),
                  half: +(median / 2).toFixed(1) };
       };

       const result = {};
       for (const key of ["baidi", "sudi", "gushanRoad"]) {
         result[key] = measure(key);
       }
       return result;
     })()`
  );

  console.log("=== 独立测量的堤道陆地宽度（沿中心线法向，terrain >= deck-0.4）===");
  for (const [k, v] of Object.entries(out || {})) {
    if (!v) {
      console.log(`  ${k}: (no data)`);
      continue;
    }
    console.log(
      `  ${k.padEnd(12)} full ${String(v.median).padStart(6)} m  ` +
        `(half ${String(v.half).padStart(5)} m)  p10=${v.p10} p90=${v.p90}  n=${v.n}`
    );
  }
  process.exit(0);
})().catch((e) => {
  console.error("FAIL:", e.message || e);
  process.exit(2);
});
