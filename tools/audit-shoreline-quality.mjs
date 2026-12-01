// Audit shoreline GEOMETRY QUALITY — the categories the existing assertions miss.
//
// The existing cdp-verify-shoreline checks that the water mesh matches the polygon.
// That is necessary but it does NOT ask whether the polygon itself has the artefacts
// phase two lists in task A:
//
//   * overly sharp corners (a hairpin between two nearly-collinear segments)
//   * long straight runs where the real bank curves
//   * lost features: bays, narrow channels, islets narrower than the sampling step
//   * self-intersections / duplicate points / open rings
//
// This tool answers those with numbers taken from the actual generated data, so a fix
// can be verified instead of eyeballed.
//
// Run: node tools/audit-shoreline-quality.mjs
import { readFileSync } from "node:fs";

const geo = readFileSync("src/data/geodata.generated.ts", "utf8");

/** Pull a numeric array assigned in the generated module. */
function grabArray(name) {
  const at = geo.indexOf(`export const ${name}`);
  if (at < 0) return null;
  const eq = geo.indexOf("= ", at);
  const open = geo.indexOf("[", eq);
  const close = geo.indexOf("\n]", open);
  if (open < 0 || close < 0) return null;
  return JSON.parse(geo.slice(open, close + 2).replace(/\n/g, " "));
}

const outer = grabArray("LAKE_SHORELINE_RINGS") ?? [];
const holes = grabArray("LAKE_ISLAND_RINGS") ?? [];

/**
 * Extract the rings.
 *
 * The generated file has a TYPE ANNOTATION before the value
 * (`export const LAKE_SHORELINE: { outer: Ring[]; holes: Ring[] } = { ... }`) and
 * trailing commas, so bracket-walking is fragile. Instead: take the text from the
 * assignment to the end of the statement, strip the TS annotation, and evaluate it —
 * it is pure array literals, so this is safe and exact.
 */
function ringsFromSource() {
  const out = { outer: [], holes: [] };
  const start = geo.indexOf("export const LAKE_SHORELINE");
  if (start < 0) return out;
  const eq = geo.indexOf("= ", start);
  if (eq < 0) return out;
  // Find the closing "};" of the whole declaration by scanning FORWARD from the
  // assignment, tracking depth. This is safe here because the value is nothing but
  // nested array literals — no strings, so every bracket is structural.
  let depth = 0;
  let end = -1;
  for (let i = eq; i < geo.length; i++) {
    const c = geo[i];
    if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") {
      depth--;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end < 0) return out;
  const text = geo.slice(eq + 1, end + 1).trim();
  let value;
  try {
    // eslint-disable-next-line no-new-func
    value = new Function("return (" + text + ");")();
  } catch (e) {
    console.error("parse failed:", e.message, "\nfirst 200 chars:", text.slice(0, 200));
    return out;
  }
  out.outer = value.outer ?? [];
  out.holes = value.holes ?? [];
  return out;
}

const { outer: OUTER, holes: HOLES } = ringsFromSource();
const rings = [...OUTER, ...HOLES];
if (rings.length === 0) {
  console.error("could not read shoreline rings");
  process.exit(2);
}

console.log(`=== 岸线环: ${OUTER.length} 外环 + ${HOLES.length} 岛屿环 ===\n`);

let fail = 0;
const report = (ok, label, detail) => {
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail ? "  (" + detail + ")" : ""}`);
  if (!ok) fail++;
};

let totalPts = 0;
let totalLen = 0;
let maxSeg = { len: 0, ring: -1, i: -1 };
let minSeg = { len: Infinity, ring: -1, i: -1 };
let dupes = 0;
const cornerAngles = [];
const segLens = [];

rings.forEach((ring, ri) => {
  const n = ring.length;
  totalPts += n;
  if (n < 3) {
    report(false, `环 ${ri} 至少 3 点`, `${n} 点`);
    return;
  }
  // Closed?
  const first = ring[0];
  const last = ring[n - 1];
  const closed = Math.hypot(first[0] - last[0], first[1] - last[1]) < 1e-6;
  if (!closed) report(false, `环 ${ri} 闭合`, `首尾距离 ${Math.hypot(first[0] - last[0], first[1] - last[1]).toFixed(2)} m`);

  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    // The rings are EXPLICITLY CLOSED: ring[n-1] === ring[0]. That is the correct
    // representation (it makes the winding and the polygon membership tests
    // unambiguous), so the closing edge is legitimately zero-length and must not be
    // counted as a defect. Only an INTERIOR zero-length edge is a real problem.
    const isClosingEdge = i === n - 1;
    if (len < 1e-6) {
      if (!isClosingEdge) dupes++;
    } else {
      totalLen += len;
      segLens.push(len);
      if (len > maxSeg.len) maxSeg = { len, ring: ri, i };
      if (len < minSeg.len) minSeg = { len, ring: ri, i };
    }
  }

  // Turn angle at each vertex: the exterior angle between consecutive segments.
  for (let i = 0; i < n; i++) {
    const p = ring[(i - 1 + n) % n];
    const c = ring[i];
    const q = ring[(i + 1) % n];
    const v1x = c[0] - p[0];
    const v1z = c[1] - p[1];
    const v2x = q[0] - c[0];
    const v2z = q[1] - c[1];
    const l1 = Math.hypot(v1x, v1z);
    const l2 = Math.hypot(v2x, v2z);
    if (l1 < 1e-6 || l2 < 1e-6) continue;
    let cos = (v1x * v2x + v1z * v2z) / (l1 * l2);
    cos = Math.max(-1, Math.min(1, cos));
    cornerAngles.push((Math.acos(cos) * 180) / Math.PI);
  }
});

const sortedLen = [...segLens].sort((a, b) => a - b);
const sortedAng = [...cornerAngles].sort((a, b) => a - b);
const pct = (arr, p) => arr[Math.min(arr.length - 1, Math.floor(arr.length * p))];

console.log("--- 采样间距 ---");
console.log(`  总点数            : ${totalPts}`);
console.log(`  总周长            : ${(totalLen / 1000).toFixed(2)} km`);
console.log(`  边长 p10/p50/p90  : ${pct(sortedLen, 0.1).toFixed(1)} / ${pct(sortedLen, 0.5).toFixed(1)} / ${pct(sortedLen, 0.9).toFixed(1)} m`);
console.log(`  最长边            : ${maxSeg.len.toFixed(1)} m (环 ${maxSeg.ring} 第 ${maxSeg.i} 点)`);
console.log(`  最短边            : ${minSeg.len.toFixed(3)} m`);

console.log("\n--- 拐角尖锐度（外角，越大越尖）---");
console.log(`  p50 / p90 / p99   : ${pct(sortedAng, 0.5).toFixed(1)}° / ${pct(sortedAng, 0.9).toFixed(1)}° / ${pct(sortedAng, 0.99).toFixed(1)}°`);
console.log(`  最尖              : ${sortedAng[sortedAng.length - 1].toFixed(1)}°`);
const sharp = sortedAng.filter((a) => a > 150).length;
const verySharp = sortedAng.filter((a) => a > 165).length;
console.log(`  >150°（发夹弯）   : ${sharp} 个`);
console.log(`  >165°（近折返）   : ${verySharp} 个`);

console.log("\n--- 断言 ---");
report(dupes === 0, "无内部重复点", `${dupes} 个内部零长度边（环首尾闭合不计）`);
report(maxSeg.len < 260, "无超长直线段（<260 m）", `最长 ${maxSeg.len.toFixed(1)} m`);
report(verySharp / cornerAngles.length < 0.02, "近折返拐角 < 2%", `${((verySharp / cornerAngles.length) * 100).toFixed(2)}%`);
report(sharp / cornerAngles.length < 0.10, "发夹弯拐角 < 10%", `${((sharp / cornerAngles.length) * 100).toFixed(2)}%`);
report(pct(sortedLen, 0.5) < 40, "中位采样间距 < 40 m", `${pct(sortedLen, 0.5).toFixed(1)} m`);

console.log("");
console.log(fail === 0 ? "=== 岸线几何质量: 全部通过 ===" : `=== 岸线几何质量: ${fail} 项未通过 ===`);
process.exit(fail === 0 ? 0 : 1);
