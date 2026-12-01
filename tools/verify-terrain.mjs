// Regression test: landmarks sit at plausible heights for their real terrain.
//
// UPDATED for the DEM-based terrain. The old version parsed the hand-authored
// `HILLS` array out of Terrain.ts; that array is gone because elevation now
// comes from a real satellite DEM. This test therefore reads the DEM directly
// and checks the invariants that still matter: landmarks that must be on high
// ground are high, and water-side landmarks are not swallowed by hills.
//
// Run:  node tools/verify-terrain.mjs
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const dem = JSON.parse(fs.readFileSync(path.join(ROOT, "data/dem_xihu.json"), "utf8"));
const { bbox, gridSize, grid } = dem;

let pass = 0;
let fail = 0;
const check = (name, ok, detail = "") => {
  if (ok) { pass++; console.log(`  PASS  ${name}${detail ? "  (" + detail + ")" : ""}`); }
  else { fail++; console.log(`  FAIL  ${name}${detail ? "  (" + detail + ")" : ""}`); }
};

/** Bilinear DEM sample at WGS84, metres ASL. */
function rawElev(lat, lon) {
  const fx = ((lon - bbox.west) / (bbox.east - bbox.west)) * (gridSize - 1);
  const fy = ((bbox.north - lat) / (bbox.north - bbox.south)) * (gridSize - 1);
  const x0 = Math.max(0, Math.min(gridSize - 1, Math.floor(fx)));
  const y0 = Math.max(0, Math.min(gridSize - 1, Math.floor(fy)));
  const x1 = Math.min(gridSize - 1, x0 + 1);
  const y1 = Math.min(gridSize - 1, y0 + 1);
  const tx = fx - x0, ty = fy - y0;
  return (
    (grid[y0][x0] * (1 - tx) + grid[y0][x1] * tx) * (1 - ty) +
    (grid[y1][x0] * (1 - tx) + grid[y1][x1] * tx) * ty
  );
}

// Lake datum, same samples as src/core/dem.ts.
const datumSamples = [
  [30.2485, 120.1396], [30.2395, 120.1398], [30.246, 120.1384],
  [30.2605, 120.1465], [30.235, 120.135], [30.251, 120.145],
];
const datum = datumSamples.reduce((a, [la, lo]) => a + rawElev(la, lo), 0) / datumSamples.length;
const aboveLake = (lat, lon) => rawElev(lat, lon) - datum;

console.log(`\nLake datum: ${datum.toFixed(2)} m ASL`);

console.log("\n=== 1. Landmarks that MUST be elevated ===");
const elevated = [
  ["雷峰塔 (夕照山)", 30.23388, 120.14501, 10],
  ["保俶塔 (宝石山)", 30.26334, 120.14337, 20],
  ["净慈寺 (南屏山)", 30.23129, 120.14446, 8],
];
for (const [name, lat, lon, min] of elevated) {
  const h = aboveLake(lat, lon);
  check(`${name} is elevated`, h >= min, `${h.toFixed(1)} m above lake, needs >= ${min}`);
}

console.log("\n=== 2. Water-side landmarks must not be swallowed by hills ===");
const atWater = [
  ["断桥", 30.2609, 120.14703, 30],
  ["平湖秋月", 30.2542, 120.14161, 25],
  ["曲院风荷", 30.25161, 120.1269, 25],
  ["花港观鱼", 30.23439, 120.13739, 25],
  ["柳浪闻莺", 30.2419, 120.15108, 25],
];
for (const [name, lat, lon, max] of atWater) {
  const h = aboveLake(lat, lon);
  check(`${name} sits low near the shore`, h <= max, `${h.toFixed(1)} m above lake, must be <= ${max}`);
}

console.log("\n=== 3. Lake surface is level ===");
{
  const hs = datumSamples.map(([la, lo]) => rawElev(la, lo));
  const spread = Math.max(...hs) - Math.min(...hs);
  check("open water is flat", spread < 6, `spread ${spread.toFixed(1)} m`);
}

console.log("\n=== 4. Terrain is continuous (no cliffs/spikes) ===");
{
  let maxJump = 0;
  for (let y = 1; y < gridSize; y++) {
    for (let x = 1; x < gridSize; x++) {
      maxJump = Math.max(maxJump, Math.abs(grid[y][x] - grid[y - 1][x]));
    }
  }
  check("no impossible discontinuity", maxJump < 130, `max adjacent jump ${maxJump.toFixed(1)} m`);
}

console.log("\n=== 5. Elevation range is real, not synthetic ===");
{
  const flat = grid.flat();
  const min = Math.min(...flat);
  const max = Math.max(...flat);
  check("min elevation plausible", min > -30 && min < 5, `${min.toFixed(1)} m ASL`);
  check("max elevation plausible for this area", max > 200 && max < 400, `${max.toFixed(1)} m ASL`);
  const mean = flat.reduce((a, b) => a + b, 0) / flat.length;
  check("mean elevation plausible", mean > 20 && mean < 120, `${mean.toFixed(1)} m ASL`);
}

console.log(`\n=== SUMMARY: ${pass} passed, ${fail} failed ===`);
process.exit(fail === 0 ? 0 : 1);
