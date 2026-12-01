/**
 * Forest-canopy texture for the distant hill shell.
 *
 * The problem being solved
 * ------------------------
 * Everything beyond the 11 km basin is covered by the `distant-hills` shell, an
 * 18.7 km plane with ~145 m cells. Its colour is baked into vertex colours, so
 * it can only carry detail at the scale of a few cells: at 8 km+ the far ridges
 * read as a flat olive-green mass with a visible boundary between colour bands.
 * Adding more instances cannot fix that (a 12 m tree is sub-pixel out there) and
 * refining the shell mesh to sub-cell resolution would cost millions of triangles
 * for something that is, in the end, a TEXTURE problem.
 *
 * What the eye reads as "woodland" from 5-20 km is the crown mosaic: individual
 * crowns a few metres across, darker gaps between them, occasional lighter
 * ridges, and sun-facing slopes that are brighter than the shaded ones. This
 * module paints exactly that as a TILEABLE albedo:
 *
 *   1. 400-500 overlapping crown blobs at three sizes (dominant / sub-dominant /
 *      understorey), each with a soft radial falloff and a subtle rim light on
 *      the side facing the sun,
 *   2. a low-frequency "stand" mask so some areas are dense and others are
 *      clearings (real forest is a mosaic, not a uniform carpet),
 *   3. a fine grain that survives as texture when the camera is close,
 *
 * The map is a MULTIPLIER (mean ~1.0) applied on top of the baked vertex colour,
 * so the large-scale tone (pale rock on crests, deeper greens in the valleys)
 * still comes from the terrain, and the texture only adds crown-scale structure.
 * Mipmaps average it back to 1.0, so the 15 km view is unchanged.
 */
import * as THREE from "three";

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

/** Periodic value noise (tileable). */
function periodicNoise(seed: number, period: number): (x: number, y: number) => number {
  const rnd = mulberry32(seed);
  const grid = new Float32Array(period * period);
  for (let i = 0; i < grid.length; i++) grid[i] = rnd();
  const at = (ix: number, iy: number): number => {
    const x = ((ix % period) + period) % period;
    const y = ((iy % period) + period) % period;
    return grid[y * period + x];
  };
  return (x, y): number => {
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

export interface CanopyTextures {
  /** Grey canopy mosaic, mean ~1.0 when multiplied. */
  map: THREE.CanvasTexture;
  /** Matching bump, for the near half of the shell's range. */
  bump: THREE.CanvasTexture;
  dispose: () => void;
}

/**
 * Build the canopy mosaic.
 *
 * @param size      texture resolution
 * @param seed      PRNG seed
 * @param crowns    how many crown blobs to paint
 * @param contrast  0..1 strength of the crown/gap brightness difference
 */
export function createCanopyTexture(opts: {
  size?: number;
  seed?: number;
  crowns?: number;
  contrast?: number;
} = {}): CanopyTextures {
  const size = opts.size ?? 512;
  const rnd = mulberry32(opts.seed ?? 1);
  const crowns = opts.crowns ?? 460;
  const contrast = opts.contrast ?? 0.3;

  const { canvas, ctx } = makeCanvas(size);
  // Start at the neutral multiplier (mid grey). Crowns brighten, gaps darken.
  ctx.fillStyle = "rgb(128,128,128)";
  ctx.fillRect(0, 0, size, size);

  // Stand mask: where the forest is dense vs where there are clearings.
  const stand = periodicNoise(opts.seed === undefined ? 5 : (opts.seed ?? 1) + 91, 5);

  // Paint crowns in three size classes, smallest first so bigger ones sit on top
  // (which is how a canopy actually layers).
  const classes = [
    { count: Math.floor(crowns * 0.45), radius: 0.018, alpha: 0.5 },
    { count: Math.floor(crowns * 0.35), radius: 0.030, alpha: 0.6 },
    { count: Math.floor(crowns * 0.20), radius: 0.048, alpha: 0.7 },
  ];

  for (const cls of classes) {
    for (let i = 0; i < cls.count; i++) {
      const cx = rnd() * size;
      const cy = rnd() * size;
      // Clearings: skip crowns where the stand mask is low.
      if (stand(cx / size, cy / size) < 0.34 && rnd() < 0.72) continue;
      const r = size * cls.radius * (0.62 + rnd() * 0.8);
      // Depth within the canopy: crowns that sit lower are darker.
      const depth = 0.55 + rnd() * 0.45;
      // Rim light: crowns are lit from above-right in this project's sun.
      const lit = 0.5 + 0.5 * Math.cos(Math.atan2(cy / size - 0.5, cx / size - 0.5) - 0.7);

      // Draw at all nine offsets so the texture tiles seamlessly.
      for (let ox = -1; ox <= 1; ox++) {
        for (let oy = -1; oy <= 1; oy++) {
          const px = cx + ox * size;
          const py = cy + oy * size;
          if (px + r < 0 || px - r > size || py + r < 0 || py - r > size) continue;
          const g = ctx.createRadialGradient(px, py, 0, px, py, r);
          // Crown body: a rounded dome that brightens toward the lit side.
          const body = 0.5 + (depth - 0.5) * 0.55 + lit * 0.22;
          const v = Math.round(128 + body * contrast * 255);
          const edge = Math.round(128 + (body - 0.55) * contrast * 255);
          g.addColorStop(0, `rgba(${v},${v},${v},${cls.alpha})`);
          g.addColorStop(0.62, `rgba(${v},${v},${v},${cls.alpha * 0.85})`);
          g.addColorStop(1, `rgba(${edge},${edge},${edge},0)`);
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(px, py, r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  }

  // Fine grain: leaf-scale breakup that survives up close. Also wrapped.
  const grain = periodicNoise(7013, 128);
  const img = ctx.getImageData(0, 0, size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const n = (grain((x / size) * 128, (y / size) * 128) - 0.5) * 2;
      const d = n * contrast * 0.35 * 255;
      img.data[i] = Math.max(0, Math.min(255, img.data[i] + d));
      img.data[i + 1] = Math.max(0, Math.min(255, img.data[i + 1] + d));
      img.data[i + 2] = Math.max(0, Math.min(255, img.data[i + 2] + d));
    }
  }
  ctx.putImageData(img, 0, 0);

  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.NoColorSpace;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = 8;

  // Bump from the same image (luminance), so crowns read as rounded relief when
  // the camera gets within a few km of the shell.
  const bumpCanvas = makeCanvas(size);
  const bumpImg = bumpCanvas.ctx.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const lum = img.data[i];
      bumpImg.data[i] = lum;
      bumpImg.data[i + 1] = lum;
      bumpImg.data[i + 2] = lum;
      bumpImg.data[i + 3] = 255;
    }
  }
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
