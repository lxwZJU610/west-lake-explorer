// For every instanced vegetation mesh, test each instance position against the
// REAL lake polygon. Report exactly how many are standing in open water.
const CDP = process.argv[2] || "http://127.0.0.1:9333";
const URL = process.argv[3] || "http://127.0.0.1:4173/";
import fs from "node:fs";
import path from "node:path";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Cdp {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map(); this.h = new Map();
    ws.addEventListener("message", (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id !== undefined && this.pending.has(m.id)) {
        const { resolve, reject } = this.pending.get(m.id);
        this.pending.delete(m.id);
        m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
      } else if (m.method && this.h.has(m.method)) for (const f of this.h.get(m.method)) f(m.params);
    });
  }
  on(m, f) { if (!this.h.has(m)) this.h.set(m, []); this.h.get(m).push(f); }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      this.pending.set(id, { resolve: res, reject: rej });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); rej(new Error("timeout " + method)); } }, 120000);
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
const ev = async (cdp, e) => {
  const r = await cdp.send("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 600));
  return r.result?.value;
};

// --- Load the real lake polygon in Node -----------------------------------
const ROOT = process.cwd();
const TS = fs.readFileSync(path.join(ROOT, "src/data/geodata.generated.ts"), "utf8");
const js = TS.split("\n").filter((l) => {
  const t = l.trim();
  if (!t || t.startsWith("//") || t.startsWith("/*") || t.startsWith("*")) return false;
  if (t.startsWith("export interface") || t.startsWith("export type")) return false;
  if (t.startsWith("interface ") || t.startsWith("type ")) return false;
  return true;
}).join("\n")
  .replace(/\bexport const\b/g, "const")
  .replace(/:\s*GeodataOrigin\b/g, "")
  .replace(/:\s*\{ outer: Ring\[\]; holes: Ring\[\] \}/g, "")
  .replace(/:\s*Record<string, Ring\[\]>/g, "")
  .replace(/:\s*Record<string, \{ lat: number; lon: number; osm: string \}>/g, "")
  .replace(/:\s*Ring\s*\|\s*null/g, "")
  .replace(/:\s*Ring\[\]/g, "")
  .replace(/:\s*Ring\b/g, "");
const mod = await import("data:text/javascript;base64," + Buffer.from(js + "\nexport { LAKE_SHORELINE };", "utf8").toString("base64"));
const { LAKE_SHORELINE } = mod;
const outer = LAKE_SHORELINE.outer, holes = LAKE_SHORELINE.holes;

function pointInRings(x, z, rings) {
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, zi] = ring[i], [xj, zj] = ring[j];
      if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
    }
  }
  return inside;
}
const isWater = (x, z) => pointInRings(x, z, outer) && !pointInRings(x, z, holes);

(async () => {
  const res = await fetch(`${CDP}/json/new?about:blank`, { method: "PUT" });
  const t = await res.json();
  const cdp = await connect(t.webSocketDebuggerUrl);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await cdp.send("Page.navigate", { url: URL });
  for (let i = 0; i < 60; i++) {
    await sleep(1000);
    if (await ev(cdp, `!!window.__WEST_LAKE__`)) {
      if (await ev(cdp, `(()=>{const s=document.getElementById('loading-screen');return !s||s.hidden||s.classList.contains('is-hidden');})()`)) break;
    }
  }
  await sleep(1500);

  // Extract instance positions per mesh.
  const dump = JSON.parse(await ev(cdp, `(() => {
    const root = window.__WEST_LAKE_SCENE__;
    const out = [];
    root.traverse((o) => {
      if (!o.isInstancedMesh) return;
      const arr = o.instanceMatrix.array;
      const pts = [];
      const step = Math.max(1, Math.floor(o.count / 600));
      for (let i = 0; i < o.count; i += step) {
        pts.push([+arr[i*16+12].toFixed(1), +arr[i*16+13].toFixed(2), +arr[i*16+14].toFixed(1)]);
      }
      out.push({ name: o.name, count: o.count, sampled: pts.length, pts });
    });
    return JSON.stringify(out);
  })()`));

  console.log("=== instances standing in OPEN WATER (real OSM polygon test) ===\n");
  let totalBad = 0;
  for (const m of dump) {
    const bad = m.pts.filter(([x, , z]) => isWater(x, z));
    if (bad.length > 0) {
      totalBad += bad.length;
      console.log(`${m.name}: ${bad.length}/${m.sampled} sampled instances in water  (mesh count ${m.count})`);
      for (const b of bad.slice(0, 5)) console.log(`     x=${b[0]} y=${b[1]} z=${b[2]}`);
    } else {
      console.log(`${m.name}: clean (0/${m.sampled} in water)`);
    }
  }
  console.log(`\nTOTAL in-water sampled instances: ${totalBad}`);
  process.exit(0);
})().catch((e) => { console.error("FAIL:", e); process.exit(2); });
