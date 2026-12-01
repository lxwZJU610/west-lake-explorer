// Validate the fetched DEM against known real-world facts about West Lake.
// This is the geodata analogue of verify-geodata: it checks that the elevation
// grid really describes Hangzhou, not just that numbers exist.
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const dem = JSON.parse(fs.readFileSync(path.join(ROOT, "data/dem_xihu.json"), "utf8"));

const { bbox, gridSize, grid } = dem;

let pass = 0, fail = 0;
const check = (name, ok, detail = "") => {
  if (ok) { pass++; console.log(`  PASS  ${name}${detail ? "  (" + detail + ")" : ""}`); }
  else { fail++; console.log(`  FAIL  ${name}${detail ? "  (" + detail + ")" : ""}`); }
};

/** Sample the grid by lon/lat with bilinear interpolation. */
function elevationAt(lat, lon) {
  const fx = ((lon - bbox.west) / (bbox.east - bbox.west)) * (gridSize - 1);
  const fy = ((bbox.north - lat) / (bbox.north - bbox.south)) * (gridSize - 1);
  const x0 = Math.max(0, Math.min(gridSize - 1, Math.floor(fx)));
  const y0 = Math.max(0, Math.min(gridSize - 1, Math.floor(fy)));
  const x1 = Math.min(gridSize - 1, x0 + 1);
  const y1 = Math.min(gridSize - 1, y0 + 1);
  const tx = fx - x0, ty = fy - y0;
  const h00 = grid[y0][x0], h10 = grid[y0][x1];
  const h01 = grid[y1][x0], h11 = grid[y1][x1];
  return (h00 * (1 - tx) + h10 * tx) * (1 - ty) + (h01 * (1 - tx) + h11 * tx) * ty;
}

console.log("\n=== 1. Grid integrity ===");
check("grid is square", grid.length === gridSize, `${grid.length} rows`);
check("every row has gridSize columns", grid.every((r) => r.length === gridSize));
check("no NaN values", grid.every((r) => r.every((v) => Number.isFinite(v))));
console.log(`  bbox: lat ${bbox.south}..${bbox.north}, lon ${bbox.west}..${bbox.east}`);
console.log(`  elevation ${dem.minElevation} .. ${dem.maxElevation} m`);
check("elevation range is plausible for Hangzhou", dem.minElevation > -50 && dem.maxElevation < 400,
  `${dem.minElevation}..${dem.maxElevation}`);

console.log("\n=== 2. West Lake water surface should be low and flat ===");
// The lake surface is ~7 m above sea level; the DEM samples it at ~10 m.
const lakePts = [
  ["湖心亭", 30.2485, 120.1396],
  ["三潭印月", 30.2395, 120.1398],
  ["湖中心", 30.2460, 120.1384],
  ["断桥附近水面", 30.2605, 120.1465],
];
for (const [name, lat, lon] of lakePts) {
  const h = elevationAt(lat, lon);
  check(`${name} is near lake level (~10 m)`, Math.abs(h - 10) < 14, `${h.toFixed(1)} m`);
}
// Sanity: the four open-water samples must be nearly the same height.
{
  const hs = lakePts.map(([, la, lo]) => elevationAt(la, lo));
  const spread = Math.max(...hs) - Math.min(...hs);
  check("open water is essentially flat", spread < 8, `spread ${spread.toFixed(1)} m`);
}

console.log("\n=== 3. Known hills must be high ===");
// NOTE: 北高峰 (the real 314 m summit) lies NORTH of this bbox, so the highest
// ground in the sampled area is the western range (天竺山/棋盘山, ~269 m).
const hills = [
  ["南高峰", 30.2230, 120.1350, 100],
  ["宝石山 (保俶塔)", 30.2633, 120.1434, 20],
  ["夕照山 (雷峰塔)", 30.2339, 120.1450, 10],
  ["孤山", 30.2542, 120.1378, 20],
  ["吴山", 30.2400, 120.1600, 20],
  ["西侧山脊最高点", 30.2326, 120.1025, 200],
];
for (const [name, lat, lon, minExpected] of hills) {
  const h = elevationAt(lat, lon);
  check(`${name} is elevated`, h >= minExpected, `${h.toFixed(1)} m (expect >= ${minExpected})`);
}

console.log("\n=== 4. Terrain must be continuous (no spikes) ===");
// Check the max slope between adjacent samples. A discontinuity would show as
// an implausibly large jump over ~56 m.
let maxJump = 0, maxAt = null;
for (let y = 1; y < gridSize; y++) {
  for (let x = 1; x < gridSize; x++) {
    const d = Math.abs(grid[y][x] - grid[y - 1][x]);
    if (d > maxJump) { maxJump = d; maxAt = [y, x]; }
  }
}
// 150 m over one 56 m cell would be a near-cliff; real terrain here stays far below.
check("no implausible elevation discontinuity", maxJump < 120, `max adjacent jump ${maxJump.toFixed(1)} m`);
if (maxAt) console.log(`    (largest jump at row ${maxAt[0]}, col ${maxAt[1]})`);

console.log("\n=== 5. Coverage ===");
const high = grid.flat().filter((v) => v > 60).length;
const low = grid.flat().filter((v) => v < 12).length;
const total = gridSize * gridSize;
check("lake/lowland occupies a plausible share", low / total > 0.15 && low / total < 0.75,
  `${((low / total) * 100).toFixed(0)}% below 12 m`);
check("hills occupy a plausible share", high / total > 0.15,
  `${((high / total) * 100).toFixed(0)}% above 60 m`);

console.log(`\n=== SUMMARY: ${pass} passed, ${fail} failed ===`);
process.exit(fail === 0 ? 0 : 1);
