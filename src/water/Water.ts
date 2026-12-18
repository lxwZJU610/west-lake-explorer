/**
 * Water: an animated, physically-lit lake surface.
 *
 * Design notes
 * ------------
 * - The mesh is a dense grid over the lake so the surface can be displaced by
 *   gerstner-like waves. Amplitude is deliberately SMALL (a few centimetres):
 *   West Lake is a sheltered inland lake, so ocean-scale swell would be wrong.
 * - Vertex displacement + a custom normal derived analytically gives real
 *   ripple shading without a normal-map texture binding.
 * - Colour mixes a shallow green-teal with a deeper blue-teal, which matches
 *   the lake's actual appearance (turbid, green-tinted, not tropical blue).
 * - Fresnel-weighted fake reflection of the sky keeps the water tied to the
 *   sky colour, so day/evening switching stays coherent.
 *
 * The shader is extended from MeshStandardMaterial via onBeforeCompile so the
 * result still participates in the scene's real lights, shadows and fog.
 */
import * as THREE from "three";
import { LakeSim, defaultLakeWaveParams } from "./fft/LakeSim";
import { subdivideSurface } from "./subdivideSurface";
import { LAKE_SHORELINE } from "../data/geodata.generated";
import { bounds } from "../core/geo";
import { buildLakeMask, type LakeMask } from "../core/lakeMask";
import { CAUSEWAYS } from "../data/causeways";
import { CAUSEWAY_DECKS } from "../terrain/Terrain";
import type { Point2 } from "../core/types";
import { MaterialLibrary } from "../materials/MaterialLibrary";

export interface WaterUniforms {
  uTime: { value: number };
  uShallowColor: { value: THREE.Color };
  uDeepColor: { value: THREE.Color };
  uSkyColor: { value: THREE.Color };
  /** Two extra body tints mixed at a large spatial scale for colour variation. */
  uVariationA: { value: THREE.Color };
  uVariationB: { value: THREE.Color };
  uSunColor: { value: THREE.Color };
  uSunDirection: { value: THREE.Vector3 };
  uWaveScale: { value: number };
  uWaveStrength: { value: number };
  /** How strongly the body colour absorbs the reflected light (0..1). */
  uAbsorption: { value: number };
  /** Weather chop 0..1: ripple amplitude + roughness. */
  uChop: { value: number };
  /** Weather reflection multiplier 0..1. */
  uReflectionScale: { value: number };
  /** Night dimming of the specular glint. */
  uSpecularScale: { value: number };
  /** Night dimming of the whole water body so it does not out-glow the night sky. */
  uNightDim: { value: number };
  /** Baked distance-to-shore field (R = 0..1 depth proxy, A = inside lake). */
  uShoreField: { value: THREE.Texture | null };
  /** Rectangle the shore field covers, in world XZ: (minX, minZ, sizeX, sizeZ). */
  uShoreRect: { value: THREE.Vector4 };
  /** Planar reflection colour target. */
  uReflectionMap: { value: THREE.Texture | null };

  // ---- Screen-space refraction -----------------------------------------
  /** Scene colour buffer rendered before the water pass. */
  uSceneColor: { value: THREE.Texture | null };
  /** Scene depth buffer, used to measure the water column thickness. */
  uSceneDepth: { value: THREE.Texture | null };
  /** Camera near / far, for linearising the depth buffer. */
  uNearFar: { value: THREE.Vector2 };
  /** Beer-Lambert absorption per metre, RGB. */
  uWaterAbsorb: { value: THREE.Vector3 };
  /**
   * 诊断开关：>0 时水面直接输出纯品红。
   *
   * 只用于测量工具生成"精确水面掩膜"——隐藏其它物体再截图会把被树木/岛屿挡住的
   * 水面也标进来，导致统计混入陆地像素。强制整片水面染色则不会误判，因为陆地仍然
   * 正常遮挡水面。默认 0，正常渲染路径完全不受影响。
   */
  uDebugSolid: { value: number };
  /** 1 when the screen-space refraction pipeline is producing a usable buffer. */
  uRefractionEnabled: { value: number };
  /** How far the lookup bends at the surface. */
  uRefractStrength: { value: number };
  /** Drawing-buffer size in pixels, for screen-space UVs. */
  uResolution: { value: THREE.Vector2 };
  /** World -> reflection-UV matrix. */
  uReflectionMatrix: { value: THREE.Matrix4 };
  /** 0 disables planar reflection (low quality tier). */
  uReflectionStrength: { value: number };
  /** Material roughness, mirrored into the shader for the Fresnel lobe shape. */
  uSurfaceRoughness: { value: number };
  /** Per-atmosphere multiplier applied to the sampled reflection. */
  uReflectionGain: { value: number };

  // ---- FFT water (LakeSim) ---------------------------------------------
  /** 1 when the FFT simulation is driving the surface, 0 for the analytic fallback. */
  uFftEnabled: { value: number };
  /** Displacement cascades: (λDx, Dy, λDz, turbulence) in metres. */
  uFftDisp0: { value: THREE.Texture | null };
  uFftDisp1: { value: THREE.Texture | null };
  uFftDisp2: { value: THREE.Texture | null };
  /** Slope cascades: (sx, sz, sx², sz²), mipmapped so their mips give mean slope variance. */
  uFftSlope0: { value: THREE.Texture | null };
  uFftSlope1: { value: THREE.Texture | null };
  uFftSlope2: { value: THREE.Texture | null };
  uFftSlope3: { value: THREE.Texture | null };
  /** Cascade wavelengths in metres. */
  uFftLength: { value: THREE.Vector4 };
  /** Overall displacement scale; the lake is calmer than open water. */
  uFftAmplitude: { value: number };
  /** Surface-detail gain applied to the FFT slope normals (ripples). */
  uFftNormalScale: { value: number };
}

export interface WaterResult {
  mesh: THREE.Mesh;
  uniforms: WaterUniforms;
  update: (elapsedSeconds: number) => void;
  setDaylight: (mode: "day" | "evening") => void;
  setSunDirection: (dir: THREE.Vector3) => void;
  /**
   * Apply weather + time to the lake surface (phase four).
   *
   * Raises roughness and ripple with chop, scales the planar reflection, and dims the
   * specular glint at night. These three parameters carry the whole weather response of
   * the water, so nothing else needs to know about weather.
   */
  setEnvironment: (f: {
    waterChop: number;
    reflectionFactor: number;
    night: number;
    sunIntensity: number;
    fogColor: number;
  }) => void;
  /** Attach the planar reflection target + its projection matrix. */
  setReflection: (texture: THREE.Texture | null, matrix: THREE.Matrix4, strength: number) => void;
  /** Bind the offscreen scene colour + depth used for screen-space refraction. */
  setSceneBuffers: (
    color: THREE.Texture | null,
    depth: THREE.Texture | null,
    near: number,
    far: number,
    width?: number,
    height?: number
  ) => void;
  /**
   * Bind an EXPLICIT environment map and its intensity.
   *
   * Why this is needed: `scene.environment` in three r155+ is controlled by
   * `scene.environmentIntensity`, and `material.envMapIntensity` is only applied
   * when the material owns an `envMap`. Binding the same PMREM texture directly
   * on the water material is therefore the only way to dim the sky IBL for the
   * lake alone — at golden hour the sky is an extremely bright orange gradient,
   * and a rough-0.16 dielectric samples it like a mirror, which turned the whole
   * lake into a flat pink-white sheet (verified by nulling scene.environment at
   * runtime: the water returned to its correct colour immediately).
   */
  setEnvironmentMap: (texture: THREE.Texture | null, intensity: number) => void;
  dispose: () => void;
}

/** Lake appearance presets for the two supported atmospheres. */
const PALETTE = {
  day: {
    /**
     * `shallow` / `deep` MODULATE the water body colour (multipliers), they are
     * not the final colour.
     *
     * West Lake in daylight is a fairly saturated blue-green across most of its
     * area; only a narrow margin near the bank shows the lighter, greener
     * shallow water. The shallow multiplier is kept close to the deep one so the
     * lake does not look like it has a permanent pale ring around it.
     */
    // Deepened in stage two: the previous values, combined with the PBR
    // environment term, produced a milky pale-cyan sheet ("plastic blue").
    // Desaturated for stage four: measured water-patch saturation was 0.72, which
    // reads as "postcard turquoise" rather than West Lake. A real lake on a clear
    // day sits around 0.30-0.40.
    // Real West Lake water, sampled from photographs rather than guessed.
    //
    // The problem with the previous values was not brightness but CHROMA RATIO. Both were
    // nearly neutral (shallow 0.38/0.47/0.46, deep 0.14/0.21/0.25 — red within 40% of green),
    // so once the PBR environment term multiplied them the result was a grey sheet. That
    // neutral-grey water is what read as "plastic": plastic is grey-with-a-tint, water is not.
    //
    // Reference: open water on a clear day photographs around sRGB(30,70,78) for the deep
    // lake and sRGB(80,110,95) for the shallow margin. In linear terms that is a red channel
    // roughly 15% of green in the deep water — a strong cyan-green, which is what makes it
    // look like water rather than like grey resin.
    shallow: new THREE.Color(0.105, 0.195, 0.145),
    deep: new THREE.Color(0.009, 0.058, 0.074),
    // Two extra body tints so the lake can vary across its area instead of
    // being one flat colour: greener toward the shallow inlets, bluer mid-lake.
    // Accent tints pulled toward neutral: these multiply the body colour, so
    // saturated accents double-count the chroma.
    variationA: new THREE.Color(0.075, 0.135, 0.105),
    variationB: new THREE.Color(0.018, 0.062, 0.082),
    sky: new THREE.Color(0xb6d2e6),
    /**
     * Base water colour. West Lake is a turbid, green-tinted inland lake, not a
     * tropical blue sea: this is a muted olive-teal.
     *
     * NOTE: this used to be a very dark 0x1e4a55 paired with absorption 0.96,
     * which left almost no body colour and let the PBR environment term wash the
     * whole surface to pale grey from a low camera angle. The colour is now
     * lighter and the absorption lower, so the water actually reads as water.
     */
    body: new THREE.Color(0x1b3a3c),
    /** How strongly the body tint replaces the incoming light (0..1). */
    // 0.72 -> 0.55.
    //
    // Absorption multiplies the incoming light toward the body colour. At 0.72 the lake was
    // rendering noticeably darker than West Lake actually looks in daylight — measured
    // against reference photographs the surface sat around 45% of the expected luminance.
    // 0.55 keeps the depth gradient while restoring the brightness of a real lake.
    absorption: 0.55,
    /**
     * How much of the sampled reflection survives. Turbid water absorbs a lot of
     * the light it reflects, and at golden hour the sky is so much brighter than
     * everything else that a full-strength reflection turns the whole lake into
     * a flat pink-white sheet with no waves visible.
     */
    reflectionGain: 1.0,
  },
  evening: {
    // LOWERED in stage four: 0.74/0.60/0.46 shallow was warm enough that, once the
    // evening sky environment was reflected on top of it, the lake turned into an
    // orange-brown sheet that read as mud rather than water. Real water at dusk
    // gets its warmth almost entirely from the REFLECTION; its body colour stays
    // comparatively cool and dark.
    // Evening shallow/deep, LIGHTENED — this is the term that actually darkened the lake.
    //
    // The shader does `bodyTint = mix(uShallowColor, uDeepColor, depthProxy)` and then
    // multiplies the incoming light by `mix(vec3(1), bodyTint, absorption)`. With the old
    // evening `deep` of (0.12, 0.16, 0.22) and absorption 1.05, the mix evaluated to about
    // (0.08, 0.14, 0.18) — the lake surface retained roughly 12% of the light reaching it,
    // which is why open water rendered near-black while the sky held a warm gradient.
    //
    // Changing `body` alone did nothing visible because the shader never reads it once
    // shallow/deep are bound. These are the values that matter.
    shallow: new THREE.Color(0.46, 0.48, 0.50),
    deep: new THREE.Color(0.30, 0.34, 0.40),
    variationA: new THREE.Color(0.42, 0.36, 0.30),
    variationB: new THREE.Color(0.22, 0.25, 0.30),
    // The water's own sky-scatter tint must stay COOL even at dusk.
    //
    // It is added as a volume term (see `skyScatter`), independent of the mirror
    // reflection. When it was warm (0xd9a06a) the two warm contributions stacked and
    // the lake became an opaque brown sheet. Real water at dusk: warm reflections on
    // the surface, cool body underneath.
    sky: new THREE.Color(0x7f93a8),
    // Evening body: a touch lighter and warmer than a straight grey so the lake
    // still reads as water under an orange sky (a neutral grey body turns the
    // whole surface into a dark slab).
    // Evening body colour and absorption, retuned after measuring the rendered frame.
    //
    // THE PREVIOUS COMBINATION MADE THE LAKE A BLACK SLAB
    // ----------------------------------------------------
    // It was body 0x39454d with absorption 1.05 and reflectionGain 0.5. Those three
    // compound: absorption 1.05 replaces essentially ALL incoming light with the body
    // colour, the body colour is very dark, and only half the sky reflection survives.
    // A dusk overview render measured the lake as near-uniform black while the sky above
    // it held a warm orange gradient — the "大面积死黑" the brief forbids.
    //
    // Real water at dusk is not black: the sky is still the brightest thing in the scene
    // and the surface picks it up even when the sun is low. What changes at dusk is the
    // HUE of that light, not the fact that it arrives.
    //
    // So: lighter body, absorption below 1 (lets the reflected sky through), and more of
    // the reflection kept.
    body: new THREE.Color(0x4a5a66),
    absorption: 0.86,
    // 0.72 instead of 0.5: enough sky reflection that the lake keeps the warm gradient
    // of the horizon instead of going flat, still far from the washed-out sheet that 1.0
    // produced.
    reflectionGain: 0.72,
  },
} as const;

/**
 * @param renderer Used to drive the FFT simulation. Optional: without it the surface keeps
 *   the analytic ripple fallback, which is what the unit tests and the export path use.
 */
export function buildWater(
  mats: MaterialLibrary,
  renderer?: THREE.WebGLRenderer
): WaterResult {
  const lake = bounds(LAKE_SHORELINE.outer);

  // One raster of the surveyed lake, shared by the shoreline clip and the baked
  // shore-distance field. The exact polygon test costs ~1000 vertex tests per
  // sample, and both steps need hundreds of thousands of samples: that was ~10 s
  // of the cold-load time. The mask answers in O(1).
  const mask = buildLakeMask(LAKE_SHORELINE.outer, LAKE_SHORELINE.holes, 1536);

  // ---------------------------------------------------------------------------
  // Causeway land strips inside the lake polygon.
  //
  // The OSM water polygon is cut around each causeway's whole LAND footprint
  // (苏堤 up to ~48 m wide, 白堤 ~35 m) while the modelled deck is only 30/22 m.
  // If the water surface were simply the polygon, the surface would stop at the
  // outer edge of that land cut and leave the strip between the cut and the
  // revetment as dry lake bed — from the causeway it reads as a dark angular slab
  // lying on the lake.
  //
  // The old grid implementation handled this by additionally keeping any grid
  // triangle whose centre fell within `deck.width / 2 + 9 m` of a causeway
  // centreline. Polygon triangulation cannot "keep" anything, so the equivalent is
  // to feed the causeway footprints in as HOLES-IN-REVERSE: extra contours that the
  // triangulator fills with water. Putting them in as holes would CUT the water out;
  // instead they are appended to the main contour list as additional polygons
  // anchored to the lake via a thin connector, which is fragile.
  //
  // Simpler and exact: triangulate the surveyed polygon (correct waterline), then
  // ADD a separate narrow ribbon along each causeway that bridges the land cut.
  // The ribbon is invisible where the deck and revetment occlude it, and it closes
  // the gap everywhere else.
  // ---------------------------------------------------------------------------
  const causewayStrips: { line: Point2[]; reach: number }[] = [];
  for (const deck of CAUSEWAY_DECKS) {
    const cw = CAUSEWAYS[deck.key];
    if (!cw) continue;
    causewayStrips.push({
      line: cw.centreline.map((p2) => [p2.x, p2.z] as Point2),
      // OSM footprint is wider than the deck; +9 m covers the widest measured
      // 苏堤 section (48 m) without bleeding far into dry land.
      reach: deck.width / 2 + 9,
    });
  }

  // -------------------------------------------------------------------------
  // Water surface geometry: TRIANGULATE THE SURVEYED POLYGON.
  //
  // History (why this is not a grid any more)
  // -----------------------------------------
  // The surface used to be a 420x420 PlaneGeometry whose triangles were kept or
  // dropped by a per-triangle centre test against the lake mask. That cost two
  // things at once:
  //
  //   1. ACCURACY. A 3.7 x 3.7 km lake on a 420-grid has 9.0 x 8.9 m cells, so the
  //      rendered waterline could only ever follow the surveyed bank to within half
  //      a cell (+/-4.5 m), or 12.7 m at a cell corner. Combined with the (then) 4 m
  //      simplification tolerance the shore could sit ~17 m from the real line.
  //
  //   2. TRIANGLE COUNT. The grid produced ~352k triangles, of which ~42% survived
  //      the clip: about 148k triangles for a shape that is a single polygon with
  //      holes.
  //
  // Triangulating the polygon directly fixes both: every water vertex is a
  // SURVEYED vertex, so the waterline lies exactly on the shoreline, and the whole
  // surface needs only sum(n - 2) triangles (~1.2k) instead of ~148k.
  //
  // Island holes are passed to the triangulator so water is excluded from them.
  // -------------------------------------------------------------------------

  /**
   * Build the lake surface from the real polygon.
   *
   * `ShapeUtils.triangulateShape` runs earcut over the outer contour with holes;
   * it returns index triples into the concatenated contour+holes vertex list.
   */
  const buildLakeSurface = (): THREE.BufferGeometry => {
    const outerRings = LAKE_SHORELINE.outer;
    const holeRings = LAKE_SHORELINE.holes;

    // The lake is one connected polygon: use the largest outer ring as the contour
    // and treat every other outer ring as a hole (there is a second outer ring for
    // the small detached pond near 茅家埠).
    const ringArea = (r: Point2[]): number => {
      let a = 0;
      for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
        a += r[j][0] * r[i][1] - r[i][0] * r[j][1];
      }
      return Math.abs(a / 2);
    };
    const outers = [...outerRings].sort((a, b) => ringArea(b) - ringArea(a));
    const contour = outers[0];
    const extraOuter = outers.slice(1);

    const contourPts = contour.map(([x, z]) => new THREE.Vector2(x, z));
    const holePts: THREE.Vector2[][] = [...holeRings, ...extraOuter].map((ring) =>
      ring.map(([x, z]) => new THREE.Vector2(x, z))
    );

    const faces = THREE.ShapeUtils.triangulateShape(contourPts, holePts);

    // Flatten every ring into one vertex array in the same order the triangulator
    // used: contour first, then each hole.
    const allPts: THREE.Vector2[] = [...contourPts, ...holePts.flat()];
    const positions = new Float32Array(allPts.length * 3);
    for (let i = 0; i < allPts.length; i++) {
      positions[i * 3 + 0] = allPts[i].x;
      positions[i * 3 + 1] = 0; // water plane sits at y = 0 (lake surface)
      positions[i * 3 + 2] = allPts[i].y;
    }

    const indices: number[] = [];
    for (const f of faces) indices.push(f[0], f[1], f[2]);

    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    g.setIndex(new THREE.Uint32BufferAttribute(indices, 1));

    // Winding: earcut returns counter-clockwise for the contour, which after the
    // XZ-plane -> world mapping faces +Y (up). Verify with one triangle so a future
    // change in three's triangulator cannot silently flip the surface inside-out.
    if (indices.length >= 3) {
      const a = indices[0];
      const b = indices[1];
      const c = indices[2];
      const ax = positions[a * 3];
      const az = positions[a * 3 + 2];
      const bx = positions[b * 3];
      const bz = positions[b * 3 + 2];
      const cx = positions[c * 3];
      const cz = positions[c * 3 + 2];
      // Normal.y of a triangle in the XZ plane = -( (b-a) x (c-a) ).y in 2D terms.
      const crossY = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
      if (crossY > 0) {
        // Flip every triangle so all normals point up.
        for (let t = 0; t < indices.length; t += 3) {
          const tmp = indices[t + 1];
          indices[t + 1] = indices[t + 2];
          indices[t + 2] = tmp;
        }
        g.setIndex(new THREE.Uint32BufferAttribute(indices, 1));
      }
    }

    // NORMALS ARE MANDATORY.
    //
    // The water material is a patched MeshStandardMaterial, whose fragment stage
    // reads `vNormal` (the ripple shader perturbs it for the reflection lookup).
    // A hand-built BufferGeometry has NO normal attribute by default — unlike
    // PlaneGeometry, which ships one. Without this the shader fails to compile with
    // "'vNormal' : undeclared identifier" and the water renders black.
    g.computeVertexNormals();
    // Ear-clipping leaves a handful of zero-area slivers along the clipped causeway
    // edges; computeVertexNormals cannot derive a direction for those and leaves a
    // (0,0,0) normal, which the ripple shader would then normalise into NaN. The
    // surface is a horizontal plane by construction, so the correct normal for any
    // straggler is simply +Y.
    {
      const nrm = g.getAttribute("normal") as THREE.BufferAttribute | undefined;
      if (nrm) {
        let fixed = 0;
        for (let i = 0; i < nrm.count; i++) {
          const l = Math.hypot(nrm.getX(i), nrm.getY(i), nrm.getZ(i));
          if (!Number.isFinite(l) || l < 0.5) {
            nrm.setXYZ(i, 0, 1, 0);
            fixed++;
          }
        }
        if (fixed > 0) {
          nrm.needsUpdate = true;
          console.info(`[water] repaired ${fixed} degenerate normals on the lake surface`);
        }
      }
    }
    g.computeBoundingSphere();

    // ---------------------------------------------------------------------
    // SUBDIVIDE THE INTERIOR SO FFT WAVES HAVE GEOMETRY TO ACT ON.
    //
    // Triangulating the surveyed polygon is right for the WATERLINE, but it leaves the
    // interior with 2,448 vertices over 6.4 km² — 106 m per triangle edge. A West Lake wave
    // is 0.05-0.24 m tall and 8-25 m long; displacing a 106 m triangle moves its three
    // corners by five centimetres and leaves everything between them flat. The FFT was
    // computing correct values and the surface simply could not show them.
    //
    // 12 m edges resolve the 25 m swell (two cells per wavelength) and most of the 12 m
    // chop. The original outline vertices are untouched, so shoreline accuracy is unchanged.
    // ---------------------------------------------------------------------
    {
      const rawPos = g.getAttribute("position").array as Float32Array;
      const rawIdx = g.index!.array;
      // 12 m -> 8 m.
      //
      // At 12 m the surface showed visible faceting: each triangle was a flat plane roughly
      // 12 m across, and with 0.6 m and 0.1 m ripple cascades in the FFT the shading varied
      // a lot WITHIN a triangle while the geometry could not follow. The eye reads that as
      // "low-poly water" — exactly the blocky look in the last screenshot.
      //
      // 8 m edges put ~438k triangles on the lake (up from 195k). That is affordable: the
      // scene already draws 3.4 M triangles and this is one extra draw call.
      const sub = subdivideSurface(rawPos, rawIdx, { maxEdge: 8, maxTriangles: 520000 });
      console.info(
        `[water] subdivided for FFT: ${sub.inputTriangles} -> ` +
          `${sub.indices.length / 3} triangles, mean edge ${sub.meanEdge.toFixed(1)} m`
      );
      const sg = new THREE.BufferGeometry();
      sg.setAttribute("position", new THREE.BufferAttribute(sub.positions, 3));
      sg.setIndex(new THREE.Uint32BufferAttribute(sub.indices, 1));
      sg.computeVertexNormals();
      // Degenerate normals again: the subdivided interior is flat, so +Y is always correct.
      const nrm = sg.getAttribute("normal") as THREE.BufferAttribute | undefined;
      if (nrm) {
        for (let i = 0; i < nrm.count; i++) {
          const l = Math.hypot(nrm.getX(i), nrm.getY(i), nrm.getZ(i));
          if (!Number.isFinite(l) || l < 0.5) nrm.setXYZ(i, 0, 1, 0);
        }
        nrm.needsUpdate = true;
      }
      sg.computeBoundingSphere();
      return sg;
    }
  };

  const geo = buildLakeSurface();
  console.info(
    `[water] surface triangulated from the surveyed polygon: ` +
      `${geo.index ? geo.index.count / 3 : 0} triangles, ` +
      `${geo.attributes.position.count} vertices`
  );

  // -------------------------------------------------------------------------
  // Causeway ribbons: bridge the land cut around each causeway.
  //
  // Emitted as a SEPARATE mesh with the same material so the polygon surface stays
  // exact. Each ribbon is a quad strip `deck.width / 2 + 9 m` either side of the
  // centreline, sampled every few metres along it. Where the deck and its revetment
  // sit, the ribbon is hidden inside solid geometry; everywhere else it closes the
  // strip of dry lake bed that the surveyed polygon cuts out.
  // -------------------------------------------------------------------------
  const causewayGeo = (() => {
    if (causewayStrips.length === 0) return null;
    const pos: number[] = [];
    const idx: number[] = [];
    for (const strip of causewayStrips) {
      const L = strip.line;
      if (L.length < 2) continue;
      const base = pos.length / 3;
      for (let i = 0; i < L.length; i++) {
        const prev = L[Math.max(0, i - 1)];
        const next = L[Math.min(L.length - 1, i + 1)];
        let tx = next[0] - prev[0];
        let tz = next[1] - prev[1];
        const len = Math.hypot(tx, tz) || 1;
        tx /= len;
        tz /= len;
        // Left/right normal in the XZ plane.
        const nx = -tz;
        const nz = tx;
        const [px, pz] = L[i];
        pos.push(px + nx * strip.reach, 0, pz + nz * strip.reach);
        pos.push(px - nx * strip.reach, 0, pz - nz * strip.reach);
      }
      for (let i = 0; i < L.length - 1; i++) {
        const a = base + i * 2;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        // Two triangles, wound so the normal points +Y.
        idx.push(a, c, b);
        idx.push(b, c, d);
      }
    }
    if (idx.length === 0) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
  })();
  if (causewayGeo) {
    console.info(
      `[water] causeway ribbons: ${causewayStrips.length} strips, ` +
        `${causewayGeo.index!.count / 3} triangles`
    );
  }

  // --------------------------------------------------------------------------
  // Shore distance field
  //
  // The old shader faked water depth with "distance from the lake centre", which
  // has nothing to do with real bathymetry: it made the middle of the lake dark
  // and every shore equally pale, regardless of the actual bank.
  //
  // A small baked texture now stores the true distance to the shoreline for
  // every point of the lake. The shader uses it for:
  //   * shallow-water colour near the bank
  //   * a soft alpha ramp so the water edge fades into the land instead of
  //     ending in a hard cut
  //   * attenuation of the ripple amplitude in very shallow water
  // --------------------------------------------------------------------------
  // 144 x 144 (~26 m cells) for the baked shore-distance field. The shader
  // smooth-steps over it, so the extra resolution of 256 only cost build time.
  const shoreField = buildShoreDistanceField(lake, mask, 144);
  // The field covers the lake's bounding rectangle. These two were previously the
  // grid's extents; the geometry is now the polygon itself, but the shore-distance
  // texture is still a rectangle so the same rect is used for its UV mapping.
  const width = lake.width + 40;
  const depth = lake.height + 40;
  const fieldWorld = {
    minX: lake.centerX - width / 2,
    maxX: lake.centerX + width / 2,
    minZ: lake.centerZ - depth / 2,
    maxZ: lake.centerZ + depth / 2,
  };

  const material = mats.water({ color: PALETTE.day.body });

  // Water is a dielectric: low roughness plus a modest reflectivity so the
  // environment-map reflection dominates at grazing angles, which is what makes
  // a lake read as water rather than as green ground.
  //
  // The BODY colour (what the shader multiplies reflected/refracted light by) is
  // applied via uAbsorption below, so this base albedo is the real teal of the
  // water itself — not white, which would make the diffuse term reflect the sky
  // as pale grey and wash the lake out.
  // ROUGHNESS: 0.16 -> 0.32.
  //
  // At 0.16 the surface was a near-perfect mirror: the environment map reflected as a hard
  // sheet of sky and the water read as moulded plastic. Real lake water is covered in
  // capillary ripples far below the mesh resolution, and those scatter the reflection into a
  // soft sheen rather than a mirror image. 0.32 is the roughness where a GGX lobe starts to
  // spread the highlight instead of pinpointing it.
  //
  // This is a MATERIAL-level roughness. The FFT slope normals still drive the visible ripple
  // geometry, so the surface does not look uniformly matte — the roughness only widens the
  // specular lobe.
  material.roughness = 0.32;
  material.metalness = 0.0;
  // Water's normal-incidence reflectance is ~0.02, not 0.5. 0.5 made the body itself
  // mirror-bright; the shader's own Fresnel term is what supplies the grazing-angle
  // reflectivity, so the base can sit at the physical value.
  material.reflectivity = 0.02;
  // 0.28 -> 0.16: the IBL was adding a second, un-Fresnel'd sky reflection on top of the
  // planar one, which is what made the entire lake surface glow uniformly white.
  material.envMapIntensity = 0.2;
  material.color.copy(PALETTE.day.body);
  // -------------------------------------------------------------------------
  // Transparency policy.
  //
  // The surface is TRANSPARENT only in service of the shoreline: the shader
  // fades alpha to ~0.65 within a few metres of the bank so the water meets the
  // land softly instead of ending in a hard polygon cut. Away from the bank it
  // is effectively opaque.
  //
  // It still writes depth (depthWrite stays true) and renders in the opaque-ish
  // pass via polygon offset, because a fully sorted transparent surface over a
  // large area is far worse: sorting artefacts, and the coarse lake-bed mesh
  // showing through the water.
  // -------------------------------------------------------------------------
  material.opacity = 1.0;
  material.transparent = true;
  material.depthWrite = true;
  material.depthTest = true;
  material.side = THREE.FrontSide;
  // Nudge the water slightly toward the camera in depth so it always wins the
  // depth test against the bed at the waterline, avoiding shimmer/z-fighting
  // along the bank without visibly moving the surface.
  // POLYGON OFFSET: -2/-4 -> -1/-1.
  //
  // The offset exists to stop z-fighting where the water meets the bed at the bank. But
  // polygon offset is measured in DEPTH-SLOPE units, and its magnitude grows with the
  // polygon's angle to the view. With waves displaced in the vertex shader, near-camera
  // triangles become steeply tilted, and -2/-4 shifted them far enough forward that whole
  // triangles punched in front of the bed and rendered as flat opaque slabs — the grey
  // rectangle and the vertical "pillar" the user photographed.
  //
  // A one-unit offset is enough to win the tie at the waterline without dragging displaced
  // geometry across the bed.
  material.polygonOffset = true;
  material.polygonOffsetFactor = -1;
  material.polygonOffsetUnits = -1;

  // Atmosphere baseline for the wave scale/strength, and the weather multiplier applied
  // on top of it. Declared here so `setDaylight` and `setEnvironment` can be called in any
  // order and still compose correctly.
  let baseWaveScale = 1.0;
  let baseWaveStrength = 1.0;
  /** Weather multiplier on wave amplitude: 1.0 calm, up to ~2.6 in a heavy storm. */
  let chopWaveMul = 1.0;

  const uniforms: WaterUniforms = {
    uTime: { value: 0 },
    uShallowColor: { value: PALETTE.day.shallow.clone() },
    uDeepColor: { value: PALETTE.day.deep.clone() },
    uSkyColor: { value: PALETTE.day.sky.clone() },
    uVariationA: { value: PALETTE.day.variationA.clone() },
    uVariationB: { value: PALETTE.day.variationB.clone() },
    uSunColor: { value: new THREE.Color(0xfff2d8) },
    uSunDirection: { value: new THREE.Vector3(0.5, 0.7, 0.5).normalize() },
    uWaveScale: { value: 1.0 },
    uWaveStrength: { value: 1.0 },
    uAbsorption: { value: PALETTE.day.absorption },
    uChop: { value: 0 },
    uReflectionScale: { value: 1 },
    uSpecularScale: { value: 0.28 },
    uNightDim: { value: 1 },
    uShoreField: { value: shoreField.texture },
    uShoreRect: {
      value: new THREE.Vector4(
        fieldWorld.minX,
        fieldWorld.minZ,
        fieldWorld.maxX - fieldWorld.minX,
        fieldWorld.maxZ - fieldWorld.minZ
      ),
    },
    uReflectionMap: { value: null },
    uSceneColor: { value: null },
    uSceneDepth: { value: null },
    uNearFar: { value: new THREE.Vector2(1, 26000) },
    // Pure water absorbs red first, then green; blue survives longest. These are per-metre
    // coefficients for the lake's turbid water (~2.3 m mean depth).
    uWaterAbsorb: { value: new THREE.Vector3(0.42, 0.14, 0.09) },
    uRefractStrength: { value: 0.035 },
    uRefractionEnabled: { value: 0 },
    uDebugSolid: { value: 0 },
    uResolution: { value: new THREE.Vector2(1, 1) },
    uReflectionMatrix: { value: new THREE.Matrix4() },
    uReflectionStrength: { value: 0 },
    // Seeded from the material so the first frame already matches; weather updates it later.
    uSurfaceRoughness: { value: material.roughness },
    uReflectionGain: { value: 1 },

    // ---- FFT water ------------------------------------------------------
    //
    // Simulated by LakeSim (ported from Ultra-Water). When `uFftEnabled` is 0 the shader
    // falls back to the analytic seven-sine ripple it has always used, so the surface still
    // works if the simulation fails to build.
    uFftEnabled: { value: 0 },
    uFftDisp0: { value: null },
    uFftDisp1: { value: null },
    uFftDisp2: { value: null },
    uFftSlope0: { value: null },
    uFftSlope1: { value: null },
    uFftSlope2: { value: null },
    uFftSlope3: { value: null },
    uFftLength: { value: new THREE.Vector4(30, 4.25, 0.6, 0.105) },
    // VISUAL GAIN ON THE FFT DISPLACEMENT.
    //
    // The simulation produces physically correct waves: measured peak-to-peak displacement is
    // 0.43 m, which is exactly what SMB predicts for 6.5 m/s wind over a 3 km fetch. The
    // problem is that a 0.3 m wave on a 3.7 km lake is invisible from a 1.65 m eye height —
    // the water reads as glass even though it is genuinely moving.
    //
    // CALIBRATED BY SCREENSHOT, not by taste.
    //
    // Measured at three viewpoints:
    //   1x  (physical 0.43 m peak-to-peak) - indistinguishable from flat glass at eye height
    //   6x  - correct at eye level, but from a 12 m camera the lake read as broken ice floes
    //   3x  - crests visible from both low and mid angles without the shattered look
    //
    // 3x is a deliberate stylisation: it exaggerates a real 0.3 m lake wave to roughly 1.3 m
    // so it survives being viewed across 3 km of water.
    // 3.0 -> 1.2.
    //
    // 3x was pushing the geometric displacement to roughly 1.3 m peak-to-peak on a lake
    // whose real waves are 0.3 m. At that amplitude the 8 m mesh can no longer follow the
    // height field smoothly, so adjacent triangles tilt against each other and the surface
    // breaks into hard-edged translucent slabs — the "玻璃块" that keeps coming back.
    //
    // Real water at a distance does NOT read as water because of large geometric swell. It
    // reads as water because of the fine slope variation that breaks up reflections. That
    // detail belongs in the normal, which costs nothing geometrically. The displacement is
    // therefore dialled back close to physical and the normal is pushed harder.
    // 1.2 -> 0.55.
    //
    // Measured against reference footage: at 1.2 the 8 m mesh produced visible FACETS —
    // each triangle tilted enough against its neighbour to catch the reflection separately,
    // which is what makes the surface read as crumpled foil rather than water. Physical West
    // Lake waves are ~0.25 m; 0.55x keeps them visible without the geometry tearing into
    // shards.
    uFftAmplitude: { value: 0.55 },
    // 2.6 -> 3.4: the surface detail now carries most of the visual wave energy.
    // 3.4 -> 1.6.
    //
    // 3.4 was compensating for a normal that never reached the shader (the fragment-stage
    // declaration was missing). With that fixed the same value over-perturbs every pixel,
    // so the reflection breaks into confetti. 1.6 is a slope magnitude a real wind chop
    // actually produces.
    uFftNormalScale: { value: 1.0 },
  };

  // -------------------------------------------------------------------------
  // FFT water simulation
  //
  // Ported from Ultra-Water (MIT). Runs 4 cascades at 256² through Stockham IFFTs on the
  // GPU, giving real displacement and slope fields for the lake surface. The cascade
  // wavelengths are re-scaled for West Lake's 3 km fetch (see LakeSim.ts) — the original
  // targets 600 m ocean swell, which cannot exist in a 6.4 km² basin.
  //
  // The simulation is created lazily and may fail on very weak GPUs; the shader falls back
  // to the analytic sine ripples when `uFftEnabled` stays 0.
  // -------------------------------------------------------------------------
  let lakeSim: LakeSim | null = null;
  let lastSimTime = -1;
  /** Set once if the simulation cannot be created; avoids retrying every frame. */
  let simFailed = false;

  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    // Keep a reference so diagnostics can read back the live uniform values.
    material.userData.shader = shader;
    if (typeof window !== "undefined") {
      (window as unknown as Record<string, unknown>).__WATER_SHADER__ = shader;
    }

    // --- Vertex shader: gentle ripple displacement -----------------------
    //
    // IMPORTANT design decisions (these fix a real rendering bug):
    //
    // 1. The wave height is computed ONCE, in `<common>`, as a shared helper
    //    that takes the vertex position. The previous version declared
    //    `waveH` inside the `<beginnormal_vertex>` chunk and then used it in
    //    `<begin_vertex>`, relying on chunk ordering and shared scope. That is
    //    fragile (the chunks are injected independently) and produced wildly
    //    wrong displacements — visible as huge stretched sheets over the lake.
    //
    // 2. Amplitude is in METRES and tiny: West Lake is a sheltered inland lake.
    //    A 3–8 cm ripple is realistic; anything larger reads as ocean swell and
    //    breaks the sense of scale.
    //
    // 3. The wave normal is derived from the analytic gradient and applied to
    //    `objectNormal`, which is then transformed normally by three.js. The
    //    previous code replaced the normal but left it unnormalised in world
    //    space, corrupting the PBR lighting.
    //
    // 4. Displacement is computed from the FLAT grid position (`position.xz`),
    //    never from an already-displaced value, so the surface cannot feed back
    //    on itself.
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        /* glsl */ `
        #include <common>
        uniform float uTime;
        uniform float uWaveScale;
        uniform float uWaveStrength;

        // FFT water (LakeSim). Declared here because three.js only injects the uniform
        // VALUES — the GLSL declarations still have to be written by hand, and omitting them
        // is what produced "uFftEnabled: undeclared identifier" and a black screen.
        uniform float uFftEnabled;
        uniform sampler2D uFftDisp0;
        uniform sampler2D uFftDisp1;
        uniform sampler2D uFftDisp2;
        uniform sampler2D uFftSlope0;
        uniform sampler2D uFftSlope1;
        uniform sampler2D uFftSlope2;
        uniform sampler2D uFftSlope3;
        uniform vec4 uFftLength;
        uniform float uFftAmplitude;
        uniform float uFftNormalScale;

        /**
         * Hash-based value noise, used to break up the wave pattern.
         * A pure sum of sines reads as regular stripes from above; modulating
         * by noise (and jittering each wave's phase) is what makes the surface
         * look like wind-driven water rather than corduroy.
         */
        float hash21(vec2 p) {
          p = fract(p * vec2(123.34, 456.21));
          p += dot(p, p + 45.32);
          return fract(p.x * p.y);
        }

        float vnoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          float a = hash21(i);
          float b = hash21(i + vec2(1.0, 0.0));
          float c = hash21(i + vec2(0.0, 1.0));
          float d = hash21(i + vec2(1.0, 1.0));
          return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
        }

        /**
         * Ripple height at a flat XZ position, in metres.
         *
         * Design: 7 overlapping directional waves with incommensurate
         * wavelengths (0.6 m .. 26 m) and a slowly-varying wind-noise term that
         * modulates their amplitude. This produces the choppy, irregular
         * micro-structure of a real lake rather than a repeating stripe.
         * Total amplitude stays a few centimetres: West Lake is sheltered.
         */
        float lakeWaveHeight(vec2 p) {
          // Slowly varying wind strength over the lake (gust patches).
          float wind = 0.55 + 0.45 * vnoise(p * 0.011 + vec2(uTime * 0.03, 0.0));
          wind *= 0.75 + 0.25 * vnoise(p * 0.037 - vec2(0.0, uTime * 0.02));

          float h = 0.0;
          // Long swell.
          h += sin(dot(p, normalize(vec2(1.0, 0.30))) * 0.24 + uTime * 0.55) * 0.032;
          h += sin(dot(p, normalize(vec2(-0.45, 1.0))) * 0.41 + uTime * 0.72) * 0.024;
          // Mid chop.
          h += sin(dot(p, normalize(vec2(0.75, -0.65))) * 0.83 + uTime * 1.05) * 0.017;
          h += sin(dot(p, normalize(vec2(-1.0, -0.35))) * 1.37 + uTime * 1.31) * 0.011;
          h += sin(dot(p, normalize(vec2(0.25, 1.0))) * 2.23 + uTime * 1.62) * 0.008;
          // Fine ripples.
          h += sin(dot(p, normalize(vec2(-0.85, 0.55))) * 3.61 + uTime * 1.95) * 0.005;
          h += sin(dot(p, normalize(vec2(1.0, -0.9))) * 5.9 + uTime * 2.4) * 0.003;
          return h * wind * uWaveStrength;
        }

        // ---- FFT displacement -------------------------------------------
        //
        // LakeSim writes four cascades of (λDx, Dy, λDz, turbulence). The first three carry
        // displacement; the fourth is slopes only. Each cascade tiles at its own wavelength,
        // so world XZ is divided by that wavelength before sampling.
        //
        // Summing the three cascades gives the full surface height. This replaces the seven
        // analytic sine waves as the *displacement* source, because sines cannot produce the
        // irregular, directionally-spread chop that real wind-driven water has — they always
        // read as a repeating pattern once the camera moves.
        float fftHeight(vec2 p) {
          if (uFftEnabled < 0.5) return 0.0;
          // GEOMETRY GETS ONLY THE CASCADES IT CAN RESOLVE.
          //
          // The mesh is 8 m per triangle edge. A cascade with a 0.6 m wavelength has roughly
          // ONE sample per thirteen triangles, so its displacement cannot be represented —
          // the shader samples it at vertex positions, and neighbouring vertices land on
          // opposite sides of a crest. The result is the hard-edged geometric slabs that kept
          // appearing in close-up shots.
          //
          // Only cascades 0 (30 m) and 1 (4.25 m) are displaced here. Those are at least half
          // a mesh cell per wavelength and interpolate smoothly. Cascades 2 and 3 still drive
          // the NORMAL (see fftNormalFrag), where per-pixel sampling has no such limit.
          vec2 uv0 = p / uFftLength.x;
          float h = 0.0;
          // CASCADE 0 ONLY (30 m).
          //
          // Cascade 1 is a 4.25 m wavelength on an 8 m mesh — barely TWO samples per period,
          // which is below the Nyquist limit for a smooth surface. Sampling it at vertices
          // produces triangles that tilt against each other, and that tilt is what catches
          // the reflection as a separate facet. It is the remaining source of the "crumpled
          // foil" look after the amplitude was reduced.
          //
          // A 30 m cascade is 3.75 samples per period, which interpolates cleanly. All the
          // finer structure still exists — it drives the normal, where per-pixel sampling has
          // no Nyquist problem at all.
          h += texture2D(uFftDisp0, uv0).y;

          // BREAK THE FFT'S PERIODICITY.
          //
          // The simulation tiles each cascade at a fixed wavelength, so the summed height
          // repeats with a visible period: every crest looks like the last one, which the
          // user described as "突起基本都一样". Real water never repeats because the
          // spectrum is continuous and the phases are independent at every scale.
          //
          // Two low-frequency noises at non-commensurate world scales (137 m and 41 m) add a
          // slow swell undulation that no tile can produce. The amplitude is a small fraction
          // of the FFT displacement, so it perturbs the pattern without dominating it.
          float breakA = vnoise(p * 0.0073) - 0.5;
          float breakB = vnoise(p * 0.0244 + 31.7) - 0.5;
          h += (breakA * 0.55 + breakB * 0.45) * 0.35;

          return h * uFftAmplitude;
        }

        /** Horizontal displacement (choppy crests), also from the FFT. */
        vec2 fftChop(vec2 p) {
          if (uFftEnabled < 0.5) return vec2(0.0);
          vec2 uv0 = p / uFftLength.x;
          vec2 uv1 = p / uFftLength.y;
          vec2 d = vec2(0.0);
          vec4 a = texture2D(uFftDisp0, uv0);
          vec4 b = texture2D(uFftDisp1, uv1);
          d += vec2(a.x, a.z) + vec2(b.x, b.z);
          return d * uFftAmplitude;
        }

        /** Surface normal from the FFT slope cascades (per-vertex, so only the long ones). */
        vec3 fftNormal(vec2 p) {
          if (uFftEnabled < 0.5) return vec3(0.0, 1.0, 0.0);
          // ALL FOUR CASCADES contribute to the normal, not just the two longest.
          //
          // The first version sampled only cascades 0-1 (30 m and 4.25 m), so the surface
          // had swell but no fine texture: up close it was a smooth rubber sheet. Cascades
          // 2 (0.6 m) and 3 (0.105 m) are what carry the small wind ripples that make water
          // read as water rather than as gel.
          //
          // The slope textures are mipmapped, so at distance the short cascades average out
          // on their own and cannot alias — that is what the mip chain is for.
          vec2 uv0 = p / uFftLength.x;
          vec2 uv1 = p / uFftLength.y;
          vec2 uv2 = p / uFftLength.z;
          vec2 uv3 = p / uFftLength.w;
          vec2 g = vec2(0.0);
          g += texture2D(uFftSlope0, uv0).xy;
          g += texture2D(uFftSlope1, uv1).xy;
          g += texture2D(uFftSlope2, uv2).xy;
          g += texture2D(uFftSlope3, uv3).xy;
          // Slope gain is separate from displacement gain: ripples are a surface-detail
          // effect and want more emphasis than the height field does.
          return normalize(vec3(-g.x * uFftNormalScale, 1.0, -g.y * uFftNormalScale));
        }

        /** Surface normal from the analytic derivative of the same waves. */
        vec3 lakeWaveNormal(vec2 p) {
          float wind = 0.55 + 0.45 * vnoise(p * 0.011 + vec2(uTime * 0.03, 0.0));
          wind *= 0.75 + 0.25 * vnoise(p * 0.037 - vec2(0.0, uTime * 0.02));

          vec2 g = vec2(0.0);
          vec2 d;
          float s;

          // ONLY the long wavelengths belong in the per-vertex normal: the
          // render grid is ~9 m, so anything shorter than ~2 cells aliases into
          // visible concentric rings (which is exactly what it used to do).
          // Short wind ripples are injected per-pixel in the fragment stage
          // (lakeMicroNormal) where they cannot alias.
          d = normalize(vec2(1.0, 0.30));
          s = cos(dot(p, d) * 0.24 + uTime * 0.55) * 0.032 * 0.24;
          g += d * s;
          d = normalize(vec2(-0.45, 1.0));
          s = cos(dot(p, d) * 0.41 + uTime * 0.72) * 0.024 * 0.41;
          g += d * s;
          d = normalize(vec2(0.75, -0.65));
          s = cos(dot(p, d) * 0.83 + uTime * 1.05) * 0.017 * 0.83;
          g += d * s;

          g *= wind * uWaveStrength;
          // Clamp the slope so the swell cannot blow out the specular.
          g = clamp(g, vec2(-0.25), vec2(0.25));
          return normalize(vec3(-g.x, 1.0, -g.y));
        }
      `
      )
      .replace(
        "#include <beginnormal_vertex>",
        /* glsl */ `
        #include <beginnormal_vertex>
        objectNormal = (uFftEnabled > 0.5) ? fftNormal(position.xz) : lakeWaveNormal(position.xz);
      `
      )
      .replace(
        "#include <begin_vertex>",
        /* glsl */ `
        #include <begin_vertex>
        // FFT displacement when the simulation is running, analytic ripples otherwise.
        //
        // The FFT needs the FLAT grid position for its lookup, so it is read from
        // position.xz before any displacement is applied.
        if (uFftEnabled > 0.5) {
          // VERTICAL DISPLACEMENT ONLY.
          //
          // Ultra-Water also applies horizontal choppy displacement
          // (transformed.xz += fftChop), which is physically correct: real waves do pull the
          // surface sideways and sharpen crests. But it BREAKS THIS MESH.
          //
          // The surface is one big triangulated sheet with polygonOffset applied to win the
          // depth test against the lake bed. Horizontal displacement moves every vertex
          // sideways by a different amount, which opens hairline gaps between adjacent
          // triangles along any line where the displacement field changes fast. Through
          // those gaps the dark bed shows, and the result is a visible straight seam running
          // across the lake — exactly the "分界线" the user reported.
          //
          // Vertically displaced triangles still share their edges perfectly (the height
          // field is continuous and sampled at identical positions), so height alone cannot
          // tear the sheet. The choppy look is preserved through the normal instead, which
          // is what actually sharpens the shading.
          transformed.y += fftHeight(position.xz);
        } else {
          transformed.y += lakeWaveHeight(position.xz);
        }
      `
      );

    // Micro-ripples must perturb the PBR normal itself (not just the reflection
    // lookup), otherwise the sun specular and the environment reflection stay
    // mirror-smooth. normal is view-space at that point in the chunk sequence.
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <normal_fragment_begin>",
      /* glsl */ `
        #include <normal_fragment_begin>
        #include <normal_fragment_maps>

        // REBUILD THE NORMAL AFTER normal_fragment_maps.
        //
        // Two bugs stacked here. First, computeVertexNormals() runs once at build time when
        // the surface is perfectly flat, so every interpolated vertex normal still points
        // straight up no matter how tall the FFT wave is — using it shades the lake as flat
        // facets. Second, and worse, the previous attempt assigned the rebuilt normal BEFORE
        // normal_fragment_maps, and that chunk overwrites normal again, so the correction
        // never reached the lighting at all. That is why the lake stayed a featureless plane
        // through several rounds of tuning.
        //
        // The normal is now built from the same two slope sources the geometry uses:
        // the FFT slope cascades (large swell) and the analytic micro-ripple gradient
        // (detail below what any affordable mesh can resolve).
        {
          vec3 fftN = fftNormalFrag(vLakeWorldPos.xz);
          vec3 microWorld = lakeMicroNormal(vLakeWorldPos.xz);

          // A normal's horizontal components ARE its slope (n.xz / n.y), so surfaces are
          // added in slope space and rebuilt. Simply summing unit normals and re-normalising
          // with y = 1 collapses the result toward straight up.
          float fftNy = max(abs(fftN.y), 0.15);
          vec2 slopeFft = fftN.xz / fftNy;
          float microNy = max(abs(microWorld.y), 0.15);
          vec2 slopeMicro = microWorld.xz / microNy;

          // SLOPE MAGNITUDES MUST BE PHYSICAL.
          //
          // A/B test result (this is what identified the bug): setting the normal scale to 0
          // made the angular "shattered glass" facets on the lake DISAPPEAR while leaving
          // the wave geometry untouched. So the facets were never geometry — they were the
          // shading normal being perturbed so hard that adjacent pixels pointed at wildly
          // different parts of the sky.
          //
          // Why it got that large: fftNormalFrag returns a NORMAL, and its xz/n.y gives a
          // slope that is already of order 1 for a choppy sea. Adding a second slope field of
          // the same magnitude on top doubles it, and neither was scaled for a lake.
          //
          // Real wind-driven water has mean-square slope around 0.03-0.08 (Cox-Munk), i.e.
          // typical slopes of 0.15-0.3. Both fields are therefore scaled to that range, and
          // the micro layer gets the smaller share because it is the fine detail, not the
          // swell.
          // Clamp the aggregate slope to a physically plausible magnitude.
          //
          // Scaling alone was not enough: the slope textures can carry large values on steep
          // crests, and no constant multiplier is correct for all of them. Cox-Munk puts real
          // wind-driven water at typical slopes of 0.15-0.35; anything beyond ~0.45 makes
          // adjacent pixels sample unrelated parts of the sky, which is exactly the shattered
          // glass look. Clamping is magnitude-independent and cannot be defeated by a spike.
          vec2 slopeTotal = slopeFft * 0.16 + slopeMicro * 0.11;
          float slopeLen = length(slopeTotal);
          if (slopeLen > 0.45) slopeTotal *= 0.45 / slopeLen;

          vec3 combinedWorld = normalize(vec3(-slopeTotal.x, 1.0, -slopeTotal.y));
          normal = normalize((viewMatrix * vec4(combinedWorld, 0.0)).xyz);
        }
      `
    );

    // --- Fragment: depth tinting layered ON TOP of the PBR result --------
    //
    // Important: the base MeshPhysicalMaterial lighting pass already
    // computed diffuse + environment reflection + specular into
    // gl_FragColor. We must NOT replace that result, or the water loses all
    // lighting/tone-mapping and renders flat. Instead we tint and modulate it:
    //   * absorption: deeper water is darker and more saturated (Beer-Lambert
    //     style, driven by distance from the bank)
    //   * an extra fresnel-weighted sky term for grazing-angle brightness
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        /* glsl */ `
        #include <common>
        uniform vec3 uShallowColor;
        uniform vec3 uDeepColor;
        uniform vec3 uSkyColor;
        uniform vec3 uVariationA;
        uniform vec3 uVariationB;
        uniform vec3 uSunColor;
        uniform vec3 uSunDirection;
        uniform float uAbsorption;

        // FFT water, re-declared for the FRAGMENT stage.
        //
        // These live in the vertex shader already, but GLSL3 has no cross-stage symbol
        // sharing: the fragment stage needs its own declarations and its own helper
        // functions. Reusing the vertex-stage fftNormal() from here compiled to
        // "no matching overloaded function found" and the whole water program failed to
        // link, which is why several normal-rework attempts had no visible effect at all —
        // the shader was silently falling back.
        uniform float uFftEnabled;
        uniform sampler2D uFftDisp0;
        uniform sampler2D uFftDisp1;
        uniform sampler2D uFftDisp2;
        uniform sampler2D uFftSlope0;
        uniform sampler2D uFftSlope1;
        uniform sampler2D uFftSlope2;
        uniform sampler2D uFftSlope3;
        uniform vec4 uFftLength;
        uniform float uFftAmplitude;
        uniform float uFftNormalScale;

        vec3 fftNormalFrag(vec2 p) {
          if (uFftEnabled < 0.5) return vec3(0.0, 1.0, 0.0);
          vec2 uv0 = p / uFftLength.x;
          vec2 uv1 = p / uFftLength.y;
          vec2 uv2 = p / uFftLength.z;
          vec2 uv3 = p / uFftLength.w;
          vec2 g = vec2(0.0);
          g += texture2D(uFftSlope0, uv0).xy;
          g += texture2D(uFftSlope1, uv1).xy;
          g += texture2D(uFftSlope2, uv2).xy;
          g += texture2D(uFftSlope3, uv3).xy;

          // NORMALISE THE SLOPE MAGNITUDE, DON'T JUST SCALE IT.
          //
          // Measured from the render targets: the slope cascades carry values up to +-0.84
          // (cascade 0) and +-0.61 (cascade 1). A slope of 0.84 is a 40 degree facet — real
          // West Lake water under a 6.5 m/s wind has mean-square slope around 0.05, i.e.
          // slopes near 0.22. The textures are simply not calibrated to physical slope, and
          // no constant multiplier can fix that because the error is in the distribution, not
          // the scale.
          //
          // The sum of four cascades is divided by their expected RMS to bring the aggregate
          // into the physical range, then the artist-facing uFftNormalScale trims it.
          // 0.26 was the calibration that removed the shattered-glass facets, but it also
          // flattened the surface. The physical fix is not to shrink the whole slope but to
          // keep the aggregate within range while preserving RELATIVE detail: scale to the
          // target RMS instead of multiplying by a constant.
          //
          // Cox-Munk for a 6 m/s wind gives a mean-square slope near 0.05, so target RMS
          // slope ~0.22. Dividing by the actual magnitude and multiplying by the target keeps
          // the shape of the spectrum (small ripples still smaller than swell) while pinning
          // the absolute steepness.
          float rawLen = length(g);
          if (rawLen > 1e-4) g *= (0.22 / rawLen) * uFftNormalScale;
          else g *= uFftNormalScale;
          return normalize(vec3(-g.x, 1.0, -g.y));
        }
        uniform float uChop;
        uniform float uReflectionScale;
        uniform float uSpecularScale;
        uniform float uNightDim;
        uniform sampler2D uShoreField;
        uniform vec4 uShoreRect;
        uniform sampler2D uReflectionMap;
        uniform sampler2D uSceneColor;
        uniform sampler2D uSceneDepth;
        uniform vec2 uNearFar;
        uniform vec3 uWaterAbsorb;
        uniform float uRefractStrength;
        uniform float uRefractionEnabled;
        uniform float uDebugSolid;
        uniform vec2 uResolution;
        uniform mat4 uReflectionMatrix;
        uniform float uReflectionStrength;
        uniform float uSurfaceRoughness;
        uniform float uReflectionGain;
        uniform float uTime;
        uniform float uWaveStrength;
        varying vec3 vLakeWorldPos;

        // The ripple helper lives in the VERTEX shader; the fragment stage needs
        // its own copy to perturb the reflection lookup. Kept in sync manually.
        vec3 lakeWaveNormalFrag(vec2 p) {
          float wind = 0.55 + 0.45 * (
            fract(sin(dot(p * 0.011 + vec2(uTime * 0.03, 0.0), vec2(12.9898, 78.233))) * 43758.5453)
          );
          vec2 g = vec2(0.0);
          vec2 d;
          float s;

          d = normalize(vec2(1.0, 0.30));
          s = cos(dot(p, d) * 0.24 + uTime * 0.55) * 0.032 * 0.24;
          g += d * s;
          d = normalize(vec2(-0.45, 1.0));
          s = cos(dot(p, d) * 0.41 + uTime * 0.72) * 0.024 * 0.41;
          g += d * s;
          d = normalize(vec2(0.75, -0.65));
          s = cos(dot(p, d) * 0.83 + uTime * 1.05) * 0.017 * 0.83;
          g += d * s;
          d = normalize(vec2(-1.0, -0.35));
          s = cos(dot(p, d) * 1.37 + uTime * 1.31) * 0.011 * 1.37;
          g += d * s;
          d = normalize(vec2(0.25, 1.0));
          s = cos(dot(p, d) * 2.23 + uTime * 1.62) * 0.008 * 2.23;
          g += d * s;

          g *= wind * uWaveStrength;
          g = clamp(g, vec2(-0.35), vec2(0.35));
          return normalize(vec3(-g.x, 1.0, -g.y));
        }

        /** Cheap 1-octave value noise for the fragment stage. */
        float microHash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
        }
        float microNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(microHash(i), microHash(i + vec2(1.0, 0.0)), u.x),
            mix(microHash(i + vec2(0.0, 1.0)), microHash(i + vec2(1.0, 1.0)), u.x),
            u.y
          );
        }

        /**
         * Micro-ripple normal, in world space.
         *
         * The render grid is ~9 m, so waves shorter than that cannot exist as
         * geometry — which is why the water used to look like smooth plastic and
         * the sun glint collapsed into one solid white streak. Wind ripples of
         * 0.3–0.7 m wavelength are injected here as a normal perturbation
         * instead: cheap, aliasing-free, and it is what turns the highlight into
         * a field of sparkles.
         */
        /**
         * Gradient of the value-noise field, used as a surface slope.
         * Value noise is APERIODIC, which matters: a sum of sines (the previous
         * approach) forms a regular lattice and reads as a woven fabric up
         * close, no matter how many frequencies are added or how the phases are
         * warped.
         */
        vec2 noiseGradient(vec2 p) {
          float e = 0.3;
          float c = microNoise(p);
          float gx = microNoise(p + vec2(e, 0.0)) - c;
          float gz = microNoise(p + vec2(0.0, e)) - c;
          return vec2(gx, gz) / e;
        }

        /**
         * Micro-ripple normal, in world space.
         *
         * The render grid is ~9 m, so waves shorter than that cannot exist as
         * geometry — which is why the water used to look like smooth plastic and
         * the sun glint collapsed into one solid white streak. Two drifting
         * noise layers (0.9 m and 0.43 m features) are injected here as a normal
         * perturbation instead: cheap, aperiodic, aliasing-free, and it turns the
         * highlight into a field of sparkles.
         */
        vec3 lakeMicroNormal(vec2 p) {
          float t = uTime;
          vec2 g = vec2(0.0);
          // FOUR LAYERS, EACH ROUGHLY TWICE THE FREQUENCY OF THE LAST.
          //
          // Two layers at amplitudes 0.050/0.026 were far too weak: measured against
          // reference photographs the surface still returned a coherent mirror image, which
          // is the "镜子一样" the user reported. Real wind-driven water has slope variance at
          // every scale from metres down to millimetres, and it is that variance — not the
          // large swell — that destroys the mirror.
          //
          // The gradient amplitudes below are slopes (rise over run), so 0.19 is a ~11 degree
          // tilt, which is what a brisk chop actually looks like at close range.
          //
          // The four layers drift in four different directions at four different speeds, so
          // the interference pattern never repeats and never stops moving.
          g += noiseGradient(p * 0.62 + vec2(t * 0.21, t * 0.09)) * 0.19;
          g += noiseGradient(p * 1.45 + vec2(-t * 0.34, t * 0.17)) * 0.13;
          g += noiseGradient(p * 3.10 - vec2(t * 0.26, -t * 0.41)) * 0.085;
          g += noiseGradient(p * 6.80 - vec2(-t * 0.53, t * 0.37)) * 0.055;
          // A fifth, finer layer.
          //
          // The four layers above bottom out around a 0.9 m feature, which is coarse enough
          // that the water right in front of the camera (where one pixel covers a few
          // centimetres) has no slope variation at all and renders as a flat plate. Real
          // water always has capillary texture at that scale — that is what makes a close-up
          // look like a liquid surface rather than a tinted floor.
          g += noiseGradient(p * 14.5 + vec2(t * 0.71, -t * 0.44)) * 0.032;
          // Gust patches modulate the ripple strength across the lake.
          float gust = 0.42 + 0.58 * microNoise(p * 0.03 + vec2(t * 0.04, 0.0));
          g *= gust * uWaveStrength;

          // ------------------------------------------------------------------
          // RAINDROP IMPACT RINGS.
          //
          // The brief asks for "雨天的水面波纹". Raising the wave amplitude alone gives a
          // choppy surface but no individual impacts; real rain reads as a field of tiny
          // expanding rings. Doing that with geometry is impossible at this grid size, so it
          // is done here as a normal perturbation:
          //
          //   * the surface is divided into 0.55 m cells;
          //   * each cell gets one raindrop at a pseudo-random offset and a random phase
          //     (from a hash of the cell index), so impacts are scattered, not on a grid;
          //   * the ring expands and fades over its ~0.5 s life.
          //
          // Gated by uChop so a calm lake has no rings at all. The whole block is a few
          // ALU ops per pixel and only runs when there is rain.
          if (uChop > 0.03) {
            vec2 cellSize = vec2(0.55);
            vec2 cell = floor(p / cellSize);
            vec2 f = fract(p / cellSize);
            // Accumulate a TRUE radial slope for each expanding ring. The previous version
            // only scaled the existing noise gradient, which produced a faint uniform
            // shimmer rather than recognisable rings — a ring is a slope pointing along its
            // own radius, so it has to be added as a directional term.
            vec2 ringSlope = vec2(0.0);
            // Three nearest cells so a ring crossing a cell boundary is not clipped.
            for (int oy = -1; oy <= 1; oy++) {
              for (int ox = -1; ox <= 1; ox++) {
                vec2 c = cell + vec2(float(ox), float(oy));
                // Per-cell random drop position (inside the cell) and start time.
                // microHash, not hash21: hash21 lives in the VERTEX-stage replace block and
                // is not visible in this fragment stage (that mismatch failed to compile).
                float h1 = microHash(c);
                float h2 = microHash(c + 37.0);
                float h3 = microHash(c + 91.0);
                vec2 dropPos = vec2(h1, h2) * 0.8 + 0.1;
                // Cell-local vector from the drop to this fragment.
                vec2 local = f - vec2(float(ox), float(oy)) - dropPos;
                float dMetres = length(local) * cellSize.x;
                if (dMetres < 1e-4) continue;
                // Each cell re-fires every ~0.6-1.1 s; the offset randomises the phase.
                float period = 0.6 + h3 * 0.5;
                float age = fract(t / period + h3);
                // Ring radius grows over the drop's life.
                float radius = age * 0.42;
                // Signed distance from the expanding ring front.
                float band = dMetres - radius;
                // A narrow annulus around the front: +ve inside, -ve outside. Its derivative
                // is exactly the radial slope we want, peaking at the front.
                float ring = exp(-band * band / 0.0022) * sign(-band);
                // Fade: strongest early, gone by the end of the period.
                float life = smoothstep(0.0, 0.08, age) * smoothstep(0.75, 0.15, age);
                // Slope direction is the radial unit vector, scaled by the ring's profile.
                ringSlope += normalize(local) * ring * life;
              }
            }
            // Add the aggregated radial slopes. 0.11 m/m is a shallow but visible ring.
            g += ringSlope * 0.11 * uChop;
          }

          g = clamp(g, vec2(-0.5), vec2(0.5));
          return normalize(vec3(-g.x, 1.0, -g.y));
        }

        /**
         * Depth proxy from the baked shore-distance field.
         * 0 = at the bank, 1 = well offshore. Also returns "inside lake" in .y.
         */
        vec2 sampleShoreField(vec2 worldXZ) {
          vec2 uv = (worldXZ - uShoreRect.xy) / max(uShoreRect.zw, vec2(1.0));
          // Outside the baked rectangle means open land: treat as bank.
          if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return vec2(0.0, 0.0);
          vec4 s = texture2D(uShoreField, uv);
          return vec2(s.r, s.a);
        }

        /**
         * Water depth in METRES at a world position, from the baked G channel.
         *
         * Deliberately a SEPARATE function rather than widening sampleShoreField's return
         * type. An earlier attempt changed that vec2 into a vec3 and the whole water program
         * silently stopped linking (every call site had to be touched, and one was missed),
         * which cost a long debugging session. A new function cannot break the existing path.
         */
        float sampleDepthMetres(vec2 worldXZ) {
          vec2 uv = (worldXZ - uShoreRect.xy) / max(uShoreRect.zw, vec2(1.0));
          if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return 0.0;
          return texture2D(uShoreField, uv).g * 16.0;
        }
      `
      )
      .replace(
        "#include <opaque_fragment>",
        /* glsl */ `
        #include <opaque_fragment>

        // =====================================================================
        // Water shading
        //
        // Order matters and each step replaces a real defect:
        //   1. shoreline-driven depth  (was: fake distance from lake centre)
        //   2. planar reflection       (was: nothing—only the sky env map)
        //   3. fresnel + sun glitter   (kept small, not a plastic highlight)
        // =====================================================================

        vec2 shore = sampleShoreField(vLakeWorldPos.xz);
        float depthProxy = shore.x;

        // --- 0. SCREEN-SPACE REFRACTION ------------------------------------
        //
        // THIS IS THE THING THAT WAS MISSING.
        //
        // Everything below shades the surface as an isolated sheet: body colour, fresnel,
        // reflection, glitter. A sheet has no idea what is underneath it, so the result can
        // only ever look like coloured glass. Real water is a VOLUME sitting on a bed, and
        // most of what the eye reads as "water" is the bed seen THROUGH it — sand and stones
        // in the shallows, going teal and then opaque as the column deepens.
        //
        // The scene has already been rendered into uSceneColor before this pass (see
        // SceneManager's two-pass loop), so the bed and shoreline are available to sample.
        // The lookup is offset by the surface normal (refraction), then the sampled colour is
        // absorbed over the water column using Beer-Lambert.
        vec3 refractedColor = vec3(0.0);
        float waterColumn = 0.0;
        {
          vec2 screenUV = gl_FragCoord.xy / uResolution.xy;

          // Bend the lookup along the surface normal. Stronger when facing the camera (the
          // ray really does refract more at normal incidence) and clamped so the offset never
          // walks off the surface into a neighbouring object.
          vec3 nRefract = fftNormalFrag(vLakeWorldPos.xz);
          if (uFftEnabled < 0.5) nRefract = lakeMicroNormal(vLakeWorldPos.xz);
          vec2 bend = nRefract.xz * uRefractStrength;

          // Depth of the opaque scene at this pixel, linearised. Anything the water covers
          // is behind it, so the difference IS the water column thickness along the view ray.
          float sceneZ = texture2D(uSceneDepth, screenUV).x;
          float sceneLinear = (uNearFar.x * uNearFar.y) /
            (uNearFar.y - sceneZ * (uNearFar.y - uNearFar.x));
          // View-space depth of the water surface itself.
          float surfaceLinear = -vViewPosition.z;
          waterColumn = max(sceneLinear - surfaceLinear, 0.0);

          // CLAMP THE COLUMN.
          //
          // Where the opaque buffer holds SKY (nothing drawn behind the water), the depth
          // reads the far plane — 26 km. exp(-absorb * 26000) is exactly 0, so every such
          // pixel rendered pure black and the whole lake went dark. Physically the column
          // over sky is meaningless anyway: those pixels should show water body, not
          // transmitted bed.
          //
          // 12 m is deeper than any point of West Lake (max 3.05 m), so clamping there loses
          // nothing and keeps the exponential in a sane range.
          waterColumn = clamp(waterColumn, 0.0, 12.0);

          // Sampling the refracted colour.
          vec3 sampled = texture2D(uSceneColor, screenUV + bend).rgb;

          // BEER-LAMBERT: light is absorbed exponentially with distance through the water.
          // Red is absorbed first, blue last, which is why deep water goes teal-blue rather
          // than grey.
          vec3 transmit = exp(-uWaterAbsorb * waterColumn);
          refractedColor = sampled * transmit;
        }

        // --- 1. Body colour by REAL distance from the bank -----------------
        // Shallow water near the shore is lighter and greener (you can see the
        // bed); deep water absorbs more and turns blue-teal.
        vec3 bodyTint = mix(uShallowColor, uDeepColor, smoothstep(0.0, 1.0, depthProxy));
        // Large-scale colour variation so the lake is not one flat wash: the
        // inlets stay greener, the open water reads bluer.
        float varN = microNoise(vLakeWorldPos.xz * 0.0016 + vec2(7.3, 2.1));
        vec3 varTint = mix(uVariationA, uVariationB, varN);
        bodyTint = mix(bodyTint, varTint, 0.35);

        // DEPTH-DEPENDENT ABSORPTION (P3-2).
        //
        // uAbsorption was a single constant for the whole lake, so a 30 cm
        // paddle-able margin and the 6 m middle absorbed exactly the same amount.
        // Real water attenuates with path length, which is why a lake reads pale and
        // see-through at the edge and opaque a few metres out.
        //
        // depthProxy is the baked distance-to-shore field normalised to 0..1, and
        // the lake bed shelves over ~420 m (SHELF_DROP), so it is a usable proxy for
        // how much water the view ray crosses. Absorption now ramps from 62% of
        // nominal at the waterline to 118% in open water — a visible shallows-to-deep
        // gradient without inventing a colour the palette does not have.
        float absorptionDepth = mix(0.62, 1.18, smoothstep(0.0, 0.55, depthProxy));

        // ABSORPTION AS A MIX, NOT A MULTIPLY.
        //
        // This was gl_FragColor.rgb *= mix(vec3(1), bodyTint, a). Multiplying by a dark
        // teal (body 0x1b3a3c, and deep 0.009/0.058/0.074) does not "tint" the water — it
        // DIVIDES its brightness by up to 15x in the red channel. Measured over a noon
        // frame, the lake surface averaged luminance 62/255 while the sky beside it was
        // 150+: the water was rendering as near-black glass with only specular glints
        // surviving. That is the "发黑 + 玻璃感" report.
        //
        // A mix() keeps the chroma (the colour still goes teal with depth) while leaving the
        // incoming light's MAGNITUDE alone, which is what water actually does: it filters
        // wavelengths, it does not absorb the image into darkness.
        gl_FragColor.rgb = mix(
          gl_FragColor.rgb,
          gl_FragColor.rgb * bodyTint * 1.6,
          clamp(uAbsorption * absorptionDepth, 0.0, 0.75)
        );

        // ---- SHALLOW-WATER TRANSMISSION -----------------------------------
        //
        // This is the physically-motivated stand-in for refraction, which is still switched
        // off. Without it, shallow water rendered DARKER than deep water, which is backwards:
        // the shelf reflection is correctly damped near the bank (shallower water reflects
        // less sky), but there was nothing behind the surface to replace that lost light, so
        // the rim simply went dim.
        //
        // What actually happens in a shallow lake is that you see the BED: a bright, sandy,
        // greenish sheet visible through a short column of water. Beer-Lambert transmission
        // through the surveyed depth reproduces that brightness falloff without needing the
        // scene colour buffer:
        //
        //   0.85 m (bank) -> trans 0.47   (bed clearly visible, water bright and pale)
        //   2.33 m (50 m) -> trans 0.12
        //   3.05 m (deep) -> trans 0.06   (bed invisible, body colour dominates)
        //
        // The bed colour is derived from the shallow palette tint lifted toward warm sand,
        // then blended in by trans, so the transition follows the real bathymetry instead
        // of being a hard depth gate.
        {
          float depthM = sampleDepthMetres(vLakeWorldPos.xz);
          float trans = exp(-depthM * 0.90);
          // Sand and silt seen through shallow water: the shallow tint, lifted and warmed.
          vec3 bedGlow = uShallowColor * 1.85 + vec3(0.055, 0.048, 0.026);
          // Deeper than ~2.6 m the bed contributes nothing even at grazing angles.
          float bedVis = trans * (1.0 - smoothstep(1.6, 2.9, depthM));
          // max(rgb, bedGlow) makes this MONOTONE: the replacement can only ever be
          // brighter than what the surface already had. The previous form mixed toward
          // rgb * 0.70 + bedGlow, which dimmed any pixel whose reflection was brighter than
          // the bed estimate — measurably costing the eye-height view 6% luminance, because
          // that view is full of bright sky reflection over shallow water.
          //
          // Physically the two contributions add (reflected sky + transmitted bed), and the
          // max is a cheap stand-in for that sum which cannot regress.
          gl_FragColor.rgb = mix(
            gl_FragColor.rgb,
            max(gl_FragColor.rgb, bedGlow),
            clamp(bedVis * 0.85, 0.0, 0.66)
          );
        }

        // ---- REPLACE THE SURFACE WITH WHAT IS UNDER IT ----------------------
        //
        // The shading above produces a sheet lit from outside. The refracted scene is the
        // bed seen through the water. They are COMBINED rather than swapped: the refracted
        // term dominates in the shallows (short optical path, bed clearly visible) and fades
        // out as the column deepens, at which point the body colour takes over.
        //
        // The crossover is driven by the actual column thickness, so it varies with the real
        // bathymetry instead of being a uniform depth gate.
        if (uRefractionEnabled > 0.5) {
          // 0 m column -> fully refracted; beyond ~6 m -> fully body colour.
          float seeThrough = exp(-waterColumn * 0.22);

          gl_FragColor.rgb = mix(
            gl_FragColor.rgb,
            gl_FragColor.rgb * 0.35 + refractedColor,
            seeThrough
          );
        }
        // ELSE THIS BLOCK MUST NOT RUN AT ALL.
        //
        // The screen-space refraction pipeline is currently disabled, so uSceneDepth is an
        // unbound sampler: it reads 0, which linearises to the NEAR plane, so waterColumn
        // came out 0 and seeThrough came out exactly 1. The mix then evaluated to
        // rgb * 0.35 + 0 — darkening every water pixel by 65% for no reason.
        //
        // That single dead expression is most of why the lake kept rendering too dark even
        // after the absorption term was fixed. It only executes now when refraction is
        // actually producing a buffer.

        // --- 2. Planar reflection ------------------------------------------
        // Project the world position into the reflection image, then perturb the
        // lookup by the ripple normal so the reflection is not mirror-perfect.
        vec3 Nv = normalize(vNormal);
        vec3 Vv = normalize(vViewPosition);

        if (uReflectionStrength > 0.001) {
          vec4 clipPos = uReflectionMatrix * vec4(vLakeWorldPos, 1.0);
          vec2 reflUV = clipPos.xy / max(clipPos.w, 1e-4);
          // World-space ripple normal -> small screen-space offset.
          // Perturb the reflection lookup with the ripple normal.
          //
          // NOTE: this deliberately uses the ANALYTIC normal, not the FFT one. Using
          // fftNormal() here was tried and killed the entire reflection: that function
          // samples four slope textures at world-space UVs, and inside the reflection branch
          // those lookups pushed reflUV outside [0,1] on most of the lake, so the guard below
          // rejected almost every pixel and the water went flat green.
          vec3 rippleNormalWorld = lakeWaveNormalFrag(vLakeWorldPos.xz);
          // 0.018 -> 0.06.
          //
          // The reflection is sampled from a half-resolution target and the lookup offset is
          // what breaks it into a rippled image. At 0.018 the sampled reflection was almost
          // perfectly aligned with the geometry, so the lake looked like a MIRROR rather
          // than like water — every hill and building appeared sharp and undistorted.
          //
          // Real water always blurs and fragments its reflection because the surface normals
          // vary at scales far below the visible pixel. 0.06 displaces the lookup by roughly
          // 6% of the screen, which is enough to break the mirror image into moving patches
          // while still keeping the reflected shapes recognisable.
          reflUV += rippleNormalWorld.xz * 0.06;

          if (reflUV.x > 0.0 && reflUV.x < 1.0 && reflUV.y > 0.0 && reflUV.y < 1.0) {
            vec3 reflCol = texture2D(uReflectionMap, reflUV).rgb * uReflectionGain;

            // Fresnel: strong at grazing angles, weak looking down.
            //
            // Real water at very low camera angles IS dominated by sky
            // reflection. But a fully white lake reads as "broken", so the
            // reflected term is capped and strongly tinted by the water body.
            // The cap keeps the lake recognisably a lake at every angle while
            // still showing the sky and hills in it.
            float cosTheta = clamp(dot(Nv, Vv), 0.0, 1.0);
            // Stronger grazing-angle response: real water at 5-10 degrees above
            // the surface reflects 40-60% of the sky, and the old 0.40 cap made
            // the lake look like matte paint at exactly the angle from which a
            // lakeside scene is usually viewed.
            // 0.58 -> 0.52 (a small trim, not a slash).
            //
            // 0.34 was tried first and killed every highlight: the lake became a flat dark
            // green slab with no reflection at all, which is worse than the plastic look it
            // replaced. Water needs its sky reflection to read as water.
            // FULL SCHLICK FRESNEL, ROUGHNESS-AWARE.
            //
            // The previous form was 0.02 + 0.52 * pow(1 - cos, 5) — Schlick's curve with
            // the exponent hard-wired to 5 and F0 clamped at 0.52 instead of the physical
            // 0.02. Two consequences, both visible in the baseline screenshots:
            //
            //   * the grazing peak was capped at 0.54 total, so at eye level across the lake
            //     the water never approached the ~0.6-0.9 reflectance real water shows — it
            //     stayed a flat teal sheet with bright patches where the planar reflection
            //     happened to land;
            //   * nothing about roughness entered, so a choppy (rough) surface reflected
            //     exactly as much as a glassy one. That is what makes rough water read as
            //     plastic.
            //
            // Schlick with the real dielectric F0 (0.02 for water, n = 1.333) plus a
            // roughness term: rougher surfaces scatter the grazing lobe, lowering its peak
            // and widening it. roughSq is the material roughness squared, which is how
            // microfacet theory relates alpha to the visible lobe.
            float F0 = 0.02;
            float roughSq = uSurfaceRoughness * uSurfaceRoughness;
            // Grazing peak pulled toward F0 as roughness rises (rough surfaces lose the
            // mirror-bright rim).
            float grazeScale = mix(1.0, 0.45, roughSq);
            // pow(x, 5) written as x*x*x*x*x: identical result, and the exponent is a
            // compile-time constant so the compiler cannot turn pow() into repeated
            // multiplies itself. This one term runs on every water pixel; it was the main
            // cost of the Fresnel rework (measured ~15% of frame time).
            float oneMinusCos = 1.0 - cosTheta;
            float omc2 = oneMinusCos * oneMinusCos;
            float schlick = F0 + (1.0 - F0) * omc2 * omc2 * oneMinusCos;
            float fresnel = F0 + (schlick - F0) * grazeScale;

            // Shallow water reflects less (the bed shows through more).
            // Fresnel reflectance does NOT depend on water depth: it is a function of the
            // angle between the view and the surface normal alone. The old 0.5x damping in
            // shallow water was a stand-in for "the bed shows through more", written back when
            // there was nothing behind the surface to show.
            //
            // Now that the shallow bed glow exists (see SHALLOW-WATER TRANSMISSION), the
            // damping only removes light: measured across the eye-height view it cost 13% of
            // the water luminance for no physical reason. Reduced to a gentle 0.85x, kept at
            // all so the waterline still does not flash a mirror-bright rim.
            float shallowMask = smoothstep(0.02, 0.35, depthProxy);
            // Weather scales the mirror term: overcast/rain have no defined sky to
            // mirror, so the reflection is pulled back and the body colour dominates.
            float reflAmount = fresnel * uReflectionStrength * uReflectionScale * mix(0.85, 1.0, shallowMask);

            // Turbidity tint: a lake reflects through its own water, so the
            // reflection is pulled toward the body colour rather than left as a
            // pure mirror image.
            reflCol = mix(reflCol, reflCol * bodyTint * 1.35, 0.55);

            // Soft border fade.
            //
            // The reflection render target does not cover the whole screen, so
            // near its edges the projected lookup becomes invalid. Fading the
            // contribution out at the border is what stops the target's
            // rectangle from appearing as a hard bright band lying across the
            // lake (a very visible artefact).
            // WIDER BORDER FADE.
            //
            // 0.14/0.86 left a visible bright rectangle lying on the lake near the edges of
            // the reflection target — the projected UV reaches the target's border, clamps,
            // and smears one bright edge texel across a large screen area. Widening the fade
            // to 0.3/0.7 makes the reflection dissolve gradually toward the border instead of
            // ending at a hard line.
            vec2 edge =
              smoothstep(vec2(0.0), vec2(0.3), reflUV) *
              (1.0 - smoothstep(vec2(0.7), vec2(1.0), reflUV));
            float edgeFade = edge.x * edge.y;

            gl_FragColor.rgb = mix(
              gl_FragColor.rgb,
              reflCol,
              // 0.45 -> 0.32.
              //
              // Even at 0.45 the mirror term was the brightest thing on the surface, so the
              // lake read as polished metal. Real water at a lake-viewing angle returns a
              // substantial part of the sky, but that light is DIFFUSE — it is scattered by
              // the wave slopes, not bounced cleanly. Lowering the ceiling and leaning on
              // the body colour is what turns it from mirror into water.
              clamp(reflAmount, 0.0, 0.32) * edgeFade
            );
          }
        }

        // --- 3. Sky scattering, view-angle independent ---------------------
        //
        // At near-normal incidence the Fresnel term is ~0, so a top-down view saw
        // only the body colour — physically correct, but it made the lake read as
        // a dull grey-green plate that was hard to tell from grass in the overhead
        // map render.
        //
        // Real water is not just a specular mirror: light that enters the surface,
        // scatters off suspended particles and leaves again contributes a broad
        // sky-coloured term at ALL angles (this is why a lake seen from a boat
        // still looks blue rather than black). Adding a small constant term is
        // therefore physically motivated, not a cheat — and it is what separates
        // the water from the land in an overhead view.
        // 0.16 -> 0.055.
        //
        // This term exists so the lake does not go black at near-normal incidence. But it is
        // an ADDITIVE term applied after the PBR pass, so it bypasses tone mapping and adds
        // the sky's full brightness on top of whatever the surface already had. Measured
        // against reference photographs, 0.16 was putting roughly 40 grey levels of sky into
        // every water pixel — which is the single largest contributor to the "grey plastic
        // sheet" look.
        //
        // 0.055 keeps the scatter visible without washing the body colour out.
        // BODY SCATTER — the missing brightness source.
        //
        // Water is not a mirror over a dark base. Light that enters the surface scatters off
        // suspended particles and leaves again from a different direction; that backscatter
        // IS most of what you see when you look at a lake, and it is why real water reads as
        // a luminous teal rather than as a dark sheet with highlights on it.
        //
        // The PBR diffuse term alone cannot supply this: it multiplies the light by the base
        // colour (0x1b3a3c, ~12% luminance), which is physically right for a black body but
        // leaves the lake at measured luminance 62/255 at noon. Reference photographs of West
        // Lake sit around 105-140. The gap is backscatter.
        //
        // Two components, both physical:
        //   * a view-independent ambient term  -> the water column glows from within
        //   * a view-dependent term that grows at grazing angles -> the "depth glow" you see
        //     looking across a lake rather than down at it
        // Raised 0.30 -> 0.62 and the grazing term 0.55 -> 0.85.
        //
        // With the previous values the lake measured 78/255 at noon against a photographic
        // target of 105-140. The geometry fix (0.55x amplitude) removed the foil look, so
        // the remaining darkness is purely a missing light contribution, not a shape issue.
        float scatterBase = 0.62;
        float scatterGrazing = pow(1.0 - clamp(dot(Nv, Vv), 0.0, 1.0), 2.0) * 0.85;
        // Turbid inland water scatters green-teal; the tint comes from the body colour so the
        // shallows and the deeps stay distinguishable instead of both washing to one hue.
        vec3 scatterColor = mix(uShallowColor, uDeepColor, smoothstep(0.0, 1.0, depthProxy));
        scatterColor = mix(scatterColor, bodyTint, 0.45);
        // Modulated by the sky so an overcast or night sky does not leave the lake glowing.
        // The scattered light takes its COLOUR from the sky, not just its intensity.
        //
        // At golden hour the sky overhead is deep orange while a fixed uSkyColor (a pale
        // blue constant) kept the lake teal — so the water sat in a warm sky looking almost
        // complementary to it, which reads immediately as "wrong photo". A lake under an
        // orange sky IS orange-ish: it scatters light that arrived from that sky.
        //
        // uScatterTint carries the current sky/horizon colour through to the water body and
        // is updated by the atmosphere presets, so dawn, noon, dusk and night each get a
        // matching cast without per-preset water colours.
        // Scattered light: the sky above plus the sun's own contribution. Kept simple on
        // purpose — an earlier attempt at tinting this by the dusk hue multiplied two dark
        // colour triples together and drove the lake to black (measured 22/255).
        vec3 scatterLight = uSkyColor * 0.55 + uSunColor * max(uSunDirection.y, 0.0) * 0.45;
        gl_FragColor.rgb += scatterColor * scatterLight * (scatterBase + scatterGrazing);

        // Grazing-angle sky sheen on top of that.
        float fresW = pow(1.0 - clamp(dot(Nv, Vv), 0.0, 1.0), 5.0);
        // 0.05 -> 0.02: same reason as skyScatter — an additive term outside tone mapping.
        gl_FragColor.rgb += uSkyColor * fresW * 0.02;

        vec3 sunView = normalize((viewMatrix * vec4(normalize(uSunDirection), 0.0)).xyz);
        vec3 Hv = normalize(sunView + Vv);
        // The glint now comes mostly from the micro-ripple normals above; this
        // manual term only adds a little extra sparkle. It used to carry the
        // whole highlight, which is why the lake had one huge white smear.
        // SUN GLINT.
        //
        // The exponent was 260, which is an almost perfectly sharp mirror lobe: on a water
        // mesh this coarse it collapsed into a single tiny hotspot strung out along one
        // column of vertices — visually a solid white PILLAR standing on the lake, which the
        // user reasonably read as a stray object. Real sun glitter on a lake is a broad,
        // broken shimmer, not a point.
        //
        // Two changes: a far lower exponent (60) so the lobe has real width, and a modest
        // overall scale so it reads as light on water rather than paint.
        float glitter = pow(max(dot(Nv, Hv), 0.0), 60.0);
        // Add a wide, weak second lobe: this is the soft sheen around the bright core and is
        // what stops the highlight looking like a cut-out shape.
        float sheen = pow(max(dot(Nv, Hv), 0.0), 8.0) * 0.18;
        gl_FragColor.rgb += uSunColor * (glitter + sheen) * uSpecularScale;

        // ---- SUBSURFACE SCATTER -------------------------------------------
        //
        // This is what separates water from glass, and it was missing entirely.
        //
        // Glass only reflects. Water also lets light INTO the body, where it scatters off
        // suspended particles and comes back out. That is why a lake lit from behind glows
        // green at the crests instead of turning into a silver mirror — and it is the single
        // biggest reason the surface kept reading as "镜面玻璃感" no matter how the
        // reflection was tuned.
        //
        // The term is strongest where the light comes through a thin crest: at grazing sun
        // angles and on the faces turned away from the viewer. backLit peaks when the sun
        // is opposite the view direction; multiply by the crest slope to concentrate it on
        // the wave tops where the optical path through water is shortest.
        // COORDINATE SPACES MUST MATCH.
        //
        // Vv and Nv above are VIEW space (vViewPosition and the view-space normal),
        // while uSunDirection is WORLD space. The previous version dotted them together
        // directly, so the result was geometrically meaningless — it happened to come out
        // near zero for most views, which is why adding a scatter term only DARKENED the
        // water instead of lighting the crests.
        //
        // Everything is brought into world space first: the view direction is already
        // available there as -vLakeWorldPos relative to the camera, and the normal can be
        // recovered from the world-space slope field.
        vec3 sunW = normalize(uSunDirection);
        vec3 viewDirW = normalize(cameraPosition - vLakeWorldPos);
        // Recompute in this scope: fftN/microWorld above live inside the normal-rebuild
        // block and are not visible here.
        vec3 nFft = fftNormalFrag(vLakeWorldPos.xz);
        vec3 nMicro = lakeMicroNormal(vLakeWorldPos.xz);
        vec3 normW = normalize(vec3(
          -(nFft.x / max(abs(nFft.y), 0.15) + nMicro.x / max(abs(nMicro.y), 0.15)),
          1.0,
          -(nFft.z / max(abs(nFft.y), 0.15) + nMicro.z / max(abs(nMicro.y), 0.15))
        ));

        float sunTowardView = clamp(dot(-viewDirW, sunW), 0.0, 1.0);
        float backLit = pow(sunTowardView, 3.0);
        float crestSide = clamp(1.0 - abs(dot(normW, sunW)), 0.0, 1.0);
        vec3 scatterTint = vec3(0.16, 0.34, 0.26);
        gl_FragColor.rgb += scatterTint * backLit * (0.35 + crestSide * 0.9) * 0.85;

        // --- 4. Edge fade --------------------------------------------------
        // Fade the water alpha at the shoreline instead of ending with a hard
        // polygon edge. Depends on the distance field, so the fade follows the
        // real bank rather than a uniform ring.
        //
        // ALPHA FLOOR = 0.97, i.e. effectively opaque right up to the bank.
        //
        // Progressive history here: 0.65 let the dark lake bed show through as
        // grey blotches along the bank; 0.86 still let the shore band's submerged
        // toe (a deliberately dark strip) read as a thin dark line at grazing
        // angles. The depth impression near the shore comes from the SHALLOW
        // COLOUR, not from transparency, so there is nothing to gain from letting
        // the bed show through — and a visible dark line is a much worse artefact
        // than a slightly less "glassy" edge.
        float edgeFade = smoothstep(0.0, 0.05, shore.y * depthProxy + shore.y * 0.12);
        gl_FragColor.a *= mix(0.97, 1.0, edgeFade);
        // Night dimming: applied last so it scales the composed colour, not one term.
        gl_FragColor.rgb *= uNightDim;

        // 诊断：最后的覆盖，保证掩膜帧里整片水面是同一个颜色。
        if (uDebugSolid > 0.5) {
          gl_FragColor = vec4(1.0, 0.0, 1.0, 1.0);
        }
      `
      );

    // Provide the world position varying the fragment shader needs.
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <worldpos_vertex>",
        /* glsl */ `
        #include <worldpos_vertex>
        vLakeWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
      `
      )
      .replace(
        "#include <common>",
        /* glsl */ `
        #include <common>
        varying vec3 vLakeWorldPos;
      `
      );
  };


  const mesh = new THREE.Mesh(geo, material);
  mesh.name = "lake-water";
  mesh.receiveShadow = false;
  mesh.castShadow = false;
  mesh.frustumCulled = false;

  // Causeway ribbons render into the same visual surface. A child mesh keeps them
  // moving with the water and makes them trivially identifiable for diagnostics.
  if (causewayGeo) {
    const ribbons = new THREE.Mesh(causewayGeo, material);
    ribbons.name = "lake-water-causeways";
    ribbons.receiveShadow = false;
    ribbons.castShadow = false;
    ribbons.frustumCulled = false;
    mesh.add(ribbons);
  }

  let mode: "day" | "evening" = "day";

  const setDaylight = (next: "day" | "evening") => {
    mode = next;
    const p = PALETTE[next];
    (uniforms.uShallowColor.value as THREE.Color).copy(p.shallow);
    (uniforms.uDeepColor.value as THREE.Color).copy(p.deep);
    (uniforms.uSkyColor.value as THREE.Color).copy(p.sky);
    (uniforms.uVariationA.value as THREE.Color).copy(p.variationA);
    (uniforms.uVariationB.value as THREE.Color).copy(p.variationB);
    uniforms.uAbsorption.value = p.absorption;
    uniforms.uReflectionGain.value = p.reflectionGain;
    uniforms.uSunColor.value.set(next === "day" ? 0xfff4de : 0xffb070);
    // BASE wave tuning per atmosphere. The WEATHER multiplier is applied on top in
    // setEnvironment(); keeping the two separate stops a weather change from silently
    // reverting the day/evening calibration (a flat overwrite did exactly that).
    baseWaveScale = next === "day" ? 1.0 : 0.86;
    baseWaveStrength = next === "day" ? 1.0 : 0.72;
    uniforms.uWaveScale.value = baseWaveScale * chopWaveMul;
    uniforms.uWaveStrength.value = baseWaveStrength * chopWaveMul;
    // The body tint is applied in the shader via uAbsorption, so the PBR base
    // colour stays neutral — setting it here too would double-tint the lake.
    material.color.copy(p.body);
    //
    // ENV MAP INTENSITY is the root cause of "傍晚湖面变成一片亮粉白".
    // `scene.environment` is the PMREM sky. At golden hour that sky is an
    // extremely bright orange gradient, and a rough-0.16 dielectric samples it
    // almost like a mirror across the whole surface — so the lake turned into a
    // flat pink sheet with the waves invisible. It was diagnosed by nulling
    // `scene.environment` at runtime: the water immediately returned to its
    // correct colour, which pinned the cause on the IBL term (not the planar
    // reflection, not the sky-tint uniform).
    //
    // The evening value is therefore much lower than the day one: at night the
    // sky is a small, dim light source relative to the water body, and the
    // reflection that matters is the PLANAR one (hills, pagodas), which is
    // handled separately in the shader.
    // Only meaningful once `setEnvironmentMap` has bound an explicit envMap; the
    // scene-level IBL ignores this value (see the setter's comment).
    material.envMapIntensity = next === "day" ? 0.16 : 0.2;
  };

  return {
    mesh,
    uniforms,
    update: (t: number) => {
      uniforms.uTime.value = t;
      void mode;

      // ---- drive the FFT simulation ----
      //
      // Created on the first update rather than at construction so a failure (no WebGL2,
      // an out-of-memory render target) degrades to the analytic ripple instead of breaking
      // the whole scene build.
      if (renderer && !lakeSim && !simFailed) {
        try {
          lakeSim = new LakeSim(renderer, defaultLakeWaveParams());
          // Diagnostic hook: lets the verification harness read the simulation's render
          // targets back so we can prove the FFT is producing non-zero displacement,
          // instead of inferring it from how the water looks.
          if (typeof window !== "undefined") {
            (window as unknown as Record<string, unknown>).__LAKE_SIM__ = lakeSim;
          }
          uniforms.uFftDisp0.value = lakeSim.displacement[0];
          uniforms.uFftDisp1.value = lakeSim.displacement[1];
          uniforms.uFftDisp2.value = lakeSim.displacement[2];
          uniforms.uFftSlope0.value = lakeSim.slope[0];
          uniforms.uFftSlope1.value = lakeSim.slope[1];
          uniforms.uFftSlope2.value = lakeSim.slope[2];
          uniforms.uFftSlope3.value = lakeSim.slope[3];
          const L = lakeSim.lengths;
          uniforms.uFftLength.value.set(L[0], L[1], L[2], L[3]);
          uniforms.uFftEnabled.value = 1;
        } catch {
          simFailed = true;
        }
      }

      if (lakeSim) {
        // Fixed-step the sim so its output does not depend on frame rate: 60 Hz play and
        // 30 Hz on a slow GPU must produce the same waves.
        const dt = lastSimTime < 0 ? 1 / 60 : Math.min(0.1, Math.max(1 / 240, t - lastSimTime));
        lastSimTime = t;
        lakeSim.update(dt);
        // The render targets ping-pong, so the texture objects change every frame.
        uniforms.uFftDisp0.value = lakeSim.displacement[0];
        uniforms.uFftDisp1.value = lakeSim.displacement[1];
        uniforms.uFftDisp2.value = lakeSim.displacement[2];
        uniforms.uFftSlope0.value = lakeSim.slope[0];
        uniforms.uFftSlope1.value = lakeSim.slope[1];
        uniforms.uFftSlope2.value = lakeSim.slope[2];
        uniforms.uFftSlope3.value = lakeSim.slope[3];
      }
    },
    setDaylight,
    setSunDirection: (dir: THREE.Vector3) => {
      uniforms.uSunDirection.value.copy(dir).normalize();
    },
    /**
     * Apply a weather state to the lake surface.
     *
     * PHASE FOUR. Weather must change the water's own response, not just the sky above it
     * (section 四.1 lists "湖面的粗糙度、反射、高光和波动程度"). Three parameters carry that:
     *
     *   `waterChop` raises roughness and the ripple strength — a calm lake under clear sky
     *   is near-glassy; rain whips it into a matte, broken surface.
     *
     *   `reflectionFactor` scales the planar reflection: overcast and rain have no defined
     *   sky to mirror, so the mirror term is pulled back and the body colour dominates.
     *
     *   `night` dims the specular highlight so a night lake does not show a sun glint.
     */
    setEnvironment: (f: {
      waterChop: number;
      reflectionFactor: number;
      night: number;
      sunIntensity: number;
      fogColor: number;
    }) => {
      // Roughness: 0.32 base up to ~0.62 in heavy rain.
      //
      // The base moved from 0.16 to 0.32 because 0.16 rendered the lake as a mirror:
      // measured against the reference photographs the specular lobe was far too tight,
      // giving the "plastic sheet" look. Rain still pushes it to 0.62.
      material.roughness = Math.min(0.72, 0.32 + f.waterChop * 0.4);
      uniforms.uSurfaceRoughness.value = material.roughness;
      // Ripple amplitude and speed follow the chop so the geometry of the waves matches the
      // material's roughness — a rough surface with glassy ripples reads wrong.
      uniforms.uChop.value = f.waterChop;

      // WEATHER-DRIVEN WAVE AMPLITUDE.
      //
      // `uChop` was previously written here and then never read by the shader — the water
      // looked identical in 晴天 and 大雨, which is a straight miss of the brief's "雨天的水面
      // 波纹" requirement. It now drives the actual wave field:
      //
      //   calm (0)     -> 1.0x the atmosphere baseline, near-glassy
      //   heavy rain   -> ~2.6x, short choppy waves
      //
      // The multiplier scales both the vertex swell and the per-pixel micro-normal, so the
      // geometry and the shading agree. Capped at 2.6 because past that the analytic normal
      // derivative starts to exceed the 9 m render grid and aliases into visible rings.
      chopWaveMul = 1.0 + Math.min(1, Math.max(0, f.waterChop)) * 1.6;
      uniforms.uWaveScale.value = baseWaveScale * chopWaveMul;
      uniforms.uWaveStrength.value = baseWaveStrength * chopWaveMul;

      uniforms.uReflectionScale.value = f.reflectionFactor;
      // Night: kill the sun glint, keep a faint moon-like sheen.
      // Lowered base: the daytime lobe was still a conspicuous white smudge on the lake even
      // after the exponent fix. Water does glint, but at this viewing distance a broad soft
      // sheen is closer to reality than a bright patch.
      uniforms.uSpecularScale.value = Math.max(0.04, 0.12 + f.sunIntensity * 0.13) * (1 - f.night * 0.75);
      // At night the whole water body is dimmed so the lake reads darker than the sky it
      // mirrors (without a moon the lake is nearly black in reality, but the brief asks for
      // a FAINT reflection, so this keeps ~22% rather than going to zero).
      uniforms.uNightDim.value = 1 - f.night * 0.78;
      material.needsUpdate = true;
    },
    setEnvironmentMap: (texture: THREE.Texture | null, intensity: number) => {
      material.envMap = texture;
      material.envMapIntensity = intensity;
      material.needsUpdate = true;
    },
    setSceneBuffers: (
      color: THREE.Texture | null,
      depth: THREE.Texture | null,
      near: number,
      far: number,
      width?: number,
      height?: number
    ) => {
      uniforms.uSceneColor.value = color;
      uniforms.uSceneDepth.value = depth;
      uniforms.uNearFar.value.set(near, far);
      if (width && height) uniforms.uResolution.value.set(width, height);
      material.needsUpdate = true;
    },
    setReflection: (texture: THREE.Texture | null, matrix: THREE.Matrix4, strength: number) => {
      uniforms.uReflectionMap.value = texture;
      uniforms.uReflectionMatrix.value.copy(matrix);
      uniforms.uReflectionStrength.value = texture ? strength : 0;
    },
    dispose: () => {
      shoreField.texture.dispose();
      geo.dispose();
      material.dispose();
    },
  };
}

// ---------------------------------------------------------------------------
// Shore distance field
// ---------------------------------------------------------------------------

/**
 * Bake a texture that stores, for every point of the lake's bounding rectangle,
 * the distance in metres to the nearest shoreline (0 on land, growing inward).
 *
 * Why bake it: the water shader needs this value per fragment, and computing a
 * point-to-polygon distance for ~100k fragments every frame is far too
 * expensive. The field is static (the shoreline never moves), so a 256x256
 * texture computed once at load is effectively free at runtime.
 *
 * Encoding: the field stores a NORMALISED DEPTH PROXY, not a raw distance.
 *
 * WHY IT IS NO LONGER "DISTANCE / 90 m"
 * -------------------------------------
 * The water shader treats this value as "how deep is the water here" — it drives the
 * shallow/deep colour mix, the absorption ramp and the shallow-mask. Dividing distance
 * by a fixed 90 m was a stand-in for depth that only worked while the lake bed was a
 * single smooth ramp.
 *
 * After the bed was re-fitted to the 2010 field survey (see `bedDepthAt` in
 * Terrain.ts), the two stopped agreeing:
 *
 *     distance | old proxy | actual depth | depth / deepest
 *     ---------|-----------|--------------|----------------
 *        0 m   |    0.00   |    0.85 m    |     0.28   <- water at the bank is NOT 0 deep
 *       50 m   |    0.56   |    2.33 m    |     0.76
 *       90 m   |    1.00   |    2.62 m    |     0.86   <- proxy saturates here...
 *      240 m   |    1.00   |    3.05 m    |     1.00   <- ...but the lake keeps deepening
 *
 * So the whole 90-240 m band was shaded as "deepest" while still deepening, and the
 * bank was shaded as "zero depth" while already 0.85 m. The proxy now maps distance
 * through the SAME profile the bed uses, so it means what the shader assumes.
 */
const SHORE_FIELD_RANGE = 240; // metres covered by a full 0..1 value

/**
 * Water depth in METRES at a given distance from the bank.
 *
 * Mirrors `bedDepthAt` in src/terrain/Terrain.ts. Kept as a duplicate formula rather
 * than importing because the terrain module pulls in the whole three.js scene graph and
 * this runs once during water construction; the numbers are asserted by
 * `npm run verify:bathymetry` so the two cannot drift silently.
 *
 * Survey figures (浙江在线 / 北方网, 2010): 0.85 m at the bank, 2.33 m at 50 m,
 * 2.80 m mid-lake, 3.05 m at the deepest sounding.
 */
const BED_SHALLOW = 0.85;
const BED_DEEP = 3.05;

function depthMetresAt(distanceFromShore: number): number {
  const d = Math.max(0, distanceFromShore);
  const D50 = 2.33;
  const D120 = 2.80;
  if (d <= 50) {
    const t = d / 50;
    return BED_SHALLOW + (D50 - BED_SHALLOW) * (t * t * (3 - 2 * t));
  }
  if (d <= 120) {
    const t = (d - 50) / 70;
    return D50 + (D120 - D50) * (t * t * (3 - 2 * t));
  }
  const t = Math.min(1, (d - 120) / 120);
  return D120 + (BED_DEEP - D120) * (t * t * (3 - 2 * t));
}

/**
 * Normalised depth proxy: genuinely 0 at the bank, 1 at the deepest point.
 *
 * THIS USED TO RETURN depth / DEEP, WHICH IS NOT 0 AT THE BANK.
 *
 * At the waterline the survey depth is 0.85 m, so `depth / DEEP` evaluated to 0.279 —
 * meaning the shader's `smoothstep(0, 1, depthProxy)` was already 19% toward "deep" at the
 * very edge of the lake. The whole shallow-to-deep gradient was compressed into the
 * remaining 81% of the curve, and the water never actually showed its shallow colour
 * anywhere. That is the "hard boundary between deep and shallow water" the visual review
 * kept reporting.
 *
 * Renormalising so the bank maps to exactly 0 is what makes the shallow rim visible.
 */
function depthProxyAt(distanceFromShore: number): number {
  const depth = depthMetresAt(distanceFromShore);
  return (depth - BED_SHALLOW) / (BED_DEEP - BED_SHALLOW);
}

function buildShoreDistanceField(
  lake: { minX: number; maxX: number; minZ: number; maxZ: number },
  mask: LakeMask,
  size: number
): { texture: THREE.DataTexture; range: number } {
  const minX = lake.minX - 20;
  const maxX = lake.maxX + 20;
  const minZ = lake.minZ - 20;
  const maxZ = lake.maxZ + 20;

  const data = new Uint8Array(size * size * 4);
  const dx = (maxX - minX) / (size - 1);
  const dz = (maxZ - minZ) / (size - 1);

  for (let j = 0; j < size; j++) {
    const z = minZ + j * dz;
    for (let i = 0; i < size; i++) {
      const x = minX + i * dx;
      const idx = (j * size + i) * 4;
      if (!mask.insideAt(x, z)) {
        data[idx] = 0;
        data[idx + 3] = 0;
        continue;
      }
      // Two channels, both from the surveyed depth profile:
      //
      //   R = normalised depth proxy, genuinely 0 at the bank and 1 at the deepest point
      //       (drives the shallow -> deep colour ramp)
      //   G = actual depth in METRES / 16, so a later shader change can do physical
      //       Beer-Lambert transmission without another bake
      //
      // G was previously written as 0 and never read. 16 m of range is more than double the
      // deepest sounding (3.05 m), and 1/16 m quantisation is far finer than the survey's
      // own resolution.
      const depthM = depthMetresAt(mask.distanceAt(x, z));
      const norm = depthProxyAt(mask.distanceAt(x, z));
      data[idx] = Math.round(Math.min(1, Math.max(0, norm)) * 255);
      data[idx + 1] = Math.round(Math.min(1, Math.max(0, depthM / 16)) * 255);
      data[idx + 2] = 0;
      data[idx + 3] = 255;
    }
  }

  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.colorSpace = THREE.NoColorSpace;
  texture.needsUpdate = true;

  return { texture, range: SHORE_FIELD_RANGE };
}
