// Compare the hill masses defined in Terrain.ts against the real OSM anchor
// positions, to verify that landmarks which must stand ON a hill actually do.
import fs from "node:fs";

const M_LAT = 111132.92;
const M_LON = 111412.84 * Math.cos((30.246 * Math.PI) / 180);
const O = { lat: 30.246, lon: 120.1384 };
const loc = (lat, lon) => [Number(((lon - O.lon) * M_LON).toFixed(0)), Number((-(lat - O.lat) * M_LAT).toFixed(0))];

const anchors = {
  "雷峰塔 (must be on 夕照山)": [30.23388, 120.14501],
  "雷峰夕照": [30.23991, 120.14094],
  "南屏晚钟 (净慈寺, on 南屏山)": [30.23129, 120.14446],
  "断桥": [30.2609, 120.14703],
  "保俶塔 (must be on 宝石山)": [30.26334, 120.14337],
  "孤山": [30.25419, 120.13778],
  "湖心亭": [30.24859, 120.13966],
  "小瀛洲": [30.24122, 120.14051],
  "花港观鱼": [30.23439, 120.13739],
  "柳浪闻莺": [30.2419, 120.15108],
  "双峰插云 (北高峰方向)": [30.24993, 120.1181],
  "曲院风荷": [30.25161, 120.1269],
  "平湖秋月": [30.2542, 120.14161],
};

console.log("=== REAL anchor positions (local metres) ===");
const pos = {};
for (const [k, v] of Object.entries(anchors)) {
  pos[k] = loc(v[0], v[1]);
  console.log(`  ${k.padEnd(30)} x=${String(pos[k][0]).padStart(6)}  z=${String(pos[k][1]).padStart(6)}`);
}

// Parse the HILLS array out of Terrain.ts.
const src = fs.readFileSync("src/terrain/Terrain.ts", "utf8");
const start = src.indexOf("const HILLS: Hill[] = [");
const end = src.indexOf("];", start);
const block = src.slice(start, end);
const hills = [...block.matchAll(/x:\s*(-?\d+),\s*z:\s*(-?\d+),\s*height:\s*(\d+),\s*radius:\s*(\d+),\s*name:\s*"([^"]+)"/g)].map(
  (m) => ({ x: +m[1], z: +m[2], h: +m[3], r: +m[4], name: m[5] })
);

console.log(`\n=== HILLS defined in Terrain.ts (${hills.length}) ===`);
for (const h of hills) {
  console.log(`  ${h.name.padEnd(16)} x=${String(h.x).padStart(6)} z=${String(h.z).padStart(6)} h=${String(h.h).padStart(4)} r=${h.r}`);
}

// For each landmark that should sit on elevated ground, report the terrain
// height the current hill field produces at its position.
function hillHeight(x, z) {
  let h = 0;
  for (const hill of hills) {
    const d = Math.hypot(x - hill.x, z - hill.z);
    if (d < hill.r * 2.2) {
      const t = Math.min(1, d / (hill.r * 2.2));
      const f = 0.5 + 0.5 * Math.cos(t * Math.PI);
      h += hill.h * f * f;
    }
  }
  return h;
}

console.log("\n=== terrain height at landmarks (m above lake) ===");
const mustBeHigh = {
  "雷峰塔 (must be on 夕照山)": 15,
  "保俶塔 (must be on 宝石山)": 15,
  "南屏晚钟 (净慈寺, on 南屏山)": 8,
};
for (const [k, v] of Object.entries(pos)) {
  const h = hillHeight(v[0], v[1]);
  const need = mustBeHigh[k];
  const flag = need != null ? (h >= need ? "OK " : "!! ") : "   ";
  console.log(`  ${flag}${k.padEnd(30)} hillH=${h.toFixed(1)} m${need != null ? `  (needs >= ${need})` : ""}`);
}
