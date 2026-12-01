/**
 * Procedural foliage textures — the single biggest lever for realism.
 *
 * The problem being solved
 * ------------------------
 * Solid geometry can never look like a tree: real foliage is mostly *gaps*.
 * Light passes through the canopy, the silhouette is ragged, and you can see
 * sky through the leaves. That ragged, semi-transparent edge is what the eye
 * uses to distinguish a plant from a painted model.
 *
 * TILEABILITY (this is the important part)
 * ----------------------------------------
 * An earlier version painted leaves in a disc and faded alpha to zero at the
 * tile border. That made the texture **impossible to tile**: every UV that
 * crossed the border hit the transparent ring and was cut away by `alphaTest`,
 * so the vegetation code had to clamp every UV into a small safe window in the
 * middle. The visible consequences were big blocky leaf cards and a canopy that
 * could not be scaled down to fine leaves.
 *
 * This version is built the other way round:
 *   * every leaf is drawn NINE times (at ±1 tile offsets) so anything crossing an
 *     edge wraps to the opposite edge — the texture is genuinely periodic;
 *   * there is NO edge falloff, so UVs may run from 0 to 1 (or beyond, since the
 *     texture is `RepeatWrapping`) and still land on leaves;
 *   * density is uniform across the tile instead of biased to the centre.
 *
 * The result can be tiled at any scale, which is what lets the same texture be a
 * 4 m canopy shell and a 40 cm leaf cluster.
 */
import * as THREE from "three";

/** Deterministic PRNG so textures are identical on every run. */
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
 * Draw one leaf: a pointed ellipse with a slightly lighter mid-vein.
 */
function drawLeaf(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  len: number,
  wid: number,
  angle: number,
  r: number,
  g: number,
  b: number,
  alpha = 1
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.globalAlpha = alpha;

  ctx.beginPath();
  ctx.moveTo(0, -len / 2);
  ctx.quadraticCurveTo(wid / 2, 0, 0, len / 2);
  ctx.quadraticCurveTo(-wid / 2, 0, 0, -len / 2);
  ctx.closePath();
  ctx.fillStyle = `rgb(${r | 0},${g | 0},${b | 0})`;
  ctx.fill();

  // Mid-vein: a touch lighter, which is what reads as "leaf" rather than "chip".
  ctx.beginPath();
  ctx.moveTo(0, -len / 2);
  ctx.lineTo(0, len / 2);
  ctx.strokeStyle = `rgba(${Math.min(255, r + 22) | 0},${Math.min(255, g + 26) | 0},${Math.min(255, b + 16) | 0},0.5)`;
  ctx.lineWidth = Math.max(0.6, wid * 0.07);
  ctx.stroke();

  ctx.restore();
}

export interface FoliageTextures {
  /** Colour + alpha (alpha in the A channel). */
  map: THREE.CanvasTexture;
  /** Tangent-space normal map derived from the same leaf layout. */
  normalMap: THREE.CanvasTexture;
  dispose: () => void;
}

/**
 * Build a genuinely TILEABLE leaf-cluster texture.
 *
 * @param size      texture resolution
 * @param seed      PRNG seed (different per species for variety)
 * @param hue       base leaf colour {r,g,b} 0..255
 * @param leafCount how many leaves to scatter (density)
 * @param coverage  how much of the tile stays opaque (0..1); gaps come from the
 *                  leaves not covering everything, not from an edge mask
 * @param leafScale average leaf length in texels
 */
export function createFoliageTexture(opts: {
  size?: number;
  seed?: number;
  hue: { r: number; g: number; b: number };
  leafCount?: number;
  coverage?: number;
  leafScale?: number;
}): FoliageTextures {
  const size = opts.size ?? 512;
  const rnd = mulberry32(opts.seed ?? 1);
  const hue = opts.hue;
  const leafCount = opts.leafCount ?? 220;
  const coverage = opts.coverage ?? 0.62;
  const leafScale = opts.leafScale ?? 26;

  const { canvas, ctx } = makeCanvas(size);
  ctx.clearRect(0, 0, size, size);

  // --- Depth layers -------------------------------------------------------
  // Darker leaves first (interior of the cluster), lighter on top: internal
  // depth that a flat cut-out cannot have. Shades stay high because this albedo
  // is MULTIPLIED by the material colour; dark layers here turn the canopy black.
  const layers = [
    { shade: 0.80, count: Math.floor(leafCount * 0.45), alpha: 0.95 },
    { shade: 0.92, count: Math.floor(leafCount * 0.35), alpha: 0.97 },
    { shade: 1.04, count: Math.floor(leafCount * 0.2), alpha: 1.0 },
  ];

  for (const layer of layers) {
    for (let i = 0; i < layer.count; i++) {
      // UNIFORM over the tile (no centre bias): a centre bias is exactly what
      // creates the transparent border that breaks tiling.
      const x = rnd() * size;
      const y = rnd() * size;

      const bright = (0.84 + rnd() * 0.32) * layer.shade;
      const warm = (rnd() - 0.5) * 0.2;
      const r = hue.r * bright * (1 + warm);
      const g = hue.g * bright * (1 + warm * 0.35);
      const b = hue.b * bright * (1 - warm * 0.4);

      const len = leafScale * (0.7 + rnd() * 0.7);
      const wid = len * (0.42 + rnd() * 0.22);
      const angle = rnd() * Math.PI * 2;

      // Draw at all nine tile offsets so leaves that cross an edge reappear on
      // the opposite side. This is what makes the texture periodic.
      for (let ox = -1; ox <= 1; ox++) {
        for (let oy = -1; oy <= 1; oy++) {
          drawLeaf(ctx, x + ox * size, y + oy * size, len, wid, angle, r, g, b, layer.alpha);
        }
      }
    }
  }

  // --- Gaps ---------------------------------------------------------------
  // Punch holes by CLEARING alpha (rather than fading an edge mask). Holes are
  // randomly placed and also wrapped, so the canopy is see-through everywhere
  // and the tiling stays seamless.
  const img = ctx.getImageData(0, 0, size, size);
  const data = img.data;
  const holeCount = Math.round((1 - coverage) * 900);
  for (let h = 0; h < holeCount; h++) {
    const cx = rnd() * size;
    const cy = rnd() * size;
    const rad = size * (0.006 + rnd() * 0.022);
    const x0 = Math.floor(cx - rad);
    const x1 = Math.ceil(cx + rad);
    const y0 = Math.floor(cy - rad);
    const y1 = Math.ceil(cy + rad);
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const dx = x - cx;
        const dy = y - cy;
        if (dx * dx + dy * dy > rad * rad) continue;
        const wx = ((x % size) + size) % size;
        const wy = ((y % size) + size) % size;
        const i = (wy * size + wx) * 4;
        // Soft-ish edge so the alphaTest cut does not produce a hard polygon.
        const t = 1 - Math.sqrt(dx * dx + dy * dy) / rad;
        data[i + 3] = Math.max(0, data[i + 3] * (1 - Math.min(1, t * 2.2)));
      }
    }
  }
  ctx.putImageData(img, 0, 0);

  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  // REPEAT, not clamp: UVs may now run outside 0..1 and still land on leaves.
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = 4;

  const normalMap = alphaToNormal(data, size);

  return {
    map,
    normalMap,
    dispose: () => {
      map.dispose();
      normalMap.dispose();
    },
  };
}

/** Derive a tangent-space normal map from an RGBA buffer's alpha channel. */
function alphaToNormal(data: Uint8ClampedArray, size: number): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(size);
  const out = ctx.createImageData(size, size);
  // WRAPPING lookup: the normal map must be periodic too, otherwise its edges
  // get a fake seam gradient once the texture repeats.
  const at = (x: number, y: number): number => {
    const xx = ((x % size) + size) % size;
    const yy = ((y % size) + size) % size;
    return data[(yy * size + xx) * 4 + 3] / 255;
  };
  const strength = 1.8;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const gx =
        at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1) -
        (at(x - 1, y - 1) + 2 * at(x - 1, y) + at(x - 1, y + 1));
      const gy =
        at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1) -
        (at(x - 1, y - 1) + 2 * at(x, y - 1) + at(x + 1, y - 1));
      let nx = -gx * strength;
      let ny = -gy * strength;
      const nz = 1;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len;
      ny /= len;
      const nzN = nz / len;
      const i = (y * size + x) * 4;
      out.data[i] = ((nx * 0.5 + 0.5) * 255) | 0;
      out.data[i + 1] = ((ny * 0.5 + 0.5) * 255) | 0;
      out.data[i + 2] = ((nzN * 0.5 + 0.5) * 255) | 0;
      out.data[i + 3] = 255;
    }
  }
  ctx.putImageData(out, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  return tex;
}
