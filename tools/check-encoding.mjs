// Detect mojibake (mis-decoded CJK) in project source files.
// Common marker characters produced when UTF-8 Chinese bytes are read as GBK/CP936.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Project root.
 *
 * Derived from THIS file's location (tools/ -> ..), never from a hard-coded
 * path and never from `process.argv[2]`. An earlier version accepted a CLI
 * argument as the root, which meant a stray argument from npm (for example a
 * "#" comment tail) was treated as a directory and crashed the script with
 * ENOENT. Any argument is now ignored unless it names a real directory.
 */
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(SCRIPT_DIR, "..");

function resolveRoot() {
  const arg = process.argv[2];
  if (arg && !arg.startsWith("#")) {
    try {
      if (fs.statSync(arg).isDirectory()) return path.resolve(arg);
    } catch {
      // Not a valid path — fall through to the default.
    }
  }
  return DEFAULT_ROOT;
}

const ROOT = resolveRoot();

// Characters that appear with very high frequency in GBK-misread UTF-8 Chinese,
// and are essentially absent from legitimate simplified Chinese prose/UI text.
const MARKERS = [
  "锟", "鍗", "瑗", "鐭", "鏂", "鐧", "闆", "灏", "闄", "鐢", "鍦", "鎴", "娴",
  "搴", "寤", "鏍", "涓", "鍜", "鏄", "鍙", "瀹", "绾", "缁", "鍏", "鑺", "鏅",
  "鐨", "鎵", "鍚", "璇", "蹇", "鐜", "鐐", "鍔", "鍥", "鍑", "鏋", "鏃", "鏇",
  "缂", "缃", "鑹", "钃", "鐢", "閫", "閮", "闃", "闅", "闈", "闁", "鍒", "鍝",
];

/**
 * Recursively collect source files, skipping build output and VCS/tool dirs.
 * Defensive against a missing or unreadable directory so the check reports a
 * clear message instead of throwing ENOENT.
 */
function walk(dir, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (e) {
    console.warn(`  (skipped ${dir}: ${e.code || e.message})`);
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      // Skip dependencies, build output, artefacts and any dot-directory.
      if (
        entry.name === "node_modules" ||
        entry.name === "dist" ||
        entry.name === "artifacts" ||
        entry.name.startsWith(".")
      ) {
        continue;
      }
      walk(full, out);
    } else if (/\.(ts|tsx|js|mjs|cjs|html|css|json|md)$/i.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

// Exclude this detector itself: its MARKERS list legitimately contains the
// mojibake characters it searches for, and would otherwise always self-report.
const files = walk(ROOT).filter((f) => !path.basename(f).startsWith("check-encoding"));
let totalBad = 0;
const report = [];

for (const file of files) {
  const text = fs.readFileSync(file, "utf8");
  // Track per-line so we can report exact locations.
  const lines = text.split(/\r?\n/);
  const hits = [];
  lines.forEach((line, i) => {
    for (const m of MARKERS) {
      if (line.includes(m)) {
        hits.push({ line: i + 1, marker: m, text: line.trim().slice(0, 120) });
        break;
      }
    }
  });
  if (hits.length) {
    totalBad += hits.length;
    report.push({ file: path.relative(ROOT, file), count: hits.length, hits });
  }
}

report.sort((a, b) => b.count - a.count);

console.log(`Scanned ${files.length} files.`);
console.log(`Files containing mojibake markers: ${report.length}\n`);
for (const r of report) {
  console.log(`  ${r.file}  (${r.count} lines)`);
  for (const h of r.hits.slice(0, 4)) {
    console.log(`      L${h.line} [${h.marker}] ${h.text}`);
  }
}
console.log(`\nTOTAL suspicious lines: ${totalBad}`);
