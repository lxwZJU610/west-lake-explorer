// Diagnostic: how much "land" is being classified INSIDE the real lake polygon?
// Stray green patches over the water come from this, so quantify it and find
// which rings are responsible.
import fs from "node:fs";
import path from "node:path";

const ROOT = "C:\\Users\\jyliu\\Deepseek\\west-lake-explorer";
const TS = fs.readFileSync(path.join(ROOT, "src/data/geodata.generated.ts"), "utf8");

// Strip comments / type decls, keep literals.
const js = TS.split("\n")
  .filter((l) => {
    const t = l.trim();
    if (!t || t.startsWith("//") || t.startsWith("/*") || t.startsWith("*")) return false;
    if (t.startsWith("export interface") || t.startsWith("export type")) return false;
    if (t.startsWith("interface ") || t.startsWith("type ")) return false;
    return true;
  })
  .join("\n")
  .replace(/\bexport const\b/g, "const")
  .replace(/:\s*GeodataOrigin\b/g, "")
  .replace(/:\s*\{ outer: Ring\[\]; holes: Ring\[\] \}/g, "")
  .replace(/:\s*Record<string, Ring\[\]>/g, "")
  .replace(/:\s*Record<string, \{ lat: number; lon: number; osm: string \}>/g, "")
  .replace(/:\s*Ring\s*\|\s*null/g, "")
  .replace(/:\s*Ring\[\]/g, "")
  .replace(/:\s*Ring\b/g, "");

const mod = await import(
  "data:text/javascript;base64," +
    Buffer.from(js + "\nexport { LAKE_SHORELINE, GEO_ORIGIN };", "utf8").toString("base64")
);
const { LAKE_SHORELINE } = mod;

function pointInRings(x, z, rings) {
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, zi] = ring[i];
      const [xj, zj] = ring[j];
      if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
    }
  }
  return inside;
}

function area(ring) {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    a += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  }
  return Math.abs(a / 2);
}
function centroid(ring) {
  let x = 0, z = 0;
  for (const p of ring) { x += p[0]; z += p[1]; }
  return [x / ring.length, z / ring.length];
}

const outer = LAKE_SHORELINE.outer;
const holes = LAKE_SHORELINE.holes;

console.log("outer rings:", outer.length, " holes:", holes.length);
console.log("outer areas:", outer.map((r) => (area(r) / 1e6).toFixed(3) + " km2").join(", "));

// Sample a grid over the lake bbox and count land-inside-water.
let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
for (const r of outer) for (const [x, z] of r) {
  if (x < minX) minX = x; if (x > maxX) maxX = x;
  if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
}
const N = 260;
const dx = (maxX - minX) / N, dz = (maxZ - minZ) / N;
let inOuter = 0, landInLake = 0, water = 0;
const landCells = [];

for (let i = 0; i < N; i++) {
  for (let j = 0; j < N; j++) {
    const x = minX + (i + 0.5) * dx;
    const z = minZ + (j + 0.5) * dz;
    const inO = pointInRings(x, z, outer);
    if (!inO) continue;
    inOuter++;
    const inHole = pointInRings(x, z, holes);
    if (inHole) { landInLake++; landCells.push([x, z]); }
    else water++;
  }
}
console.log(`\nsampled cells inside outer: ${inOuter}`);
console.log(`  water: ${water}  (${((water / inOuter) * 100).toFixed(1)}%)`);
console.log(`  land (inside a hole): ${landInLake}  (${((landInLake / inOuter) * 100).toFixed(1)}%)`);

// Rank holes by area with their centroid, to identify which are real islands
// vs. small ponds / artifacts.
console.log("\nholes by area:");
const ranked = holes.map((r) => ({ r, a: area(r), c: centroid(r) })).sort((p, q) => q.a - p.a);
for (const h of ranked.slice(0, 16)) {
  console.log(
    `  ${(h.a / 1e4).toFixed(2).padStart(8)} ha  centre(${h.c[0].toFixed(0).padStart(6)},${h.c[1].toFixed(0).padStart(6)})  pts=${h.r.length}`
  );
}
