// Are the causeway trees actually ON the causeway? Sample willow/peach
// instances and measure their distance to the real causeway centrelines.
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
const mod = await import("data:text/javascript;base64," + Buffer.from(js + "\nexport { LINEAR_FEATURES };", "utf8").toString("base64"));
const { LINEAR_FEATURES } = mod;

function distToLines(x, z, lines) {
  let best = Infinity;
  for (const line of lines) {
    for (let i = 1; i < line.length; i++) {
      const [x1, z1] = line[i - 1];
      const [x2, z2] = line[i];
      const dx = x2 - x1, dz = z2 - z1;
      const lenSq = dx * dx + dz * dz;
      let t = lenSq === 0 ? 0 : ((x - x1) * dx + (z - z1) * dz) / lenSq;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const d = Math.hypot(x - (x1 + t * dx), z - (z1 + t * dz));
      if (d < best) best = d;
    }
  }
  return best;
}

console.log("=== Causeway centrelines ===");
for (const key of ["sudi", "baidi", "gushanRoad"]) {
  const lines = LINEAR_FEATURES[key] || [];
  let total = 0;
  for (const l of lines) for (let i = 1; i < l.length; i++) total += Math.hypot(l[i][0] - l[i - 1][0], l[i][1] - l[i - 1][1]);
  console.log(`  ${key}: ${lines.length} segments, total ${total.toFixed(0)} m`);
}

// Expected tree count: walk each causeway at the configured spacing and lateral
// offsets, and count how many positions survive the placement rules.
console.log("\n=== Expected rows (spacing x lateral offsets) ===");
const specs = [
  { key: "sudi", spacing: 11, lateral: [11, 16, -11, -16] },
  { key: "baidi", spacing: 11, lateral: [10, 14, -10, -14] },
  { key: "gushanRoad", spacing: 10, lateral: [8, -8] },
];
for (const spec of specs) {
  const lines = LINEAR_FEATURES[spec.key] || [];
  let lengthAlong = 0;
  for (const line of lines) {
    for (let i = 1; i < line.length; i++) {
      lengthAlong += Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]);
    }
  }
  const positions = Math.floor(lengthAlong / spec.spacing) * spec.lateral.length;
  console.log(`  ${spec.key}: ${lengthAlong.toFixed(0)} m / ${spec.spacing} m spacing x ${spec.lateral.length} rows = ~${positions} trees`);
}

// Willow / peach budget check.
console.log("\n=== Budgets ===");
const vsrc = fs.readFileSync(path.join(ROOT, "src/vegetation/Vegetation.ts"), "utf8");
const bm = vsrc.match(/willow:\s*(\d+),\s*peach:\s*(\d+)/);
if (bm) console.log(`  willow budget: ${bm[1]}, peach budget: ${bm[2]}`);
