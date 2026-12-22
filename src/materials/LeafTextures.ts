/**
 * Photographic leaf material.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * Every foliage texture in this project up to now was painted procedurally: a canvas
 * with stylised leaf shapes drawn on it. They were adequate at distance but had no real
 * detail — no leaf veins, no serrated edges, no blotchy weathering — so up close a crown
 * still read as a painted surface.
 *
 * This module loads a REAL scanned leaf set instead: a CC0 photographic material from
 * ambientCG ("LeafSet001"), which ships colour, normal, roughness and — crucially — an
 * opacity mask with six individually photographed elm leaves on a black field. Those are
 * actual leaves with actual veins, and the opacity mask gives a genuinely ragged cut-out
 * silhouette rather than a stamped polygon.
 *
 * Asset provenance (CC0 / public domain, no attribution required, but recorded for honesty):
 *   ambientCG — LeafSet001 — https://ambientcg.com/view?id=LeafSet001
 *   Files used: Color, NormalGL, Opacity, Roughness (1K JPG), copied into public/textures/foliage.
 *
 * The textures are loaded ONCE and shared by every species; per-species tinting happens
 * through the material colour, exactly as the procedural version did, so autumn/species
 * variation still works without a texture per tree type.
 */
import * as THREE from "three";

export interface LeafMaterialTextures {
  map: THREE.Texture;
  normalMap: THREE.Texture;
  alphaMap: THREE.Texture;
  roughnessMap: THREE.Texture;
}

/**
 * Load the photographic leaf set.
 *
 * Returns a promise so the caller can await it during the (already asynchronous) world
 * build. If any file fails to load the caller falls back to the procedural texture, so a
 * missing asset degrades quality rather than breaking the scene.
 */
export async function loadLeafTextures(
  // Leading "./" is required for GitHub Pages project sites, which serve the app from a
  // SUBDIRECTORY (username.github.io/repo/). A bare "textures/..." resolves relative to the
  // document, which happens to work, but "." makes the intent explicit and survives any
  // future route.
  basePath = "./textures/foliage"
): Promise<LeafMaterialTextures> {
  const loader = new THREE.TextureLoader();

  const load = (file: string, colorSpace: THREE.ColorSpace): Promise<THREE.Texture> =>
    new Promise((resolve, reject) => {
      loader.load(
        `${basePath}/${file}`,
        (tex) => {
          tex.wrapS = THREE.RepeatWrapping;
          tex.wrapT = THREE.RepeatWrapping;
          tex.colorSpace = colorSpace;
          // Foliage is viewed at grazing angles and from both sides, so anisotropic
          // filtering matters more than usual for keeping the venation readable.
          tex.anisotropy = 8;
          resolve(tex);
        },
        undefined,
        () => reject(new Error(`failed to load ${file}`))
      );
    });

  const [map, normalMap, alphaMap, roughnessMap] = await Promise.all([
    load("leaf-color.jpg", THREE.SRGBColorSpace),
    load("leaf-normal.jpg", THREE.NoColorSpace),
    load("leaf-opacity.jpg", THREE.NoColorSpace),
    load("leaf-roughness.jpg", THREE.NoColorSpace),
  ]);

  const maps = { map, normalMap, alphaMap, roughnessMap };
  clusterLeaves(maps);
  return maps;
}

/** Layer shifted scans once at load time. All four maps use the same leaf
 * selection so veins, roughness and cutout edges stay registered. */
function clusterLeaves(maps: LeafMaterialTextures): void {
  const canvas = document.createElement("canvas");
  const { width, height } = maps.alphaMap.image as HTMLImageElement;
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return;

  const read = (texture: THREE.Texture) => {
    ctx.drawImage(texture.image as HTMLImageElement, 0, 0);
    return ctx.getImageData(0, 0, width, height);
  };
  const opacity = read(maps.alphaMap).data;
  const indices = new Uint32Array(width * height);
  const offsets = [[0, 0], [0.31, 0.57], [0.73, 0.23], [0.49, 0.84]]
    .map(([u, v]) => [Math.round(u * width), Math.round(v * height)]);
  for (const [dx, dy] of offsets) {
    for (let y = 0; y < height; y++) {
      const row = ((y + dy) % height) * width;
      for (let x = 0; x < width; x++) {
        const dst = y * width + x;
        const src = row + (x + dx) % width;
        if (opacity[src * 4] > opacity[indices[dst] * 4] || (dx === 0 && dy === 0)) {
          indices[dst] = src;
        }
      }
    }
  }
  for (const texture of Object.values(maps)) {
    const pixels = new Uint32Array(read(texture).data.buffer);
    const output = ctx.createImageData(width, height);
    const packed = new Uint32Array(output.data.buffer);
    for (let i = 0; i < packed.length; i++) packed[i] = pixels[indices[i]];
    const tile = canvas.cloneNode() as HTMLCanvasElement;
    tile.getContext("2d")!.putImageData(output, 0, 0);
    texture.image = tile;
    texture.repeat.setScalar(1.35);
    texture.needsUpdate = true;
  }
}
