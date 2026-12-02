/**
 * Wave-driven underwater caustics, ported from Ultra-Water.
 *
 * ORIGINAL: https://github.com/Humpalumps/Ultra-Water/blob/main/src/water/Caustics.js
 * COPYRIGHT: Copyright (c) 2026 Humpalumps — MIT License (see LICENSE in this directory)
 *
 * WHAT IT DOES
 * ------------
 * Sunlight refracted through a wavy surface is focused into bright filaments on the lake
 * bed. This is the single most recognisable cue that you are looking THROUGH water rather
 * than at a tinted sheet, and the base project had no caustics at all.
 *
 * The method is Evan Wallace's area-ratio splatting: a grid spanning one FFT period is
 * refracted through the surface slopes onto planes at several depths, and each landed
 * triangle contributes (undisturbed area / landed area). The result is mipmapped, tiles
 * seamlessly every `CAUSTIC_TILE` metres, and has mean 1 by construction (the mesh is
 * watertight, so splatted energy equals the tile area) — which is what lets it MULTIPLY
 * direct sunlight without changing overall exposure.
 *
 * ADAPTED FOR A LAKE
 * ------------------
 * Ultra-Water drives this from its 12 m ocean cascade. West Lake's cascade table is
 * [30, 4.25, 0.6, 0.105] m, so:
 *
 *   * the caustic tile is 4.25 m (cascade 1) rather than 12 m. Cascade 2 (0.6 m) is far too
 *     short — the tile would repeat every 60 cm and the pattern would read as a fine grid
 *     rather than as caustics.
 *   * the depth slices are pulled in (0.8 / 2.0 / 4.0 m). The ocean version reaches 10 m,
 *     but West Lake's mean depth is 2.27 m and its max is 3.05 m, so most of that range
 *     would never be sampled.
 *
 * The maths is otherwise unchanged from the original.
 */

import * as THREE from 'three';
import { N, CASCADE_LENGTHS } from '../fft/LakeSim.js';
import { rawPass } from '../fft/fullscreen.js';

/** FFT cascade whose slopes drive the caustics (see ADAPTED FOR A LAKE above). */
const CASCADE_INDEX = 1;

/**
 * World-space size of one caustic tile, in metres.
 *
 * The pattern repeats with this period, so it has to be long enough that the repetition is
 * not readable across a lake. 4.25 m at grazing angles and 2-3 m depth is below the
 * perceptual threshold; 0.6 m would not be.
 */
export const CAUSTIC_TILE = CASCADE_LENGTHS[CASCADE_INDEX];

const ETA = 1 / 1.33;

/** Firefly clamp: triangles that land with a huge area ratio are capped. */
const MAX_RATIO = 16;

const TARGETS = [
  { res: 512, format: THREE.RedFormat },
  { res: 256, format: THREE.RGFormat },
];

/**
 * One splat slice per depth band: which target/channel it writes, how many grid cells per
 * tile, and how many cells of margin beyond the tile edge must be covered (the largest
 * landing offset, so wrap-around is handled without drawing 3x3 tiles).
 *
 * Depths are lake-scaled (see the header): 0.8 m is the shallow shelf, 4 m is deeper than
 * anywhere in West Lake and only exists to blend the deepest case smoothly.
 */
const SLICES = [
  { depth: 0.8, target: 0, channel: 0, cells: 128, margin: 6 },
  { depth: 2.0, target: 1, channel: 0, cells: 64, margin: 7 },
  { depth: 4.0, target: 1, channel: 1, cells: 32, margin: 8 },
];

const f = (x: number): string => x.toPrecision(9);
const [D0, D1, D2] = SLICES.map((s) => f(s.depth));

const VERT = /* glsl */ `
precision highp float;
in vec3 position;               // PlaneGeometry vertex: cell coords - uCells / 2
uniform highp sampler2D uSlope; // cascade N (sx, sz, ...)
uniform vec3 uSun;              // towards the sun
uniform float uDepth, uCells, uLod, uMargin, uRes;
out vec2 vOld;

// Cubic B-spline from 4 bilinear taps (GPU Gems 2, ch. 20). The landed intensity goes with
// the slope's derivative, which bilinear makes piecewise constant: every slope texel would
// land as its own bead along the caustic lines.
vec2 slopeBSpline(vec2 uv, float lod) {
  vec2 size = vec2(textureSize(uSlope, int(lod)));
  vec2 st = uv * size - 0.5, i = floor(st), f = st - i;
  vec2 f2 = f * f, f3 = f2 * f;
  vec2 w0 = (1.0 - 3.0 * f + 3.0 * f2 - f3) / 6.0, w1 = (4.0 - 6.0 * f2 + 3.0 * f3) / 6.0;
  vec2 w2 = (1.0 + 3.0 * f + 3.0 * f2 - 3.0 * f3) / 6.0, w3 = f3 / 6.0;
  vec2 g0 = w0 + w1, g1 = w2 + w3;
  vec2 h0 = (i - 0.5 + w1 / g0) / size, h1 = (i + 1.5 + w3 / g1) / size;
  return g0.y * (g0.x * textureLod(uSlope, h0, lod).xy + g1.x * textureLod(uSlope, vec2(h1.x, h0.y), lod).xy)
       + g1.y * (g0.x * textureLod(uSlope, vec2(h0.x, h1.y), lod).xy + g1.x * textureLod(uSlope, h1, lod).xy);
}

void main() {
  vec2 t = (position.xy + 0.5 * uCells + 0.5) / uCells;   // tile uv, at a texel centre of mip uLod
  vec2 s = slopeBSpline(t, uLod);
  vec3 r = refract(-uSun, normalize(vec3(-s.x, 1.0, -s.y)), ${f(ETA)});
  vec3 rf = refract(-uSun, vec3(0.0, 1.0, 0.0), ${f(ETA)});
  vec2 d = (r.xz / max(-r.y, 0.05) - rf.xz / -rf.y) * (uDepth / ${f(CAUSTIC_TILE)});
  // Offsets past the margin (steep facets at low sun) are clamped rather than dropped.
  vOld = position.xy + clamp(d * uCells, vec2(-uMargin), vec2(uMargin));
  gl_Position = vec4(vOld / uRes * 2.0 - 1.0, 0.0, 1.0);
}
`;

const FRAG = /* glsl */ `
precision highp float;
uniform vec3 uMask;
in vec2 vOld;
out vec4 outColor;

void main() {
  // Raster space is the landed space at one texel per pixel, so the landed area is 1 and the
  // ratio is the undisturbed area (in texels) per pixel.
  vec2 a = dFdx(vOld), b = dFdy(vOld);
  outColor = vec4(uMask * min(abs(a.x * b.y - a.y * b.x), ${f(MAX_RATIO)}), 0.0);
}
`;

/**
 * GLSL helpers for consuming the caustic textures in other shaders.
 *
 * `waveCaustic(entryXZ, depth, lod)` returns a multiplier around 1.0 for direct sunlight.
 *
 *   entryXZ — world xz (m) where the flat-water refracted sun ray through the shaded point
 *             crosses the surface: P.xz + rs.xz / rs.y * depth, with rs = refract(-sunDir, up, 1/1.33)
 *   depth   — metres below the surface (<= 0 yields 1.0)
 *   lod     — extra mip blur in near texels, e.g. log2(footprint_m * CAUSTIC_TEXELS_PER_M)
 */
export const CAUSTICS_GLSL = /* glsl */ `
uniform sampler2D uCaustics, uCausticsDeep;
const float CAUSTIC_TEXELS_PER_M = ${f(TARGETS[0].res / CAUSTIC_TILE)};
float waveCaustic(vec2 entryXZ, float depth, float lod) {
  vec2 uv = entryXZ * ${f(1 / CAUSTIC_TILE)};
  float v = textureLod(uCaustics, uv, lod).r;
  if (depth > ${D0}) {
    // Deep texels are 2x the near ones; past the deepest slice keep it, one mip blurrier
    // per doubling of depth.
    vec2 d = textureLod(uCausticsDeep, uv, max(lod - 1.0, 0.0) + log2(max(depth / ${D2}, 1.0))).rg;
    v = depth < ${D1} ? mix(v, d.r, (depth - ${D0}) / (${D1} - ${D0}))
                      : mix(d.r, d.g, clamp((depth - ${D1}) / (${D2} - ${D1}), 0.0, 1.0));
  }
  return mix(1.0, v, clamp(depth / ${D0}, 0.0, 1.0));   // no caustic at zero depth
}
`;

const _color = new THREE.Color();

/** Minimal surface of the FFT simulation this needs. */
export interface CausticsSim {
  slope: THREE.Texture[];
}

export class WaveCaustics {
  readonly uniforms: {
    uCaustics: { value: THREE.Texture };
    uCausticsDeep: { value: THREE.Texture };
  };

  private readonly renderer: THREE.WebGLRenderer;
  private readonly sim: CausticsSim;
  private readonly targets: THREE.WebGLRenderTarget[];
  private readonly slope = { value: null as THREE.Texture | null };
  private readonly sun = { value: new THREE.Vector3() };
  private readonly scenes: THREE.Group[];
  private readonly camera = new THREE.Camera();
  private flat = false;

  constructor(renderer: THREE.WebGLRenderer, sim: CausticsSim) {
    this.renderer = renderer;
    this.sim = sim;

    this.targets = TARGETS.map(
      ({ res, format }) =>
        new THREE.WebGLRenderTarget(res, res, {
          type: THREE.HalfFloatType,
          format,
          samples: 4,
          minFilter: THREE.LinearMipmapLinearFilter,
          magFilter: THREE.LinearFilter,
          wrapS: THREE.RepeatWrapping,
          wrapT: THREE.RepeatWrapping,
          generateMipmaps: true,
          depthBuffer: false,
        })
    );

    this.uniforms = {
      uCaustics: { value: this.targets[0].texture },
      uCausticsDeep: { value: this.targets[1].texture },
    };

    this.scenes = TARGETS.map(() => new THREE.Group());

    SLICES.forEach(({ depth, target, channel, cells, margin }) => {
      const mat = rawPass(
        FRAG,
        {
          uSlope: this.slope,
          uSun: this.sun,
          uRes: { value: TARGETS[target].res },
          uDepth: { value: depth },
          uCells: { value: cells },
          uLod: { value: Math.max(0, Math.log2(N / cells)) },
          uMargin: { value: (margin - 1) / cells },
          uMask: { value: new THREE.Vector3().setComponent(channel, 1) },
        },
        {
          vertexShader: VERT,
          // Folds past the focus land flipped, so both faces must rasterise.
          side: THREE.DoubleSide,
          blending: THREE.CustomBlending,
          blendSrc: THREE.OneFactor,
          blendDst: THREE.OneFactor,
        }
      );

      const span = cells + 2 * margin;
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(span, span, span, span), mat);
      mesh.frustumCulled = false;
      this.scenes[target].add(mesh);
    });

    // Start at a flat 1.0 so the first frames have a valid texture.
    this.update(new THREE.Vector3(0, -1, 0));
  }

  /** Call once per frame, after `sim.update()`; `sunDir` points towards the sun. */
  update(sunDir: THREE.Vector3): void {
    const up = sunDir.y > 0;
    if (!up && this.flat) return;
    this.flat = !up;

    const r = this.renderer;
    const prevRT = r.getRenderTarget();
    const face = r.getActiveCubeFace();
    const mip = r.getActiveMipmapLevel();
    const prevAlpha = r.getClearAlpha();
    r.getClearColor(_color);

    this.sun.value.copy(sunDir).normalize();
    this.slope.value = this.sim.slope[CASCADE_INDEX];

    // Below the horizon the lake bed is unlit anyway; clearing to white keeps mean 1.
    r.setClearColor(up ? 0x000000 : 0xffffff, 1);
    this.targets.forEach((rt, i) => {
      // Hidden still renders: render() rebuilds the mips of the clear.
      this.scenes[i].visible = up;
      r.setRenderTarget(rt);
      r.clear(true, false, false);
      r.render(this.scenes[i], this.camera);
    });

    r.setRenderTarget(prevRT, face, mip);
    r.setClearColor(_color, prevAlpha);
  }

  dispose(): void {
    this.targets.forEach((t) => t.dispose());
    this.scenes.forEach((s) =>
      s.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.geometry) m.geometry.dispose();
        if (m.material) (m.material as THREE.Material).dispose();
      })
    );
  }
}
