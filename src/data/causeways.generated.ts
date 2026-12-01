/**
 * GENERATED FILE — do not edit by hand.
 *
 * Chained centrelines of the West Lake causeways, derived from the raw OSM ways
 * in `geodata.generated.ts` by `tools/derive-causeways.mjs`.
 *
 * "Chained" means: the individual OSM ways (the causeway is split into pieces at
 * every bridge) are ordered end-to-end along the causeway's principal axis, and
 * each bridge gap is closed with a straight segment — exactly how the deck
 * geometry is built in `src/terrain/Terrain.ts`.
 *
 * Consumers:
 *   - `src/config/pois.ts` — scenic-point anchors and camera placements are the
 *     arc-length midpoint of these lines, not hand-typed coordinates;
 *   - `src/scene/DebugOverlay.ts` — draws the centreline as a debug marker;
 *   - `tools/verify-geodata.mjs` — checks the derived length against the
 *     published length of each causeway.
 *
 * Lengths are metres; coordinates are local scene metres [x, z] (+x east,
 * +z south, 1 unit = 1 m). Regenerate with:  node tools/derive-causeways.mjs
 */
export const CAUSEWAYS = {
  sudi: {
    pieces: 8,
    length: 2705.99,
    midpoint: { x: -369.19, z: 420.12 },
    tangent: { x: 0.24, z: 0.97 },
    start: { x: -725.49, z: -884.78 },
    end: { x: 125.13, z: 1673.48 },
    gaps: [0, 26.71, 33.96, 23.75, 37.85, 38.89, 29.15],
    centreline: [{ x: -725.49, z: -884.78 }, { x: -708.19, z: -828.78 }, { x: -705.03, z: -818.56 }, { x: -689.5, z: -766.53 }, { x: -682.64, z: -740.72 }, { x: -628.18, z: -528.97 }, { x: -619.51, z: -496.14 }, { x: -617.36, z: -487.91 }, { x: -587.33, z: -390.74 }, { x: -547.55, z: -261.97 }, { x: -497.55, z: -85.89 }, { x: -488.31, z: -53.31 }, { x: -482.22, z: -30.35 }, { x: -479.01, z: -16.9 }, { x: -364.24, z: 439.81 }, { x: -350.85, z: 493.14 }, { x: -341.17, z: 529.73 }, { x: -337.48, z: 543.48 }, { x: -295.03, z: 701.65 }, { x: -279.35, z: 760.04 }, { x: -276.63, z: 770.21 }, { x: -212.86, z: 964.38 }, { x: -204.05, z: 991.21 }, { x: -189.2, z: 1027.15 }, { x: -99.76, z: 1201.9 }, { x: -84.07, z: 1229.34 }, { x: -49.37, z: 1287.51 }, { x: -24.31, z: 1341.25 }, { x: 22.02, z: 1436.12 }, { x: 32.49, z: 1463.32 }, { x: 98.94, z: 1609.82 }, { x: 125.13, z: 1673.48 }],
  },
  baidi: {
    pieces: 4,
    length: 1149.34,
    midpoint: { x: 542.93, z: -1273.83 },
    tangent: { x: 0.59, z: -0.81 },
    start: { x: 173.81, z: -834.84 },
    end: { x: 885.2, z: -1735.08 },
    gaps: [0, 121.43, 122.85],
    centreline: [{ x: 173.81, z: -834.84 }, { x: 201.27, z: -867.1 }, { x: 232.39, z: -901.77 }, { x: 260.1, z: -932.69 }, { x: 277.34, z: -951.93 }, { x: 284.36, z: -959.5 }, { x: 288.4, z: -963.87 }, { x: 291.15, z: -966.83 }, { x: 315.55, z: -993.24 }, { x: 386.45, z: -1062.36 }, { x: 470.28, z: -1175.12 }, { x: 542.26, z: -1272.92 }, { x: 714.35, z: -1506.73 }, { x: 772.85, z: -1580.14 }, { x: 793.99, z: -1606.68 }, { x: 867.28, z: -1705.27 }, { x: 874.47, z: -1715.3 }, { x: 875.09, z: -1716.44 }, { x: 885.2, z: -1735.08 }],
  },
  gushanRoad: {
    pieces: 6,
    length: 863.94,
    midpoint: { x: -219.19, z: -707.93 },
    tangent: { x: 1, z: 0 },
    start: { x: -477.92, z: -947.92 },
    end: { x: 173.81, z: -834.84 },
    gaps: [47.51, 0, 0, 0, 0],
    centreline: [{ x: -477.92, z: -947.92 }, { x: -457.85, z: -926.52 }, { x: -444.53, z: -911.91 }, { x: -412.29, z: -877.01 }, { x: -412.28, z: -844.1 }, { x: -413.29, z: -798.83 }, { x: -413.38, z: -794.99 }, { x: -414.24, z: -756.59 }, { x: -412.61, z: -744.41 }, { x: -401.67, z: -734.33 }, { x: -382.76, z: -726.74 }, { x: -373.08, z: -722.85 }, { x: -357.04, z: -716.42 }, { x: -338.48, z: -708.05 }, { x: -324.87, z: -708.04 }, { x: -318.54, z: -708.03 }, { x: -308.58, z: -708.02 }, { x: -298.6, z: -708.01 }, { x: -278.43, z: -707.98 }, { x: -248.6, z: -707.96 }, { x: -204.91, z: -707.92 }, { x: -182.45, z: -707.89 }, { x: -179.42, z: -707.81 }, { x: -146.69, z: -706.78 }, { x: -120.64, z: -705.97 }, { x: -64.2, z: -718.07 }, { x: 23.7, z: -736.92 }, { x: 62.6, z: -745.26 }, { x: 71.43, z: -748.49 }, { x: 102.72, z: -759.94 }, { x: 139.23, z: -798.41 }, { x: 157.94, z: -818.12 }, { x: 173.81, z: -834.84 }],
  },
};
