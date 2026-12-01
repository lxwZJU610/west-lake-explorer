/**
 * derive-causeways.mjs
 * ---------------------------------------------------------------------------
 * Derives the *chained* centreline of each West Lake causeway from the raw OSM
 * ways in `src/data/geodata.generated.ts`, and writes the result to
 * `src/data/causeways.generated.ts`.
 *
 * Why this exists
 * ---------------
 * OSM stores a causeway as several separate ways because each bridge over it is
 * its own way, and the causeway itself is split at every bridge node. Drawing
 * or navigating "the causeway" therefore needs a single ordered polyline, and
 * any position derived from it (a scenic point's anchor, a camera target) must
 * come from that polyline rather than from a hand-typed guess.
 *
 * Chain algorithm
 * ---------------
 *  1. take the principal axis of all the pieces (the farthest-apart pair of
 *     vertices — for a causeway that is its two ends);
 *  2. orient every piece so it runs along +axis;
 *  3. sort the pieces by their start projection onto that axis;
 *  4. concatenate, closing each inter-piece gap (a bridge span) with a straight
 *     segment, which is what the deck geometry does too.
 *
 * The resulting length is checked against the published lengths of 苏堤
 * (~2.8 km) and 白堤 (~1 km) by `tools/verify-geodata.mjs`.
 *
 * Run:  node tools/derive-causeways.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { ROOT, loadGeneratedModule } from "./lib/load-geodata.mjs";

/** Keys we derive, in the order they are written to the output file. */
const KEYS = ["sudi", "baidi", "gushanRoad"];

const { LINEAR_FEATURES } = await loadGeneratedModule("src/data/geodata.generated.ts", [
  "LINEAR_FEATURES",
]);

const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const len = (v) => Math.hypot(v[0], v[1]);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];

function farthestPair(points) {
  let best = -1;
  let pa = points[0];
  let pb = points[points.length - 1];
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      const d = len(sub(points[j], points[i]));
      if (d > best) {
        best = d;
        pa = points[i];
        pb = points[j];
      }
    }
  }
  return [pa, pb, best];
}

/** Order the pieces of a causeway into one continuous polyline. */
function chain(pieces) {
  const clean = pieces.filter((p) => p && p.length >= 2);
  if (clean.length === 0) return { line: [], gaps: [] };
  const all = clean.flat();
  const [pa, pb] = farthestPair(all);
  const axisLen = len(sub(pb, pa)) || 1;
  const axis = [(pb[0] - pa[0]) / axisLen, (pb[1] - pa[1]) / axisLen];

  const oriented = clean.map((piece) => {
    const s = dot(sub(piece[0], pa), axis);
    const e = dot(sub(piece[piece.length - 1], pa), axis);
    return { piece: e >= s ? piece.slice() : piece.slice().reverse(), s: Math.min(s, e) };
  });
  oriented.sort((a, b) => a.s - b.s);

  const line = [];
  const gaps = [];
  for (const { piece } of oriented) {
    if (line.length === 0) {
      line.push(...piece);
      continue;
    }
    const prev = line[line.length - 1];
    const gap = len(sub(piece[0], prev));
    gaps.push(Number(gap.toFixed(2)));
    // Drop a duplicated shared vertex, otherwise keep the gap as a straight
    // span (that span is the bridge the causeway pieces are split around).
    if (gap < 0.05) line.push(...piece.slice(1));
    else line.push(...piece);
  }
  return { line, gaps };
}

function polylineLength(line) {
  let total = 0;
  for (let i = 1; i < line.length; i++) total += len(sub(line[i], line[i - 1]));
  return total;
}

/** Point at a fraction of the total arc length, plus the local unit tangent. */
function pointAt(line, fraction) {
  const total = polylineLength(line);
  const want = Math.min(1, Math.max(0, fraction)) * total;
  let acc = 0;
  for (let i = 1; i < line.length; i++) {
    const seg = len(sub(line[i], line[i - 1]));
    if (acc + seg >= want || i === line.length - 1) {
      const t = seg === 0 ? 0 : (want - acc) / seg;
      const p = [
        line[i - 1][0] + (line[i][0] - line[i - 1][0]) * t,
        line[i - 1][1] + (line[i][1] - line[i - 1][1]) * t,
      ];
      const tangent = [
        (line[i][0] - line[i - 1][0]) / (seg || 1),
        (line[i][1] - line[i - 1][1]) / (seg || 1),
      ];
      return [p, tangent];
    }
    acc += seg;
  }
  return [line[line.length - 1], [0, 1]];
}

const round2 = (v) => Math.round(v * 100) / 100;
const fmtRing = (line, indent = "    ") =>
  indent + line.map((p) => `[${round2(p[0])},${round2(p[1])}]`).join(",");

const out = {};
for (const key of KEYS) {
  const pieces = LINEAR_FEATURES[key];
  if (!pieces || pieces.length === 0) {
    console.warn(`[derive-causeways] no OSM ways for "${key}" — skipped`);
    continue;
  }
  const { line, gaps } = chain(pieces);
  const length = polylineLength(line);
  const [mid, midTangent] = pointAt(line, 0.5);
  const [quarterA] = pointAt(line, 0.25);
  const [quarterC] = pointAt(line, 0.75);
  out[key] = {
    line,
    pieces: pieces.length,
    length,
    gaps,
    mid,
    midTangent,
    quarterA,
    quarterC,
    start: line[0],
    end: line[line.length - 1],
  };
  console.log(
    `${key.padEnd(11)} pieces=${String(pieces.length).padStart(2)} ` +
      `length=${length.toFixed(1)} m  midpoint=(${mid[0].toFixed(0)}, ${mid[1].toFixed(0)})  ` +
      `start=(${line[0][0].toFixed(0)}, ${line[0][1].toFixed(0)}) end=(${
        line[line.length - 1][0].toFixed(0)
      }, ${line[line.length - 1][1].toFixed(0)})  maxGap=${Math.max(...gaps, 0).toFixed(1)} m`
  );
}

const header = `/**
 * GENERATED FILE — do not edit by hand.
 *
 * Chained centrelines of the West Lake causeways, derived from the raw OSM ways
 * in \`geodata.generated.ts\` by \`tools/derive-causeways.mjs\`.
 *
 * "Chained" means: the individual OSM ways (the causeway is split into pieces at
 * every bridge) are ordered end-to-end along the causeway's principal axis, and
 * each bridge gap is closed with a straight segment — exactly how the deck
 * geometry is built in \`src/terrain/Terrain.ts\`.
 *
 * Consumers:
 *   - \`src/config/pois.ts\` — scenic-point anchors and camera placements are the
 *     arc-length midpoint of these lines, not hand-typed coordinates;
 *   - \`src/scene/DebugOverlay.ts\` — draws the centreline as a debug marker;
 *   - \`tools/verify-geodata.mjs\` — checks the derived length against the
 *     published length of each causeway.
 *
 * Lengths are metres; coordinates are local scene metres [x, z] (+x east,
 * +z south, 1 unit = 1 m). Regenerate with:  node tools/derive-causeways.mjs
 */
`;

/** A { x, z } literal. */
const pointLine = (name, value) =>
  `    ${name}: { x: ${round2(value[0])}, z: ${round2(value[1])} },`;

const body = `export const CAUSEWAYS = {
${Object.entries(out)
  .map(([key, v]) => {
    const pts = v.line
      .map((p) => `{ x: ${round2(p[0])}, z: ${round2(p[1])} }`)
      .join(", ");
    return `  ${key}: {
    pieces: ${v.pieces},
    length: ${round2(v.length)},
${pointLine("midpoint", v.mid)}
    tangent: { x: ${round2(v.midTangent[0])}, z: ${round2(v.midTangent[1])} },
    start: { x: ${round2(v.start[0])}, z: ${round2(v.start[1])} },
    end: { x: ${round2(v.end[0])}, z: ${round2(v.end[1])} },
    gaps: [${v.gaps.map((g) => round2(g)).join(", ")}],
    centreline: [${pts}],
  },`;
  })
  .join("\n")}
};
`;

const target = path.join(ROOT, "src/data/causeways.generated.ts");
fs.writeFileSync(target, header + body, "utf8");
console.log(`\n[derive-causeways] wrote ${path.relative(ROOT, target)}`);
