// Measure the causeway avenue spacing distribution.
//
// The earlier planting used a fixed 10.5 m stride with +/-37% jitter, which read as
// a regular avenue. The fix draws the interval itself from a noise field. This tool
// measures the actual nearest-neighbour spacing along each causeway row and reports
// its coefficient of variation, so "it looks less regular" becomes a number.
//
// Before the fix: mean 10.5 m, CV ~0.21 (fixed stride).
// After the fix:  CV should rise noticeably (clumped planting).
//
// Run: node tools/audit-causeway-spacing.mjs [cdpUrl] [pageUrl]
const CDP = process.argv[2] || "http://127.0.0.1:9333";
const URL = process.argv[3] || "http://127.0.0.1:4173/?quality=high";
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
  await sleep(2500);

  const out = await ev(
    cdp,
    `(() => {
       const scene = window.__WEST_LAKE_SCENE__;
       const centrelines = window.__WEST_LAKE__.causewayCentrelines();

       // Collect every instanced tree position (any InstancedMesh whose name marks
       // a tree canopy / trunk tier).
       const pts = [];
       scene.traverse((o) => {
         if (!o.isInstancedMesh) return;
         const n = o.name || "";
         if (!/canopy|trunk/.test(n)) return;
         const m = o.instanceMatrix.array;
         for (let i = 0; i < o.count; i++) {
           pts.push([m[i * 16 + 12], m[i * 16 + 14]]);
         }
       });

       const distToLine = (x, z, line) => {
         let best = Infinity;
         for (let i = 0; i < line.length; i++) {
           const p = line[i];
           const dx = x - p.x, dz = z - p.z;
           const d = dx * dx + dz * dz;
           if (d < best) best = d;
         }
         return Math.sqrt(best);
       };

       // For each causeway, take trees within 25 m of the centreline, project them
       // onto arc length, and measure consecutive spacings.
       const report = {};
       for (const [key, line] of Object.entries(centrelines)) {
         if (!line || line.length < 2) continue;
         // Arc length table.
         const seg = [0];
         for (let i = 1; i < line.length; i++) {
           seg.push(seg[i - 1] + Math.hypot(line[i].x - line[i - 1].x,
                                            line[i].z - line[i - 1].z));
         }
         const near = [];
         for (const [x, z] of pts) {
           if (distToLine(x, z, line) > 25) continue;
           // Nearest segment -> arc length.
           let bestD = Infinity, bestS = 0;
           for (let i = 1; i < line.length; i++) {
             const a = line[i - 1], b = line[i];
             const dx = b.x - a.x, dz = b.z - a.z;
             const L2 = dx * dx + dz * dz;
             let t = L2 === 0 ? 0 : ((x - a.x) * dx + (z - a.z) * dz) / L2;
             t = Math.max(0, Math.min(1, t));
             const px = a.x + dx * t, pz = a.z + dz * t;
             const dd = (x - px) * (x - px) + (z - pz) * (z - pz);
             if (dd < bestD) { bestD = dd; bestS = seg[i - 1] + Math.sqrt(L2) * t; }
           }
           near.push(bestS);
         }
         near.sort((a, b) => a - b);
         // Consecutive spacings, ignoring pairs closer than 1 m (same-tree duplicate
         // tiers).
         const gaps = [];
         for (let i = 1; i < near.length; i++) {
           const g = near[i] - near[i - 1];
           if (g > 1) gaps.push(g);
         }
         if (gaps.length < 10) { report[key] = { trees: near.length, note: "too few" }; continue; }
         const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length;
         const variance = gaps.reduce((a, b) => a + (b - mean) * (b - mean), 0) / gaps.length;
         const sd = Math.sqrt(variance);
         const sortedG = gaps.slice().sort((a, b) => a - b);
         report[key] = {
           trees: near.length,
           gaps: gaps.length,
           mean: +mean.toFixed(2),
           sd: +sd.toFixed(2),
           cv: +(sd / mean).toFixed(3),
           p10: +sortedG[Math.floor(sortedG.length * 0.1)].toFixed(1),
           p90: +sortedG[Math.floor(sortedG.length * 0.9)].toFixed(1),
         };
       }
       return report;
     })()`
  );

  console.log("=== 堤道行道树间距分布 ===");
  console.log("causeway        trees   gaps    mean     sd     CV    p10    p90");
  let worst = null;
  for (const [k, v] of Object.entries(out || {})) {
    if (v.note) {
      console.log(`${k.padEnd(14)} ${String(v.trees).padStart(5)}   ${v.note}`);
      continue;
    }
    console.log(
      `${k.padEnd(14)} ${String(v.trees).padStart(5)} ${String(v.gaps).padStart(6)}` +
        ` ${String(v.mean).padStart(7)} ${String(v.sd).padStart(6)} ${String(v.cv).padStart(6)}` +
        ` ${String(v.p10).padStart(6)} ${String(v.p90).padStart(6)}`
    );
    if (!worst || v.cv < worst.cv) worst = { key: k, ...v };
  }

  console.log("");
  if (worst) {
    console.log(
      `最低 CV = ${worst.cv} (${worst.key})。修复前固定株距 CV 约 0.21，` +
        `低于 0.30 视为仍过于规则。`
    );
    const ok = worst.cv >= 0.3;
    console.log(ok ? "RESULT: 行距已足够随机 ✔" : "RESULT: 行距仍偏规则 ✘");
    process.exit(ok ? 0 : 1);
  }
  process.exit(2);
})().catch((e) => {
  console.error("FAIL:", e.message || e);
  process.exit(2);
});
