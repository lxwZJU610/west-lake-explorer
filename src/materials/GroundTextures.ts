/**
 * Tileable procedural ground textures.
 *
 * The problem being solved
 * ------------------------
 * The terrain's colour variation is baked into VERTEX colours. That works from a
 * distance, but the mesh is ~42 m per cell, so anything closer than a few hundred
 * metres shows large flat facets of one colour — the "大面积平坦草地" the stage-two
 * brief calls out, and the reason hillsides read as painted card up close.
 *
 * The fix is a detail ALBEDO map tiled in world metres on top of the vertex
 * colour. Three rules make it work:
 *
 *   1. **Tileable.** Every noise octave is evaluated on a periodic lattice, so the
 *      texture repeats without a visible seam. A non-tileable noise would show a
 *      grid of seams once the repeat count goes into the hundreds.
 *   2. **Neutral mean.** The map averages to mid-grey, and the material multiplies
 *      it. Mipmaps therefore average back to ~1.0, so the far view is unchanged —
 *      the detail appears only where there are enough pixels to resolve it. That is
 *      "远处降低细节、近处保留更多细节" without any LOD machinery.
 *   3. **Two scales.** A large, low-contrast mottling (grass patches / soil) plus a
 *      small, higher-contrast grain (blades, gravel). One scale reads as either
 *      noise or tiling; two read as ground.
 *
 * Everything is deterministic and generated at runtime, so the project still has
 * no external texture assets.
 */
import * as THREE from "three";

/** Deterministic PRNG. */
function mulberry32(seed: number) {
  return function () {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeCanvas(size: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2D canvas context unavailable");
  return { canvas, ctx };
}

/**
 * Periodic value noise.
 *
 * `period` is in lattice cells: sampling wraps every `period` cells, which is
 * what makes the resulting texture tileable. Bilinear interpolation with a
 * smoothstep fade keeps the gradient continuous across cell borders.
 */
function periodicNoise(seed: number, period: number): (x: number, y: number) => number {
  const rnd = mulberry32(seed);
  const grid = new Float32Array(period * period);
  for (let i = 0; i < grid.length; i++) grid[i] = rnd();
  const at = (ix: number, iy: number): number => {
    const x = ((ix % period) + period) % period;
    const y = ((iy % period) + period) % period;
    return grid[y * period + x];
  };
  return (x: number, y: number): number => {
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const fx = x - x0;
    const fy = y - y0;
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);
    const a = at(x0, y0);
    const b = at(x0 + 1, y0);
    const c = at(x0, y0 + 1);
    const d = at(x0 + 1, y0 + 1);
    return (a * (1 - sx) + b * sx) * (1 - sy) + (c * (1 - sx) + d * sx) * sy;
  };
}

/**
 * Tileable fBm built from periodic value noise.
 *
 * @param basePeriod lattice period of the coarsest octave (also its frequency)
 * @param octaves    number of octaves; each doubles the period so every octave
 *                   stays periodic over the same tile
 */
function fbm2d(
  seed: number,
  basePeriod: number,
  octaves: number
): (u: number, v: number) => number {
  const layers: { noise: (x: number, y: number) => number; period: number }[] = [];
  for (let o = 0; o < octaves; o++) {
    const period = basePeriod * 2 ** o;
    layers.push({ noise: periodicNoise(seed + o * 7919, period), period });
  }
  const norm = layers.reduce((acc, _l, o) => acc + 1 / 2 ** o, 0);
  return (u: number, v: number): number => {
    let sum = 0;
    for (let o = 0; o < layers.length; o++) {
      const { noise, period } = layers[o];
      sum += noise(u * period, v * period) / 2 ** o;
    }
    return sum / norm;
  };
}

export interface GroundDetailTextures {
  /** Grey detail albedo (mean ~1.0 when multiplied). */
  map: THREE.CanvasTexture;
  /** Matching bump map derived from the same field. */
  bump: THREE.CanvasTexture;
  dispose: () => void;
}

/**
 * Build the ground detail pair.
 *
 * @param size      texture resolution
 * @param seed      PRNG seed (different per material)
 * @param contrast  0..1 amplitude of the large-scale mottling
 * @param grain     0..1 amplitude of the fine grain
 */
export function createGroundDetail(opts: {
  size?: number;
  seed?: number;
  contrast?: number;
  grain?: number;
} = {}): GroundDetailTextures {
  const size = opts.size ?? 256;
  const seed = opts.seed ?? 1;
  const contrast = opts.contrast ?? 0.14;
  const grain = opts.grain ?? 0.09;

  // Large mottling: 6 lattice cells across the tile (broad patches).
  const broad = fbm2d(seed, 6, 4);
  // Fine grain: 64 cells across the tile (blades / gravel).
  const fine = fbm2d(seed + 1013, 64, 2);

  const { canvas, ctx } = makeCanvas(size);
  const img = ctx.createImageData(size, size);
  const bumpData = new Uint8ClampedArray(size * size * 4);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      // Signed, zero-mean fields.
      const b = broad(u, v) - 0.5;
      const f = fine(u, v) - 0.5;
      // The material MULTIPLIES by this map, so its mean must be 1.0 (=255).
      // Centring the value at 200 (an earlier version) silently darkened the
      // whole terrain by 22%. Variation therefore only goes DOWNWARD from white.
      const variation = b * 2 * contrast + f * 2 * grain;
      const value = Math.max(0, Math.min(255, 255 * (1 + Math.min(0, variation))));
      const i = (y * size + x) * 4;
      img.data[i] = value;
      img.data[i + 1] = value;
      img.data[i + 2] = value;
      img.data[i + 3] = 255;

      // Bump: reuse the fine field, slightly weighted toward the broad one so
      // there is relief at both scales.
      const height = 0.6 * f + 0.4 * b;
      const hv = Math.max(0, Math.min(255, (height + 0.5) * 255));
      bumpData[i] = hv;
      bumpData[i + 1] = hv;
      bumpData[i + 2] = hv;
      bumpData[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const map = new THREE.CanvasTexture(canvas);
  // The map is a MULTIPLIER, not a colour: keeping it in NoColorSpace stops the
  // sRGB decode from darkening it (which would dim the whole terrain).
  map.colorSpace = THREE.NoColorSpace;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = 4;

  const bumpCanvas = makeCanvas(size);
  const bumpImg = bumpCanvas.ctx.createImageData(size, size);
  bumpImg.data.set(bumpData);
  bumpCanvas.ctx.putImageData(bumpImg, 0, 0);
  const bump = new THREE.CanvasTexture(bumpCanvas.canvas);
  bump.colorSpace = THREE.NoColorSpace;
  bump.wrapS = bump.wrapT = THREE.RepeatWrapping;
  bump.anisotropy = 4;

  return {
    map,
    bump,
    dispose: () => {
      map.dispose();
      bump.dispose();
    },
  };
}
