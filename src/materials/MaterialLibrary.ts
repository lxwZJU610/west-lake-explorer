/**
 * Shared material & texture factory.
 *
 * Realism strategy
 * ----------------
 * The project ships NO bitmap textures (shipping large photo textures is not
 * possible here and low-quality tiling would look worse than none). Instead we
 * generate procedural detail at runtime:
 *   - Stone/tile/bark detail comes from small canvas noise maps, tiled with
 *     correct repeat counts so nothing is visibly stretched.
 *   - Material response (roughness/metalness/colour) is tuned per surface type
 *     so the PBR lighting reads naturally.
 *
 * Every material here is created ONCE and cached, so meshes can share them
 * (a hard requirement for instanced rendering and for GPU memory).
 */
import * as THREE from "three";
import { createFoliageTexture, type FoliageTextures } from "./FoliageTextures";
import { loadLeafTextures, setLeafTiling, type LeafMaterialTextures } from "./LeafTextures";
import { createGroundDetail, type GroundDetailTextures } from "./GroundTextures";
import { createCanopyTexture, type CanopyTextures } from "./CanopyTexture";

// ---------------------------------------------------------------------------
// Procedural canvas textures
// ---------------------------------------------------------------------------

function makeCanvas(size = 256): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2D canvas context unavailable");
  return { canvas, ctx };
}

/** Deterministic value noise so textures are identical on every run. */
function mulberry32(seed: number) {
  return function () {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Soft speckle/noise map, useful as a roughness or bump source. */
function noiseTexture(
  size: number,
  base: [number, number, number],
  variance: number,
  seed = 1
): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(size);
  const rnd = mulberry32(seed);
  const img = ctx.createImageData(size, size);
  for (let i = 0; i < size * size; i++) {
    const n = (rnd() - 0.5) * 2 * variance;
    img.data[i * 4 + 0] = Math.max(0, Math.min(255, base[0] + n * 255));
    img.data[i * 4 + 1] = Math.max(0, Math.min(255, base[1] + n * 255));
    img.data[i * 4 + 2] = Math.max(0, Math.min(255, base[2] + n * 255));
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.NoColorSpace;
  return tex;
}

/**
 * Roof-tile pattern: rows of curved tiles with soft shading, used for the
 * pagoda and pavilion roofs when a bump map is applied.
 */
/**
 * Albedo for the roof tiles.
 *
 * The material had a bump map but NO colour map, so every roof surface was a single
 * flat colour with relief. At the distance the pagodas are actually viewed from, that
 * reads as moulded plastic: real 青瓦 roofs show tonal variation between individual
 * tiles and darker weathering in the troughs.
 *
 * This paints the SAME row/seam layout as `roofTileBump` so the albedo and the relief
 * agree — a mismatch between them is worse than having neither.
 *
 * `base` is the mid-tone the rows vary around; callers pass the roof's colour so the
 * grey 青瓦 and the warm 琉璃 variants share one generator.
 */
function roofTileAlbedo(base: THREE.Color, size = 256): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(size);
  const rnd = mulberry32(41);
  const rows = 10;
  const rowH = size / rows;
  const cols = 16;

  // Per-tile shade variation, applied tile by tile.
  const shade = (c: THREE.Color, k: number): string => {
    const r = Math.round(Math.min(255, c.r * 255 * k));
    const g = Math.round(Math.min(255, c.g * 255 * k));
    const b = Math.round(Math.min(255, c.b * 255 * k));
    return `rgb(${r},${g},${b})`;
  };

  ctx.fillStyle = shade(base, 1);
  ctx.fillRect(0, 0, size, size);

  for (let r = 0; r < rows; r++) {
    const y = r * rowH;
    const offset = (r % 2) * (size / cols / 2);
    // Row shadow at the bottom (the tile overlaps the one below).
    const grad = ctx.createLinearGradient(0, y, 0, y + rowH);
    grad.addColorStop(0, shade(base, 1.06));
    grad.addColorStop(0.55, shade(base, 1.0));
    grad.addColorStop(1, shade(base, 0.72));
    ctx.fillStyle = grad;
    ctx.fillRect(0, y, size, rowH);
    // Individual tiles, each with its own weathered tone.
    for (let c = -1; c <= cols; c++) {
      const x = offset + (c * size) / cols;
      const k = 0.86 + rnd() * 0.3;
      ctx.fillStyle = shade(base, k);
      ctx.fillRect(x + 1, y + 1, size / cols - 2, rowH - 2);
    }
    // Dark seam between tile columns.
    ctx.strokeStyle = shade(base, 0.55);
    ctx.lineWidth = 1.5;
    for (let c = 0; c <= cols; c++) {
      const x = offset + (c * size) / cols;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x, y + rowH);
      ctx.stroke();
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function roofTileBump(size = 256): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(size);
  ctx.fillStyle = "#7c7c7c";
  ctx.fillRect(0, 0, size, size);
  const rows = 10;
  const rowH = size / rows;
  for (let r = 0; r < rows; r++) {
    const y = r * rowH;
    const grad = ctx.createLinearGradient(0, y, 0, y + rowH);
    grad.addColorStop(0, "#3a3a3a");
    grad.addColorStop(0.45, "#e8e8e8");
    grad.addColorStop(1, "#585858");
    ctx.fillStyle = grad;
    ctx.fillRect(0, y, size, rowH);
    // vertical tile seams within each row
    ctx.strokeStyle = "#2a2a2a";
    ctx.lineWidth = 1.5;
    const cols = 16;
    const offset = (r % 2) * (size / cols / 2);
    for (let c = 0; c <= cols; c++) {
      const x = offset + (c * size) / cols;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x, y + rowH);
      ctx.stroke();
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.NoColorSpace;
  return tex;
}

/** Weathered vertical striations, used for bark. */
function barkBump(size = 128): THREE.CanvasTexture {  const { canvas, ctx } = makeCanvas(size);
  const rnd = mulberry32(7);
  ctx.fillStyle = "#808080";
  ctx.fillRect(0, 0, size, size);
  for (let i = 0; i < 220; i++) {
    const x = rnd() * size;
    const w = 0.5 + rnd() * 2.5;
    const shade = 60 + rnd() * 150;
    ctx.strokeStyle = `rgb(${shade},${shade},${shade})`;
    ctx.lineWidth = w;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    let cx = x;
    for (let y = 0; y < size; y += 8) {
      cx += (rnd() - 0.5) * 3;
      ctx.lineTo(cx, y);
    }
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.NoColorSpace;
  return tex;
}

/** Stone-block coursing for bridge decks, terrace walls and plinths. */
function stoneBump(size = 256): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(size);
  const rnd = mulberry32(21);
  ctx.fillStyle = "#8a8a8a";
  ctx.fillRect(0, 0, size, size);
  const rows = 6;
  const rowH = size / rows;
  for (let r = 0; r < rows; r++) {
    const y = r * rowH;
    const cols = 4 + Math.floor(rnd() * 3);
    const offset = rnd() * (size / cols);
    for (let c = -1; c <= cols; c++) {
      const x = offset + (c * size) / cols;
      const w = size / cols - 3;
      const shade = 110 + rnd() * 70;
      ctx.fillStyle = `rgb(${shade},${shade},${shade})`;
      ctx.fillRect(x + 1.5, y + 1.5, w, rowH - 3);
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.NoColorSpace;
  return tex;
}

/**
 * Coloured stone paving: irregular flagstones with per-stone colour variation
 * and dark mortar joints.
 *
 * WHY THIS EXISTS: the causeway decks previously used a flat grey colour plus a
 * bump map. At any real viewing distance the bump is invisible, so 苏堤 / 白堤
 * rendered as a uniform pale ribbon — which is exactly the "为什么路面是白的"
 * the user reported. A colour map with visible stone joints is what makes the
 * deck read as stone rather than as a painted stripe, and it stays legible at
 * distance because the variation is in the ALBEDO, not just the normals.
 */
function stonePavingMap(size = 512): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(size);
  const rnd = mulberry32(97);

  // Mortar / joint base (dark, slightly warm).
  ctx.fillStyle = "#6e6a62";
  ctx.fillRect(0, 0, size, size);

  const rows = 9;
  const rowH = size / rows;
  for (let r = 0; r < rows; r++) {
    const y = r * rowH;
    // Irregular courses: 3-5 stones per row, offset per row.
    const cols = 3 + Math.floor(rnd() * 3);
    let x = -rnd() * (size / cols);
    for (let c = 0; c <= cols; c++) {
      const w = (size / cols) * (0.72 + rnd() * 0.45);
      // Per-stone tonal variation: light warm grey, as weathered granite slab
      // paths actually look. Kept bright enough to read as stone rather than
      // asphalt after tone mapping darkens the shaded deck.
      const base = 150 + rnd() * 66;
      const warm = rnd() * 14;
      const jitter = (rnd() - 0.5) * 16;
      const cr = Math.max(0, Math.min(255, base + warm + jitter));
      const cg = Math.max(0, Math.min(255, base + warm * 0.6 + jitter * 0.9));
      const cb = Math.max(0, Math.min(255, base * 0.93 + jitter * 0.7));
      ctx.fillStyle = `rgb(${cr | 0},${cg | 0},${cb | 0})`;
      // 2-3 px joint gap.
      ctx.fillRect(x + 2, y + 2, Math.max(2, w - 4), rowH - 4);

      // A little speckle so each stone is not flat.
      const speckles = 6 + Math.floor(rnd() * 10);
      for (let s = 0; s < speckles; s++) {
        const sx = x + 4 + rnd() * Math.max(1, w - 8);
        const sy = y + 4 + rnd() * Math.max(1, rowH - 8);
        const d = (rnd() - 0.5) * 34;
        ctx.fillStyle = `rgba(${Math.max(0, Math.min(255, cr + d)) | 0},${Math.max(0, Math.min(255, cg + d)) | 0},${Math.max(0, Math.min(255, cb + d)) | 0},0.5)`;
        ctx.fillRect(sx, sy, 1 + rnd() * 2.5, 1 + rnd() * 2.5);
      }
      x += w;
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Soft blob shadow used as a cheap contact shadow under trees / props. */
function contactShadowTexture(size = 128): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(size);
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, "rgba(0,0,0,0.42)");
  g.addColorStop(0.55, "rgba(0,0,0,0.20)");
  g.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// ---------------------------------------------------------------------------
// Material library
// ---------------------------------------------------------------------------
/**
 * Photographic leaf textures, loaded once at boot.
 *
 * Module-level because the material objects are created synchronously all over the build,
 * while the textures arrive asynchronously. `preloadLeafTextures()` is awaited during world
 * construction; any `foliage()` call after that picks them up. If the load failed the field
 * stays null and `foliage()` falls back to the procedural texture — a missing asset reduces
 * quality instead of breaking the scene.
 */
let photographicLeaves: LeafMaterialTextures | null = null;

export async function preloadLeafTextures(basePath?: string): Promise<boolean> {
  try {
    photographicLeaves = await loadLeafTextures(basePath);
    return true;
  } catch {
    photographicLeaves = null;
    return false;
  }
}

export class MaterialLibrary {
  private readonly cache = new Map<string, THREE.Material>();

  readonly waterNormal: THREE.CanvasTexture;
  readonly roofBump: THREE.CanvasTexture;
  /** Albedo matching the bump layout, for the 青瓦 and warm tile variants. */
  readonly roofAlbedoCool: THREE.CanvasTexture;
  readonly roofAlbedoWarm: THREE.CanvasTexture;
  readonly barkBump: THREE.CanvasTexture;
  readonly stoneBump: THREE.CanvasTexture;
  readonly stoneMap: THREE.CanvasTexture;
  readonly grassNoise: THREE.CanvasTexture;
  readonly rockNoise: THREE.CanvasTexture;
  readonly contactShadow: THREE.CanvasTexture;

  /**
   * Per-species foliage texture sets, kept so `dispose()` can release them.
   * Each foliage material owns one albedo+normal pair.
   */
  private readonly foliageTextures: FoliageTextures[] = [];
  /** Ground detail maps (basin grass + hillside), tiled in world metres. */
  private readonly groundDetails: GroundDetailTextures[] = [];
  /** Crown-mosaic texture for the distant hill shell. */
  private readonly canopyTextures: CanopyTextures[] = [];

  constructor() {
    // Fine-grain normal-ish detail for the water surface (two layered scales).
    this.waterNormal = noiseTexture(128, [128, 128, 255], 0.22, 3);
    this.waterNormal.repeat.set(60, 60);
    this.roofBump = roofTileBump();
    this.roofAlbedoCool = roofTileAlbedo(new THREE.Color(0x3d4550));
    this.roofAlbedoWarm = roofTileAlbedo(new THREE.Color(0x6d4a33));
    this.barkBump = barkBump();
    this.stoneBump = stoneBump();
    // Flagstone albedo. Repeats are set per-use by the causeway geometry, but a
    // sensible default keeps the shared material usable everywhere.
    this.stoneMap = stonePavingMap();
    this.stoneMap.repeat.set(1, 1);
    this.grassNoise = noiseTexture(128, [128, 128, 128], 0.16, 11);
    this.grassNoise.repeat.set(70, 70);
    this.rockNoise = noiseTexture(128, [128, 128, 128], 0.3, 17);
    this.rockNoise.repeat.set(24, 24);
    this.contactShadow = contactShadowTexture();
  }

  /**
   * Fetch-or-create with a key; guarantees material reuse across the scene.
   *
   * The key doubles as the material's `name`, which is what makes exported GLB
   * material slots identifiable ("dressedStone", "roofTile", ...) instead of
   * anonymous entries in Blender and other glTF tools.
   */
  private get<T extends THREE.Material>(key: string, make: () => T): T {
    const hit = this.cache.get(key);
    if (hit) return hit as T;
    const m = make();
    if (!m.name) m.name = key;
    this.cache.set(key, m);
    return m;
  }

  // --- Terrain & water -----------------------------------------------------
  water(opts: { color: THREE.ColorRepresentation }): THREE.MeshPhysicalMaterial {
    return this.get(`water-${opts.color}`, () =>
      new THREE.MeshPhysicalMaterial({
        color: opts.color,
        roughness: 0.12,
        metalness: 0.0,
        clearcoat: 0.85,
        clearcoatRoughness: 0.14,
        transmission: 0.0,
        reflectivity: 0.62,
        transparent: true,
        opacity: 0.94,
        side: THREE.FrontSide,
      })
    );
  }

  lakebed(): THREE.MeshStandardMaterial {
    return this.get("lakebed", () =>
      new THREE.MeshStandardMaterial({
        color: 0x27382f,
        roughness: 0.95,
        metalness: 0.0,
      })
    );
  }

  /**
   * Ground / grass for the terrain basin.
   *
   * The basin bakes a per-vertex colour describing grass lushness by height and
   * distance from the water (see Terrain.ts), so the base colour here is white
   * and `vertexColors` is on — that way the baked variation is what shows.
   * A subtle bump adds micro-relief up close without affecting distant reads.
   */
  grass(): THREE.MeshStandardMaterial {
    return this.get("grass", () => {
      // Tileable detail albedo: the vertex colours vary at ~400 m, which leaves
      // everything closer than that as flat facets.
      //
      // RETUNED — this is what made close grass read as painted plastic. The 雷峰塔 view
      // showed a flat, evenly lit green lawn for hundreds of metres. Two causes:
      //
      //   * `repeat = 1/12` tiled the detail every 12 m, so past ~30 m the mipmaps had
      //     averaged it to a constant: the texture effectively existed only in the few
      //     metres in front of the camera;
      //   * `contrast 0.32 / grain 0.22` produced an almost pure brightness wobble with no
      //     HUE variation, and real turf shifts between yellow-green and blue-green.
      //
      // The tile is now 26 m, large enough to survive into the mid ground where the eye
      // actually judges the surface.
      const detail = createGroundDetail({ size: 256, seed: 21, contrast: 0.44, grain: 0.3 });
      this.groundDetails.push(detail);
      // The basin's UVs are generated from world XZ in Terrain.ts at 1 unit = 1 m,
      // so this is one tile per 26 m.
      detail.map.repeat.set(1 / 26, 1 / 26);
      detail.bump.repeat.set(1 / 26, 1 / 26);
      const m = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.94,
        metalness: 0.0,
        vertexColors: true,
        map: detail.map,
        bumpMap: detail.bump,
        bumpScale: 0.35,
      });
      // HUE variation across the grass, not just brightness.
      //
      // A grey detail map can only lighten or darken one green. Real turf in a humid
      // Jiangnan park shifts between a cooler blue-green in shade and a warmer
      // yellow-green where the sun dries it. This samples the same tile at an
      // incommensurate scale (2.71x shares no small multiple with 1x) and tints along
      // that axis, so no visible repeat is introduced.
      const nearDetail = createGroundDetail({ size: 256, seed: 87, contrast: 0.5, grain: 0.62 });
      this.groundDetails.push(nearDetail);
      m.onBeforeCompile = (shader) => {
        shader.uniforms.uGrassDetail = { value: detail.map };
        shader.uniforms.uGrassNear = { value: nearDetail.map };
        shader.fragmentShader = shader.fragmentShader
          .replace(
            "#include <common>",
            `#include <common>
            uniform sampler2D uGrassDetail;
            uniform sampler2D uGrassNear;
            // Cheap analytic value noise for the blade layer (no texture, no mipmaps).
            float ghash(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7)))*43758.5453); }
            float gnoise(vec2 p){
              vec2 i=floor(p), f=fract(p);
              vec2 u=f*f*(3.0-2.0*f);
              return mix(mix(ghash(i),ghash(i+vec2(1,0)),u.x),
                         mix(ghash(i+vec2(0,1)),ghash(i+vec2(1,1)),u.x),u.y);
            }`
          )
          .replace(
            "#include <map_fragment>",
            `#include <map_fragment>
            {
              // ---- FAR layer: 26 m hue drift (existing) ----
              vec2 uv2 = vMapUv * 2.71;
              float n = texture2D(uGrassDetail, uv2).r;
              float t = clamp((n - 0.73) * 3.2 * 0.5 + 0.5, 0.0, 1.0);
              vec3 warm = vec3(1.10, 1.06, 0.82);
              vec3 cool = vec3(0.86, 0.98, 1.06);
              diffuseColor.rgb *= mix(vec3(1.0), mix(cool, warm, t), 0.55);

              // ---- NEAR layer: 1.1 m turf clumping ----
              //
              // The 26 m tile above is invisible within a few metres of the camera:
              // standing on the bank you saw a uniform green plane. This second sample is
              // ~1.1 m per tile (vMapUv * 24 on a 26 m base), i.e. individual grass clumps
              // at the scale a person actually sees, and it only affects brightness so it
              // reads as texture on the ground rather than as a colour cast.
              //
              // Mipmaps make this average to 1.0 beyond ~30 m, so the distant view is
              // unchanged and it costs nothing in the regions where it cannot be seen.
              vec2 uvNear = vMapUv * 24.0;
              float g = texture2D(uGrassNear, uvNear).r;
              float clump = smoothstep(0.35, 0.72, g);
              float shade = 0.82 + clump * 0.30;

              // ---- PROCEDURAL BLADE LAYER (no texture, no mipmap fade) ----
              //
              // The two sampled layers above both degrade to a constant with distance
              // because a 256 px tile mips down to its average. That is why the lawn read
              // as flat paint from anything past ~20 m, which is exactly the complaint.
              //
              // This layer is computed analytically per pixel, so it has detail at EVERY
              // distance: three octaves of world-space value noise at 0.9 m / 0.22 m /
              // 0.06 m, which is the scale of grass tufts and blades. It modulates both
              // brightness and, slightly, the green hue (blades catch light differently
              // from the soil between them).
              vec2 w = vMapUv * 26.0;  // back to world metres
              float b1 = gnoise(w * 1.10);
              float b2 = gnoise(w * 4.60 + 13.7);
              float b3 = gnoise(w * 17.0 + 71.3);
              float blades = b1 * 0.5 + b2 * 0.32 + b3 * 0.18;
              // Sharpen: real grass has strong light/dark alternation, not a smooth ramp.
              float lit = smoothstep(0.30, 0.78, blades);
              diffuseColor.rgb *= (0.72 + lit * 0.52);
              // A touch of yellow-green in the lit blades, cooler in the shade between.
              diffuseColor.rgb = mix(
                diffuseColor.rgb * vec3(0.90, 0.97, 1.04),
                diffuseColor.rgb * vec3(1.08, 1.05, 0.80),
                lit
              );
            }`
          );
      };
      m.customProgramCacheKey = () => "grass-hue-detail-v1";
      return m;
    });
  }

  /**
   * Island top surface. Same role as `forestFloor` but with vertex colours so the
   * island reads as woodland/grass mosaic rather than a single flat green plate.
   */
  islandFloor(): THREE.MeshStandardMaterial {
    return this.get("islandFloor", () => {
      const detail = createGroundDetail({ size: 128, seed: 55, contrast: 0.28, grain: 0.18 });
      this.groundDetails.push(detail);
      detail.map.repeat.set(1 / 6, 1 / 6);
      detail.bump.repeat.set(1 / 6, 1 / 6);
      return new THREE.MeshStandardMaterial({
        color: 0xffffff,
        vertexColors: true,
        roughness: 0.95,
        metalness: 0.0,
        map: detail.map,
        bumpMap: detail.bump,
        bumpScale: 0.4,
      });
    });
  }

  forestFloor(): THREE.MeshStandardMaterial {
    return this.get("forestFloor", () =>
      new THREE.MeshStandardMaterial({
        color: 0x3f5230,
        roughness: 0.95,
        metalness: 0.0,
        bumpMap: this.grassNoise,
        bumpScale: 0.25,
      })
    );
  }

  /**
   * Shoreline bank: wet soil and stone where the ground meets the water.
   *
   * Matte and slightly desaturated on purpose — a glossy or bright band here
   * immediately reads as a painted stripe. The bump uses the stone texture at a
   * coarse scale so the bank has some structure at close range without turning
   * into a masonry wall.
   */
  shoreBank(): THREE.MeshStandardMaterial {
    return this.get("shoreBank", () => {
      const m = new THREE.MeshStandardMaterial({
        // White base: the bank's colour comes from its baked vertex colours
        // (grass at the landward edge -> wet stone at the lip -> dark mud under
        // the water), same trick as the terrain basin.
        color: 0xffffff,
        vertexColors: true,
        roughness: 0.95,
        metalness: 0.0,
        bumpMap: this.stoneBump,
        bumpScale: 0.14,
      });

      // ---------------------------------------------------------------------
      // Fine bank detail (P3-1).
      //
      // The shore band is a narrow ribbon (a lip on the waterline plus a short
      // landward leg). Its mesh has position + colour only — NO UVs — so a detail
      // texture cannot be mapped conventionally. Vertex colours carry the broad
      // gradient (grass -> wet stone -> mud), but nothing at the scale of a person,
      // which is why the bank reads as a smooth painted strip in close views.
      //
      // This generates the detail procedurally from the vertex's WORLD position
      // instead, so it tiles in metres along the shore with no UV attribute at all:
      // two octaves of value noise at 1.4 m and 0.45 m, used to darken damp patches
      // and lighten dry gravel. Amplitude is small (+/-7%): it is surface grain, not
      // a pattern.
      // ---------------------------------------------------------------------
      m.onBeforeCompile = (shader) => {
        shader.vertexShader = shader.vertexShader
          .replace(
            "#include <common>",
            `#include <common>
            varying vec3 vBankWorld;`
          )
          .replace(
            "#include <begin_vertex>",
            `#include <begin_vertex>
            vBankWorld = (modelMatrix * vec4(position, 1.0)).xyz;`
          );
        shader.fragmentShader = shader.fragmentShader
          .replace(
            "#include <common>",
            `#include <common>
            varying vec3 vBankWorld;
            float bankHash(vec2 p) {
              return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
            }
            float bankNoise(vec2 p) {
              vec2 i = floor(p), f = fract(p);
              vec2 u = f * f * (3.0 - 2.0 * f);
              return mix(mix(bankHash(i), bankHash(i + vec2(1.0, 0.0)), u.x),
                         mix(bankHash(i + vec2(0.0, 1.0)), bankHash(i + vec2(1.0, 1.0)), u.x),
                         u.y);
            }`
          )
          .replace(
            "#include <color_fragment>",
            `#include <color_fragment>
            {
              // World-space noise, in metres. Two scales so the grain does not read
              // as a single repeat.
              float n1 = bankNoise(vBankWorld.xz * 0.72);
              float n2 = bankNoise(vBankWorld.xz * 2.2);
              float g = (n1 - 0.5) * 0.09 + (n2 - 0.5) * 0.05;
              diffuseColor.rgb *= (1.0 + g);
            }`
          );
      };
      m.customProgramCacheKey = () => "shore-bank-detail-v1";
      return m;
    });
  }

  hillside(): THREE.MeshStandardMaterial {
    return this.get("hillside", () => {
      const detail = createGroundDetail({ size: 256, seed: 77, contrast: 0.22, grain: 0.15 });
      this.groundDetails.push(detail);
      // The distant-hill shell has no UVs of its own worth using, so this map is
      // mainly for the near hillsides (the basin's land, which uses `grass()`).
      detail.map.repeat.set(1 / 18, 1 / 18);
      detail.bump.repeat.set(1 / 18, 1 / 18);
      // Crown mosaic on top of the vertex colours.
      //
      // Vertex colours alone can only carry detail at the shell's ~145 m grid, so
      // the far ridges were a flat olive mass with visible colour-band borders.
      // The canopy map is a MULTIPLIER centred on 1.0 at crown scale, tiled over
      // the shell's world-space UVs: it adds the crown mosaic at 5-20 km without
      // touching the large-scale tone, and its mipmaps average back to 1.0 so the
      // very far view is unchanged.
      const canopy = createCanopyTexture({ size: 512, seed: 37, crowns: 520, contrast: 0.34 });
      this.canopyTextures.push(canopy);
      // Shell UVs are in world metres (see Terrain.ts), so 1 tile = 70 m: crowns
      // come out ~2.5-4 m across, which is real crown size at that scale.
      canopy.map.repeat.set(1 / 70, 1 / 70);
      canopy.bump.repeat.set(1 / 70, 1 / 70);
      const m = new THREE.MeshStandardMaterial({
        // White base + vertex colours: the distant-hills shell bakes a woodland
        // tint per vertex (see Terrain.ts), which is what makes the far ridges
        // read as forest rather than as bare green slopes.
        color: 0xffffff,
        vertexColors: true,
        roughness: 0.96,
        metalness: 0.0,
        map: canopy.map,
        bumpMap: canopy.bump,
        bumpScale: 0.45,
        // DOUBLE SIDED so raycasts from the lake hit it.
        //
        // The shell is a large open surface seen from inside the basin, so its
        // triangles face away from a camera standing on the water. With
        // `FrontSide` the render was fine (the inside was already visible because
        // the geometry winds outward), but a raycast from the lake passed straight
        // through it: picking over a far ridge returned nothing, and the same
        // problem silently affected the label-occlusion test.
        //
        // `DoubleSide` costs nothing extra here (the shell is one draw call and is
        // mostly backface-rejected by the GPU anyway) and makes both rendering and
        // raycasting behave consistently.
        side: THREE.DoubleSide,
      });
      // BREAK THE TILING.
      //
      // A single 512^2 tile repeated over an 18.7 km shell shows an obvious grid
      // at 1-2 km. Two things fix that without a second texture:
      //   1. sample the SAME map twice at incommensurate scales (1x and 2.71x,
      //      which share no small common multiple) and multiply them;
      //   2. rotate the second sample by 37 degrees so its grid axes do not line
      //      up with the first.
      // The product has an effective period ~2.7x longer in each direction, and
      // the rotated axes remove the visible lattice.
      m.onBeforeCompile = (shader) => {
        shader.uniforms.uCanopyMap = { value: canopy.map };
        shader.uniforms.uCanopyRepeat = { value: new THREE.Vector2(1 / 70, 1 / 70) };
        // Height-layered aerial perspective (P3-3).
        //
        // The scene has ONE exponential fog, which is uniform with height. Real
        // aerial perspective is not: haze pools in the valleys and thins with
        // altitude, so a ridge reads crisper than the ground below it at the same
        // distance. That vertical gradient is what gives far hills their sense of
        // depth — a single fog makes every ridge equally washed out.
        //
        // This adds a height-driven tint ONLY to the distant-hills shell, which is
        // the surface that actually spans kilometres. It is applied after the
        // standard fog, so the two compose rather than fight:
        //
        //   low ground  ->  slightly cooler + hazier (toward the horizon colour)
        //   high ground ->  slightly clearer + bluer (reads as further and higher)
        //
        // Amplitude is deliberately small (+/-3.5%): this is a cue, not a filter, and
        // the stage-two brief forbids atmosphere as a cover-up.
        shader.uniforms.uHazeColor = { value: new THREE.Color(0xc3d3e0) };
        shader.fragmentShader = shader.fragmentShader
          .replace(
            "#include <common>",
            `#include <common>
            uniform sampler2D uCanopyMap;
            uniform vec2 uCanopyRepeat;
            uniform vec3 uHazeColor;`
          )
          .replace(
            "#include <map_fragment>",
            `#include <map_fragment>
            {
              // Second, rotated, larger-scale sample multiplied over the first.
              vec2 uv2 = vMapUv * 2.71;
              float cs = cos(0.6458), sn = sin(0.6458); // 37 degrees
              uv2 = vec2(uv2.x * cs - uv2.y * sn, uv2.x * sn + uv2.y * cs);
              vec3 detail = texture2D(uCanopyMap, uv2).rgb;
              diffuseColor.rgb *= mix(vec3(1.0), detail * 2.0, 0.45);
            }`
          )
          .replace(
            "#include <fog_fragment>",
            `#include <fog_fragment>
            {
              // Height-layered haze on top of the uniform fog.
              //
              // NOTE: vWorldPosition does NOT exist here. MeshStandardMaterial only
              // declares it when the material needs world position (transmission, or
              // an explicit worldpos include); using it produced
              // "'vWorldPosition' : undeclared identifier" and the shader failed to
              // compile. vViewPosition is always available on a standard material, so
              // the height is reconstructed from the camera position and the view
              // vector instead.
              vec3 worldPos = cameraPosition + (vec3(-vViewPosition.x,
                                                     -vViewPosition.y,
                                                     -vViewPosition.z));
              float h = worldPos.y;
              // 0 at the waterline, 1 on a 300 m ridge.
              float altT = clamp(h / 300.0, 0.0, 1.0);
              // Valley haze: more of the horizon colour down low.
              float haze = mix(0.055, 0.0, altT);
              gl_FragColor.rgb = mix(gl_FragColor.rgb, uHazeColor, haze);
            }`
          );
      };
      m.customProgramCacheKey = () => "hillside-canopy-haze-v1";
      return m;
    });
  }

  // --- Stone & paving ------------------------------------------------------
  stone(): THREE.MeshStandardMaterial {
    return this.get("stone", () =>
      new THREE.MeshStandardMaterial({
        color: 0x9a978e,
        roughness: 0.88,
        metalness: 0.0,
        bumpMap: this.stoneBump,
        bumpScale: 0.06,
      })
    );
  }

  /** Dressed grey stone for balustrades, bridge arches and plinths. */
  dressedStone(): THREE.MeshStandardMaterial {
    return this.get("dressedStone", () =>
      new THREE.MeshStandardMaterial({
        // Weathered limestone. 0xada99f was bright enough that the terrace base
        // read as white plastic against the green hillside.
        color: 0x968f83,
        roughness: 0.88,
        metalness: 0.0,
        bumpMap: this.stoneBump,
        bumpScale: 0.04,
      })
    );
  }

  /**
   * Causeway deck / path paving.
   *
   * Uses a real flagstone ALBEDO map plus a matching bump. The previous version
   * had only a bump map, which is invisible beyond a few tens of metres, so the
   * causeways rendered as flat pale ribbons. Albedo variation survives distance,
   * which is what makes 苏堤 / 白堤 read as stone paths from the air.
   */
  paving(): THREE.MeshStandardMaterial {
    return this.get("paving", () => {
      const map = this.stoneMap.clone();
      map.needsUpdate = true;
      // The causeway geometry supplies UVs in METRES, so one texture tile per
      // 4 m x 4 m of deck gives flagstones of a believable size (~45 cm each,
      // since the tile holds 9 courses).
      map.repeat.set(0.3, 0.3);
      return new THREE.MeshStandardMaterial({
        color: 0xa8a294,
        map,
        roughness: 0.94,
        metalness: 0.0,
        bumpMap: this.stoneBump,
        bumpScale: 0.03,
      });
    });
  }

  /**
   * Cut-stone revetment for the causeway embankment walls.
   *
   * Separate from `paving()` on purpose: the deck uses flagstones laid flat, the
   * wall uses stone courses. Sharing one map stretched the deck texture down a
   * vertical face and made every causeway look like a brick wall.
   */
  /**
   * Planted verge along the causeways (花坛 / grass strip between the walkway
   * and the revetment). Slightly darker and more saturated than the general
   * grass so the causeway reads as a planted embankment rather than a road.
   */
  causewayVerge(): THREE.MeshStandardMaterial {
    return this.get("causewayVerge", () => {
      const detail = createGroundDetail({ size: 128, seed: 91, contrast: 0.3, grain: 0.2 });
      this.groundDetails.push(detail);
      // one tile per 1.2 m: grass-scale detail on a planted strip
      detail.map.repeat.set(1 / 1.2, 1 / 1.2);
      detail.bump.repeat.set(1 / 1.2, 1 / 1.2);
      return new THREE.MeshStandardMaterial({
        // White base: the tone comes from baked vertex colours (lush turf,
        // warmer dry patches, damp edge by the revetment).
        color: 0xffffff,
        vertexColors: true,
        roughness: 0.96,
        metalness: 0.0,
        map: detail.map,
        bumpMap: detail.bump,
        bumpScale: 0.35,
      });
    });
  }

  revetment(): THREE.MeshStandardMaterial {
    return this.get("revetment", () => {
      const map = this.stoneMap.clone();
      map.needsUpdate = true;
      // Wall UVs are metres (face length, arc length), so this is one texture
      // tile per 1.6 m — stone courses around 18 cm, blocks around 30 cm.
      map.repeat.set(0.62, 0.62);
      return new THREE.MeshStandardMaterial({
        color: 0x9b9384,
        map,
        roughness: 0.93,
        metalness: 0.0,
        bumpMap: this.stoneBump,
        bumpScale: 0.05,
      });
    });
  }

  rock(): THREE.MeshStandardMaterial {
    return this.get("rock", () =>
      new THREE.MeshStandardMaterial({
        // Weathered bank stone: warm grey-brown, matte. Deliberately NOT green
        // so shoreline boulders never read as vegetation.
        color: 0x8d887c,
        roughness: 0.95,
        metalness: 0.0,
        bumpMap: this.rockNoise,
        bumpScale: 0.35,
      })
    );
  }

  // --- Timber & building ---------------------------------------------------
  timber(dark = false): THREE.MeshStandardMaterial {
    return this.get(`timber-${dark}`, () =>
      new THREE.MeshStandardMaterial({
        color: dark ? 0x6b2f24 : 0x8a4a34,
        roughness: 0.82,
        metalness: 0.0,
        bumpMap: this.barkBump,
        bumpScale: 0.5,
      })
    );
  }

  /**
   * Deep red lacquer used on columns and beams (Chinese timber-frame).
   * Physical material because the lacquer has a genuine clear-coat sheen.
   */
  lacquer(): THREE.MeshPhysicalMaterial {
    return this.get("lacquer", () =>
      new THREE.MeshPhysicalMaterial({
        // Deep oxblood rather than a bright vermilion: at 1-2 km the pagoda was
        // reading as a flat saturated red block, because this was the only colour
        // with any saturation on the whole tower. Chinese lacquer on structural
        // timber is darker and browner than the red used on small fittings.
        color: 0x6e2a20,
        roughness: 0.62,
        metalness: 0.0,
        clearcoat: 0.35,
        clearcoatRoughness: 0.28,
      })
    );
  }

  /** Dark grey/blue glazed roof tiles. */
  roofTile(): THREE.MeshStandardMaterial {
    return this.get("roofTile", () => {
      // white base: the tone now comes from the tile albedo map (see `roofTileAlbedo`).
      const m = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: this.roofAlbedoCool,
        roughness: 0.68,
        metalness: 0.06,
        bumpMap: this.roofBump,
        bumpScale: 0.14,
        side: THREE.DoubleSide,
      });
      this.applyRoofScale(m);
      return m;
    });
  }

  /**
   * Give the roof maps a physical tile size.
   *
   * The pagoda roof geometry has no UVs authored for a texture, so three would wrap 0..1
   * per face and squeeze all ten tile rows onto a single eave. 2.2 m per map tile is close
   * to how a 青瓦 course reads at the distance these roofs are viewed from.
   */
  private applyRoofScale(m: THREE.MeshStandardMaterial): void {
    for (const t of [m.map, m.bumpMap]) {
      if (!t) continue;
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.repeat.set(1 / 2.2, 1 / 2.2);
    }
  }

  /** Warm ochre tile used on some pavilion roofs. */
  roofTileWarm(): THREE.MeshStandardMaterial {
    return this.get("roofTileWarm", () => {
      const m = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: this.roofAlbedoWarm,
        roughness: 0.7,
        metalness: 0.05,
        bumpMap: this.roofBump,
        bumpScale: 0.14,
        side: THREE.DoubleSide,
      });
      this.applyRoofScale(m);
      return m;
    });
  }

  /** Golden/bronze finial and decorative metal. */
  /**
   * Paper membrane over a lantern aperture (三潭印月 孔口蒙纸).
   *
   * The real lanterns are stone spheres with five circular openings; on the
   * mid-autumn night a candle is lit inside and each aperture is covered with
   * thin paper, so the opening glows warm from within instead of showing a dark
   * hole. This material is that paper: a pale, slightly translucent disc with an
   * emissive core, driven by the night-mode uniform below.
   */
  lanternPaper(): THREE.MeshStandardMaterial {
    return this.get("lanternPaper", () => {
      const m = new THREE.MeshStandardMaterial({
        color: 0xe8dcc0,
        roughness: 0.95,
        metalness: 0.0,
        // Warm candle colour. The intensity is animated per atmosphere preset
        // (0 by day, full at night) through `setLanternGlow`.
        emissive: new THREE.Color(0xffb057),
        emissiveIntensity: 0,
        side: THREE.DoubleSide,
      });
      m.name = "lanternPaper";

      // THIN-MEMBRANE TRANSMISSION (edge glow).
      //
      // A flat `emissive` term makes the paper uniformly bright, which reads as a
      // painted disc. Real paper over a lantern aperture is THIN, so light
      // scattered inside the sheet escapes most easily near the rim where the
      // optical path to the edge is shortest — the aperture has a bright ring and a
      // slightly deeper centre.
      //
      // Approximated with two physically-motivated factors, both cheap:
      //   1. `1 - |N·V|`  — the paper is seen edge-on near the aperture rim, so the
      //      effective path length through the sheet grows and more light escapes;
      //   2. a radial term from the disc's own UV (CircleGeometry maps to a centred
      //      unit disc), lifting the outer 25% of the radius.
      m.onBeforeCompile = (shader) => {
        shader.uniforms.uPaperRadius = { value: 0.135 };
        shader.fragmentShader = shader.fragmentShader
          .replace("#include <common>", "#include <common>\nuniform float uPaperRadius;")
          .replace(
          "#include <emissivemap_fragment>",
          `#include <emissivemap_fragment>
          {
            vec3 vDir = normalize(vViewPosition);
            // 'normal' here is view-space and already flipped for back faces.
            float grazing = 1.0 - abs(dot(normalize(normal), vDir));
            // RADIAL RIM TERM WITHOUT UVs.
            //
            // Neither 'vMapUv' nor 'vUv' is declared for a material that has no
            // map (three r155+ prunes those varyings), which made two shader
            // compile errors. Rather than depend on a UV channel, the rim is
            // derived from the FRAGMENT'S VIEW-SPACE POSITION: the apertures are
            // small discs centred on their own local origin, so |vViewPosition.xz|
            // relative to the disc radius gives the normalised radius directly.
            float fragR = length(vViewPosition.xz);
            float rim = smoothstep(uPaperRadius * 0.55, uPaperRadius, fragR);
            float boost = 0.45 + 0.55 * grazing + 0.75 * rim;
            totalEmissiveRadiance *= boost;
          }`
        );
      };
      m.customProgramCacheKey = () => "lantern-paper-v1";
      return m;
    });
  }

  /**
   * Set the emissive strength of the lantern paper (0 = unlit daytime paper,
   * ~2.2 = a candle behind it at night).
   */
  setLanternGlow(intensity: number): void {
    const m = this.lanternPaper();
    m.emissiveIntensity = intensity;
  }

  bronze(): THREE.MeshStandardMaterial {
    return this.get("bronze", () =>
      new THREE.MeshStandardMaterial({
        color: 0xb08d3f,
        roughness: 0.36,
        metalness: 0.85,
      })
    );
  }

  whitePlaster(): THREE.MeshStandardMaterial {
    return this.get("whitePlaster", () =>
      new THREE.MeshStandardMaterial({
        // Warm lime wash, NOT near-white. 0xe6e0d4 rendered as blank white panels
        // in full sun and destroyed the storey articulation.
        color: 0xcfc6b4,
        roughness: 0.9,
        metalness: 0.0,
      })
    );
  }

  darkBrick(): THREE.MeshStandardMaterial {
    return this.get("darkBrick", () =>
      new THREE.MeshStandardMaterial({
        color: 0x6f6a60,
        roughness: 0.9,
        metalness: 0.0,
        bumpMap: this.stoneBump,
        bumpScale: 0.08,
      })
    );
  }

  // --- Vegetation ----------------------------------------------------------
  /**
   * Foliage / bark material for the instanced vegetation.
   *
   * `vertexColors` is enabled because the vegetation geometry bakes its own
   * per-vertex base colour (green canopy, brown trunk). That is what allows a
   * whole tree to be ONE instanced draw instead of a foliage mesh plus a
   * duplicate bark mesh over the same triangles.
   */
  /**
   * Foliage material for instanced vegetation.
   *
   * `vertexColors` carries the baked per-vertex base colour (green canopy,
   * brown trunk) PLUS the shading gradient, which together give each tree
   * internal tonal variation from a single draw call.
   *
   * `DoubleSide` is required because the leaf cards are single-sided planes, but
   * it makes the back faces lit by a flipped normal, which reads as flat and
   * waxy. The fragment shader is patched below to darken back-facing fragments,
   * which is what real foliage looks like (the underside of a canopy is in
   * shadow) and it restores depth to the tree silhouettes.
   */
  /**
   * Foliage material for instanced vegetation.
   *
   * This is where real trees differ from "painted models": the canopy is
   * mostly GAPS. A leaf-cluster texture with a real alpha mask gives:
   *   * a ragged, see-through silhouette (sky visible through the crown)
   *   * internal depth from layered leaves in the albedo
   *   * micro relief from a normal map derived from the same leaf layout
   *
   * `alphaTest` is used rather than full transparency: it keeps the foliage in
   * the opaque queue, which avoids sorting artefacts across thousands of
   * instances and still produces hard-edged leaf cut-outs.
   *
   * `alphaToCoverage` (MSAA) further softens the cut-out edges where supported.
   */
  foliage(color: THREE.ColorRepresentation, key: string): THREE.MeshStandardMaterial {
    return this.get(`foliage-${key}`, () => {
      // PREFER THE PHOTOGRAPHIC LEAF SET WHEN IT LOADED.
      //
      // See LeafTextures.ts for provenance (ambientCG LeafSet001, CC0). The atlas is six
      // real photographed elm leaves with veins and serrated edges plus a matching opacity
      // mask, so the canopy silhouette is genuinely ragged rather than a stamped polygon.
      // Per-species variation comes from the material COLOUR (as before), so willow, peach
      // and broadleaf still differ without one texture per species.
      if (photographicLeaves) {
        const t = photographicLeaves;
        // One atlas tile holds six leaves; sample it several times across a crown so an
        // individual leaf ends up a few centimetres across on screen, not metres.
        setLeafTiling(t, key === "willow" ? 3.0 : 2.4);
        const pm = new THREE.MeshStandardMaterial({
          color,
          map: t.map,
          normalMap: t.normalMap,
          normalScale: new THREE.Vector2(0.9, 0.9),
          // The opacity mask is a black-field/white-leaf image; as an alphaMap its RED
          // channel gates coverage, and alphaTest discards the black background.
          alphaMap: t.alphaMap,
          alphaTest: 0.28,
          roughnessMap: t.roughnessMap,
          roughness: 1.0,
          metalness: 0.0,
          side: THREE.DoubleSide,
          vertexColors: true,
          envMapIntensity: 0.5,
        });
        pm.name = `veg-${key}`;
        pm.onBeforeCompile = (shader) => {
          // Same back-face darkening the procedural path uses: the underside of a canopy
          // gets far less sky light, and without this the interior reads flat.
          shader.fragmentShader = shader.fragmentShader.replace(
            "#include <dithering_fragment>",
            `#include <dithering_fragment>
            {
              if (!gl_FrontFacing) {
                gl_FragColor.rgb *= 0.72;
              }
            }`
          );
        };
        return pm;
      }

      // ---- fallback: procedural atlas (used only if the asset failed to load) ----
      const tex = createFoliageTexture({
        size: 512,
        seed: 101 + (key.length * 37) % 997,
        // IMPORTANT: the albedo is authored LIGHT (near-white greens) because it
        // is multiplied by the material colour. Baking a dark green here and
        // then multiplying by a dark green tint produced near-black foliage.
        hue: { r: 232, g: 240, b: 214 },
        // Dense canopy: sparse leaves would be cut away by alphaTest and the
        // tree would vanish. A real crown seen from outside is mostly leaf.
        // With a properly tileable atlas the UVs no longer need to be clamped
        // into a safe window, so the leaves can be finer and the canopy can be
        // tiled at several scales. Fewer, smaller leaves also read better up
        // close than a few huge ones.
        leafCount: 900,
        coverage: 0.88,
        leafScale: 22,
      });
      this.foliageTextures.push(tex);

      const m = new THREE.MeshStandardMaterial({
        color,
        map: tex.map,
        normalMap: tex.normalMap,
        normalScale: new THREE.Vector2(0.7, 0.7),
        // Cut out only the genuinely empty gaps. A high threshold here deletes
        // the canopy (it was 0.42 in an earlier attempt and the trees vanished).
        alphaTest: 0.18,
        roughness: 0.66,
        metalness: 0.0,
        side: THREE.DoubleSide,
        vertexColors: true,
        envMapIntensity: 0.5,
      });
      m.name = key;
      m.onBeforeCompile = (shader) => {
        shader.fragmentShader = shader.fragmentShader.replace(
          "#include <dithering_fragment>",
          `#include <dithering_fragment>
          {
            // Darken back-facing fragments: the interior/underside of a canopy
            // receives far less sky light than the outside.
            // 0.52 was too aggressive: on card-based canopies roughly half the
            // visible leaf area is back-facing, so the crown read as black.
            if (!gl_FrontFacing) {
              gl_FragColor.rgb *= 0.78;
            }
          }`
        );
      };
      return m;
    });
  }

  bark(): THREE.MeshStandardMaterial {
    return this.get("bark", () => {
      const m = new THREE.MeshStandardMaterial({
        color: 0x53493f,
        roughness: 0.95,
        metalness: 0.0,
        vertexColors: true,
      });
      m.name = "bark";
      return m;
    });
  }

  willowBark(): THREE.MeshStandardMaterial {
    return this.get("willowBark", () => {
      const m = new THREE.MeshStandardMaterial({
        color: 0x5b5148,
        roughness: 0.94,
        metalness: 0.0,
        vertexColors: true,
      });
      m.name = "willowBark";
      return m;
    });
  }

  /** Lily pads / lotus leaves on the water surface. */
  lotusLeaf(): THREE.MeshStandardMaterial {
    return this.get("lotusLeaf", () =>
      new THREE.MeshStandardMaterial({
        color: 0x486b34,
        roughness: 0.62,
        metalness: 0.0,
        side: THREE.DoubleSide,
      })
    );
  }

  lotusFlower(): THREE.MeshStandardMaterial {
    return this.get("lotusFlower", () =>
      new THREE.MeshStandardMaterial({
        color: 0xe8a7b8,
        roughness: 0.66,
        metalness: 0.0,
        side: THREE.DoubleSide,
      })
    );
  }

  /** Transparent material for the "ghost" highlight on a selected POI. */
  selectionHalo(): THREE.MeshBasicMaterial {
    return this.get("selectionHalo", () =>
      new THREE.MeshBasicMaterial({
        color: 0xffd88a,
        transparent: true,
        opacity: 0.32,
        depthWrite: false,
        side: THREE.DoubleSide,
      })
    );
  }

  /** Flat shadow-decal texture (transparent PNG-like radial gradient). */
  shadowDecal(): THREE.MeshBasicMaterial {
    return this.get("shadowDecal", () =>
      new THREE.MeshBasicMaterial({
        map: this.contactShadow,
        transparent: true,
        depthWrite: false,
        opacity: 0.75,
      })
    );
  }

  /** Dispose every cached material and generated texture. */
  dispose(): void {
    for (const m of this.cache.values()) m.dispose();
    this.cache.clear();
    for (const ft of this.foliageTextures) ft.dispose();
    this.foliageTextures.length = 0;
    for (const t of [
      this.waterNormal,
      this.roofBump,
      this.barkBump,
      this.stoneBump,
      this.stoneMap,
      this.grassNoise,
      this.rockNoise,
      this.contactShadow,
    ]) {
      t.dispose();
    }
  }
}
