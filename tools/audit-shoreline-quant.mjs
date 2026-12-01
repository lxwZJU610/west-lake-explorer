// Measure how far the water mesh can deviate from the surveyed shoreline.
//
// The water surface is a PlaneGeometry grid with per-triangle keep/drop by centre
// test, NOT a triangulation of the real polygon. So the rendered water/land border
// is quantised to the grid. This computes the actual quantisation for the real
// lake bounding box and the real grid resolution.
import fs from "node:fs";

const src = fs.readFileSync("src/data/geodata.generated.ts", "utf8");
const start = src.indexOf("export const LAKE_SHORELINE");
// The declaration is `export const LAKE_SHORELINE: { outer: Ring[]; holes: Ring[] } = {`
// so take the LAST "= {" on that line, not the first "{".
const eq = src.indexOf("= {", start);
const bodyStart = eq + 2;
// Match to the closing "};" at the start of a line.
const bodyEnd = src.indexOf("\n};", bodyStart);
const body = src.slice(bodyStart, bodyEnd + 2);
const obj = eval("(" + body + ")");

let minX = Infinity,
  maxX = -Infinity,
  minZ = Infinity,
  maxZ = -Infinity;
let pts = 0;
for (const ring of [...obj.outer, ...obj.holes]) {
  for (const [x, z] of ring) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
    pts++;
  }
}
const w = maxX - minX;
const d = maxZ - minZ;
const SEG = 420;
const cw = (w + 40) / SEG;
const cd = (d + 40) / SEG;

console.log("=== LAKE_SHORELINE extents ===");
console.log("  points total        :", pts);
console.log("  outer rings         :", obj.outer.length);
console.log("  hole rings (islands):", obj.holes.length);
console.log("  bbox                :", w.toFixed(1), "x", d.toFixed(1), "m");
console.log("");
console.log("=== WATER MESH quantisation ===");
console.log("  grid                : " + SEG + " x " + SEG);
console.log("  cell size           :", cw.toFixed(2), "x", cd.toFixed(2), "m");
console.log("  best-case error     : +/-" + (cw / 2).toFixed(2), "m  (half cell)");
console.log("  worst-case error    : " + Math.hypot(cw, cd).toFixed(2), "m  (corner to corner)");
console.log("");
console.log("=== SHORELINE SIMPLIFICATION (tools/build-geodata.mjs) ===");
console.log("  outer tolerance     : 4 m  (Douglas-Peucker)");
console.log("  island tolerance    : 3 m");
console.log("");
console.log("=== COMBINED TRIANGULATION + SIMPLIFICATION ERROR ===");
console.log(
  "  shoreline can be displaced by up to ~" +
    (4 + Math.hypot(cw, cd)).toFixed(1) +
    " m from the surveyed line"
);
