// Validate GLB files on disk: container structure, chunk integrity, and that
// geometry/materials actually survived the export.
import fs from "node:fs";
import path from "node:path";

const DIR = process.argv[2] || "artifacts/export";

function inspectGlb(buf) {
  if (buf.length < 20) return { ok: false, reason: "too small" };
  const magic = buf.readUInt32LE(0);
  const version = buf.readUInt32LE(4);
  const total = buf.readUInt32LE(8);
  if (magic !== 0x46546c67) return { ok: false, reason: `bad magic 0x${magic.toString(16)}` };

  // Walk the chunk list: JSON first, then BIN.
  // Chunk types are little-endian uint32 read as bytes, so compare against the
  // raw byte sequences: 'JSON' = 4A 53 4F 4E, 'BIN\0' = 42 49 4E 00.
  const chunks = [];
  let off = 12;
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32LE(off);
    const type = buf.readUInt32LE(off + 4);
    const data = buf.subarray(off + 8, off + 8 + len);
    chunks.push({ len, type, data });
    off += 8 + len + ((4 - (len % 4)) % 4);
  }
  const jsonChunk = chunks.find((c) => c.type === 0x4e4f534a);
  const binChunk = chunks.find((c) => c.type === 0x004e4942);
  if (!jsonChunk) return { ok: false, reason: "no JSON chunk" };

  let json;
  try {
    json = JSON.parse(jsonChunk.data.toString("utf8"));
  } catch (e) {
    return { ok: false, reason: "JSON chunk did not parse: " + e.message };
  }

  // Total triangle count from the accessors referenced by mesh primitives.
  let triangles = 0;
  for (const mesh of json.meshes || []) {
    for (const prim of mesh.primitives || []) {
      const idx = prim.indices != null ? json.accessors?.[prim.indices] : null;
      const pos = prim.attributes?.POSITION != null ? json.accessors?.[prim.attributes.POSITION] : null;
      const count = idx ? idx.count : pos ? pos.count : 0;
      triangles += Math.floor(count / 3);
    }
  }

  return {
    ok: true,
    version,
    declaredLength: total,
    actualLength: buf.length,
    lengthMatches: total === buf.length,
    fileSize: buf.length,
    meshes: (json.meshes || []).length,
    nodes: (json.nodes || []).length,
    materials: (json.materials || []).length,
    accessors: (json.accessors || []).length,
    buffers: (json.buffers || []).length,
    hasBin: !!binChunk,
    binBytes: binChunk ? binChunk.len : 0,
    triangles,
    generator: json.asset?.generator,
    versionAsset: json.asset?.version,
    nodeNames: (json.nodes || []).map((n) => n.name).filter(Boolean),
    materialNames: (json.materials || []).map((m) => m.name).filter(Boolean),
  };
}

const files = fs.existsSync(DIR)
  ? fs.readdirSync(DIR).filter((f) => f.toLowerCase().endsWith(".glb"))
  : [];

if (!files.length) {
  console.log("no .glb files in " + DIR);
  process.exit(1);
}

let pass = 0;
let fail = 0;
console.log(`Validating ${files.length} GLB file(s) in ${DIR}\n`);

for (const f of files) {
  const full = path.join(DIR, f);
  const buf = fs.readFileSync(full);
  const info = inspectGlb(buf);
  const ok = info.ok && info.lengthMatches && info.meshes > 0 && info.triangles > 0;
  if (ok) pass++;
  else fail++;

  console.log(`${ok ? "PASS" : "FAIL"}  ${f}`);
  if (info.ok) {
    console.log(`      glTF v${info.versionAsset} (container v${info.version}) via ${info.generator}`);
    console.log(`      size ${info.fileSize.toLocaleString()} B, declared ${info.declaredLength.toLocaleString()} B, matches=${info.lengthMatches}`);
    console.log(`      meshes=${info.meshes} nodes=${info.nodes} materials=${info.materials} accessors=${info.accessors} bin=${info.binBytes.toLocaleString()} B`);
    console.log(`      triangles=${info.triangles.toLocaleString()}`);
    console.log(`      nodes: ${info.nodeNames.join(", ").slice(0, 200) || "(unnamed)"}`);
    console.log(`      materials: ${info.materialNames.join(", ").slice(0, 160) || "(none)"}`);
  } else {
    console.log(`      reason: ${info.reason}`);
  }
  console.log("");
}

console.log(`SUMMARY: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
