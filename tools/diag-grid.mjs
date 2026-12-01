// Count how the basin grid classifies vertices, and compare with the true lake
// area fraction. A big mismatch means the water test is being applied at grid
// vertices whose spacing is far too coarse for the shoreline.
import fs from "node:fs";
import path from "node:path";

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
const outer = LAKE_SHORELINE.outer, holes = LAKE_SHORELINE.holes;
const isWater = (x, z) => pointInRings(x, z, outer) && !pointInRings(x, z, holes);

const SIZE = 11000;
for (const segs of [300, 220, 150]) {
  const n = segs + 1;
  const step = SIZE / segs;
  let water = 0, land = 0;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const x = -SIZE / 2 + i * step;
      const z = -SIZE / 2 + j * step;
      if (isWater(x, z)) water++; else land++;
    }
  }
  const total = water + land;
  console.log(`segs=${segs}  step=${step.toFixed(1)} m  verts=${total}  water=${water} (${((water/total)*100).toFixed(1)}%)  land=${land}`);
}

// True lake area fraction within the 11 km patch.
let wc = 0, tc = 0;
const N = 400;
const step2 = SIZE / N;
for (let i = 0; i < N; i++) {
  for (let j = 0; j < N; j++) {
    tc++;
    if (isWater(-SIZE/2 + (i+0.5)*step2, -SIZE/2 + (j+0.5)*step2)) wc++;
  }
}
console.log(`\ntrue lake area fraction in the 11 km patch: ${((wc/tc)*100).toFixed(1)}%`);
console.log("(basin verts are classified per-VERTEX; triangles between a land and");
console.log(" a water vertex interpolate, which is where the shore artefacts begin.)");
