// Diagnose the land/water disagreement between the OSM lake polygon and the DEM.
//
// The polygon says "land" for a point, but if the DEM elevation there is at or
// below the lake surface, the water plane covers it and it renders as flooded.
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const dem = JSON.parse(fs.readFileSync(path.join(ROOT, "data/dem_xihu.json"), "utf8"));
const { bbox, gridSize, grid } = dem;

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
const mod = await import("data:text/javascript;base64," + Buffer.from(js + "\nexport { LAKE_SHORELINE, GEO_ORIGIN, M_PER_DEG_LAT, M_PER_DEG_LON };", "utf8").toString("base64"));
const { LAKE_SHORELINE, GEO_ORIGIN, M_PER_DEG_LAT, M_PER_DEG_LON } = mod;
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
const isPolyWater = (x, z) => pointInRings(x, z, outer) && !pointInRings(x, z, holes);

function rawElev(lat, lon) {
  const fx = ((lon - bbox.west) / (bbox.east - bbox.west)) * (gridSize - 1);
  const fy = ((bbox.north - lat) / (bbox.north - bbox.south)) * (gridSize - 1);
  const x = Math.max(0, Math.min(gridSize - 1, Math.round(fx)));
  const y = Math.max(0, Math.min(gridSize - 1, Math.round(fy)));
  return grid[y][x];
}

// Lake datum = mean DEM elevation over open water (same method as dem.ts).
const samples = [
  [30.2485, 120.1396], [30.2395, 120.1398], [30.246, 120.1384],
  [30.2605, 120.1465], [30.235, 120.135], [30.251, 120.145],
];
const datum = samples.reduce((a, [la, lo]) => a + rawElev(la, lo), 0) / samples.length;
console.log(`Lake datum (DEM mean over open water): ${datum.toFixed(2)} m ASL`);

// Scene -> lat/lon
const sceneToLL = (x, z) => ({
  lat: GEO_ORIGIN.lat - z / M_PER_DEG_LAT,
  lon: GEO_ORIGIN.lon + x / M_PER_DEG_LON,
});

// Sample the lake bounding box on a grid.
const N = 220;
let minX = 1e9, maxX = -1e9, minZ = 1e9, maxZ = -1e9;
for (const r of outer) for (const [x, z] of r) {
  if (x < minX) minX = x; if (x > maxX) maxX = x;
  if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
}
const dx = (maxX - minX) / N, dz = (maxZ - minZ) / N;

let polyWater = 0, polyLand = 0;
let floodCases = 0;      // polygon says land, DEM says at/below water
let dryHoleCases = 0;    // polygon says water, DEM says well above water
const floodSamples = [];

for (let i = 0; i < N; i++) {
  for (let j = 0; j < N; j++) {
    const x = minX + (i + 0.5) * dx;
    const z = minZ + (j + 0.5) * dz;
    const w = isPolyWater(x, z);
    const { lat, lon } = sceneToLL(x, z);
    const above = rawElev(lat, lon) - datum;
    if (w) polyWater++; else polyLand++;
    if (!w && above < 0.6) { floodCases++; if (floodSamples.length < 6) floodSamples.push([+x.toFixed(0), +z.toFixed(0), +above.toFixed(1)]); }
    if (w && above > 4) dryHoleCases++;
  }
}
const total = polyWater + polyLand;
console.log(`\nsampled cells: ${total}`);
console.log(`  OSM polygon water: ${polyWater} (${((polyWater / total) * 100).toFixed(1)}%)`);
console.log(`  OSM polygon land : ${polyLand} (${((polyLand / total) * 100).toFixed(1)}%)`);
console.log(`\nMISMATCHES:`);
console.log(`  land cells the DEM says are at/below water (flooded): ${floodCases} (${((floodCases / polyLand) * 100).toFixed(1)}% of land)`);
console.log(`  water cells the DEM says are >4 m above lake     : ${dryHoleCases}`);
if (floodSamples.length) {
  console.log("  example flooded land positions (x, z, DEM above lake):");
  for (const s of floodSamples) console.log(`    ${s.join(", ")}`);
}
