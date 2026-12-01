/**
 * Shared loader for the generated geodata module.
 *
 * `src/data/geodata.generated.ts` is deliberately written as plain object and
 * array literals with no imports, so it can be evaluated in Node without a
 * TypeScript toolchain. This module factors out the "strip the types, import as
 * a data: URL" trick that the verification tools all need, so they agree on
 * exactly how the data is read.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/**
 * Evaluate a generated `.ts` file that only contains `export const` value
 * declarations (plus comments, interfaces and type aliases) and return its
 * exported bindings.
 *
 * @param {string} relPath project-relative path of the generated file
 * @param {string[]} names the exported names to keep
 */
export async function loadGeneratedModule(relPath, names) {
  const src = fs.readFileSync(path.join(ROOT, relPath), "utf8");
  // Keep only real value declarations; drop comments, interfaces and type
  // aliases. Type declarations in generated files are single-line by
  // convention (see tools/derive-causeways.mjs), so a line filter is enough —
  // and unlike a greedy block regex it cannot swallow half the file.
  const valueLines = src.split("\n").filter((line) => {
    const t = line.trim();
    if (!t || t.startsWith("//") || t.startsWith("/*") || t.startsWith("*")) return false;
    if (t.startsWith("export interface") || t.startsWith("export type")) return false;
    if (t.startsWith("interface ") || t.startsWith("type ")) return false;
    return true;
  });
  const js = valueLines
    .join("\n")
    .replace(/\bexport const\b/g, "const")
    // Strip the type annotations that appear on the declarations we load. These
    // are matched longest-first so `Ring[]` cannot eat the tail of a longer
    // annotation such as `Record<string, Ring[]>`.
    .replace(/:\s*\{ outer: Ring\[\]; holes: Ring\[\] \}/g, "")
    .replace(/:\s*Record<string, \{ lat: number; lon: number; osm: string \}>/g, "")
    .replace(/:\s*Record<string,\s*[A-Za-z_][A-Za-z0-9_]*(\[\])?\s*>/g, "")
    .replace(/:\s*GeodataOrigin\b/g, "")
    .replace(/:\s*Ring\s*\|\s*null/g, "")
    .replace(/:\s*Ring\[\]/g, "")
    .replace(/:\s*Ring\b/g, "");
  const mod = await import(
    "data:text/javascript;base64," +
      Buffer.from(js + `\nexport { ${names.join(", ")} };`, "utf8").toString("base64")
  );
  return mod;
}
