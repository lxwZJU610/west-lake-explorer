// Scan project source files for a UTF-8 BOM, which breaks JSON.parse in Vite's
// json loader and can confuse other tooling.
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const EXT = new Set([".ts", ".json", ".mjs", ".cjs", ".css", ".html", ".md"]);
const SKIP = new Set(["node_modules", "dist", "artifacts", ".git", ".npm-cache"]);

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name) || e.name.startsWith(".chrome")) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, out);
    else if (EXT.has(path.extname(e.name))) out.push(full);
  }
  return out;
}

const files = walk(ROOT);
const withBom = [];
for (const f of files) {
  const buf = fs.readFileSync(f);
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    withBom.push(path.relative(ROOT, f));
  }
}

console.log(`Scanned ${files.length} files.`);
if (withBom.length === 0) {
  console.log("No BOM found.");
  process.exit(0);
}
console.log(`Files with UTF-8 BOM (${withBom.length}):`);
for (const f of withBom) console.log("  " + f);

// Strip them.
for (const rel of withBom) {
  const full = path.join(ROOT, rel);
  const text = fs.readFileSync(full, "utf8");
  fs.writeFileSync(full, text, "utf8");
}
console.log("BOMs removed.");
