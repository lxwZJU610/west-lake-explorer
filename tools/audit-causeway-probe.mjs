// Report the raw output of measureCausewayWidths, before capping and smoothing.
//
// This is evaluated in Node against the generated geodata, reproducing exactly what
// the browser does (the same land predicate: the OSM water polygon).
import { readFileSync } from "node:fs";

function loadModule(rel) {
  const src = readFileSync(rel, "utf8");
  // Pull out the data arrays we need without a TS toolchain.
  return src;
}

// --- OSM lake polygon ------------------------------------------------------
const geo = readFileSync("src/data/geodata.generated.ts", "utf8");
const eq = geo.indexOf("= {", geo.indexOf("export const LAKE_SHORELINE"));
const bodyEnd = geo.indexOf("\n};", eq + 2);
const LAKE = eval("(" + geo.slice(eq + 2, bodyEnd + 2) + ")");

// --- Causeway centrelines --------------------------------------------------
const cwSrc = loadModule("src/data/causeways.generated.ts");
function centrelineOf(key) {
  const m = cwSrc.match(new RegExp(key + ":\\s*\\{[\\s\\S]*?centreline:\\s*\\[([\\s\\S]*?)\\]"));
  if (!m) return null;
  return eval("[" + m[1] + "]");
}

// --- Point-in-polygon (same even-odd test the app uses) --------------------
function inRing(x, z, ring) {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], zi = ring[i][1];
    const xj = ring[j][0], zj = ring[j][1];
    if (zi > z !== zj > z) {
      const xCross = ((xj - xi) * (z - zi)) / (zj - zi) + xi;
      if (x < xCross) c = !c;
    }
  }
  return c;
}
function isWater(x, z) {
  let w = false;
  for (const r of LAKE.outer) if (inRing(x, z, r)) w = !w;
  if (!w) return false;
  for (const r of LAKE.holes) if (inRing(x, z, r)) return false;
  return true;
}
const isLand = (x, z) => !isWater(x, z);

// --- Reimplement measureCausewayWidths exactly as the app does ------------
function measure(key, maxProbe = 140) {
  const pts = centrelineOf(key);
  if (!pts) return null;
  const probe = (px, pz, dx, dz) => {
    const COARSE = 4, BISECT = 5;
    let lastLand = 0, firstWater = -1;
    for (let d = 0; d <= maxProbe; d += COARSE) {
      if (!isLand(px + dx * d, pz + dz * d)) { firstWater = d; break; }
      lastLand = d;
    }
    if (firstWater < 0) return null;   // land continues: not a causeway edge
    let lo = lastLand, hi = firstWater;
    for (let k = 0; k < BISECT; k++) {
      const mid = (lo + hi) / 2;
      if (isLand(px + dx * mid, pz + dz * mid)) lo = mid;
      else hi = mid;
    }
    return (lo + hi) / 2;
  };

  const segLen = [0];
  for (let i = 1; i < pts.length; i++) {
    segLen.push(segLen[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
  }
  const totalLen = segLen[segLen.length - 1];
  const frameAt = (s) => {
    const cl = Math.max(0, Math.min(totalLen, s));
    let i = 1;
    while (i < segLen.length - 1 && segLen[i] < cl) i++;
    const a = pts[i - 1], b = pts[i];
    const seg = segLen[i] - segLen[i - 1];
    const t = seg > 1e-6 ? (cl - segLen[i - 1]) / seg : 0;
    const x = a.x + (b.x - a.x) * t;
    const z = a.z + (b.z - a.z) * t;
    let tx = b.x - a.x, tz = b.z - a.z;
    const L = Math.hypot(tx, tz) || 1;
    tx /= L; tz /= L;
    return { x, z, nx: -tz, nz: tx };
  };

  const SPACING = 2;
  const samples = Math.max(2, Math.round(totalLen / SPACING));
  const dense = [];
  for (let k = 0; k <= samples; k++) {
    const s = (totalLen * k) / samples;
    const f = frameAt(s);
    const left = probe(f.x, f.z, f.nx, f.nz);
    const right = probe(f.x, f.z, -f.nx, -f.nz);
    const total = (left !== null && right !== null) ? left + right : null;
    dense.push({ s, total });
  }
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    const s = segLen[i];
    let lo = 0, hi = dense.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (dense[mid].s < s) lo = mid + 1;
      else hi = mid;
    }
    let pick = dense[lo];
    if (lo > 0 && Math.abs(dense[lo - 1].s - s) < Math.abs(pick.s - s)) pick = dense[lo - 1];
    out.push({ i, s: +s.toFixed(0), total: pick.total === null ? null : +pick.total.toFixed(1) });
  }
  return { pts: pts.length, totalLen: +totalLen.toFixed(0), out };
}

console.log("=== 探针原始输出（未钳制、未平滑）===\n");
for (const key of ["baidi", "sudi", "gushanRoad"]) {
  const r = measure(key);
  if (!r) continue;
  const valid = r.out.filter((o) => o.total !== null);
  const vals = valid.map((o) => o.total).sort((a, b) => a - b);
  const nullCount = r.out.length - valid.length;
  const med = vals[Math.floor(vals.length / 2)];
  const p10 = vals[Math.floor(vals.length * 0.1)];
  const p90 = vals[Math.floor(vals.length * 0.9)];
  console.log(
    `${key.padEnd(12)} 点数 ${String(r.pts).padStart(3)}  长度 ${String(r.totalLen).padStart(5)} m  ` +
      `有效 ${valid.length}/${r.out.length}  全宽 min ${vals[0]} / p10 ${p10} / 中位 ${med} / p90 ${p90} / max ${vals[vals.length - 1]}`
  );
}
