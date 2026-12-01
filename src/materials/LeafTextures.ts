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

  return { map, normalMap, alphaMap, roughnessMap };
}

/**
 * Apply UV tiling to a leaf texture set.
 *
 * The leaf set is six leaves in a 1K tile. At one tile per canopy that would be six
 * gigantic leaves, so the canopy shader samples it many times across a crown; these
 * repeats control the apparent leaf size. Called by the material when a species needs a
 * different scale (a willow's small leaves vs a broadleaf's larger ones).
 */
export function setLeafTiling(t: LeafMaterialTextures, repeat: number): void {
  for (const tex of [t.map, t.normalMap, t.alphaMap, t.roughnessMap]) {
    tex.repeat.set(repeat, repeat);
  }
}
