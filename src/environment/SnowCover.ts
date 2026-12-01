/**
 * Snow cover: accumulate white on horizontal surfaces without touching geometry.
 *
 * Phase four, section 四.1: "允许在适当的天气条件下让树木、岸边和屋顶逐渐积雪，但不要让湖水
 * 整体变成白色". Section 七 forbids per-frame material creation.
 *
 * Approach: the scene already holds a fixed set of materials. Snow is applied by
 * remembering each material's original colour ONCE, then lerping toward a cold white by
 * the weather's `snowCover` value. That is a handful of `Color.lerpColors` calls per
 * weather change — nothing per frame, no new materials, no shaders to maintain.
 *
 * The lake is deliberately EXCLUDED: the brief says the water must not turn white, so the
 * water material is never registered here.
 */
import * as THREE from "three";

interface SnowEntry {
  material: THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial;
  /** Original colour, captured at registration. */
  base: THREE.Color;
  /** How strongly this surface collects snow. Roofs and open ground catch more than
   *  vertical trunk surfaces. */
  factor: number;
}

export interface SnowCoverResult {
  /** Register a material that should collect snow. */
  register: (
    material: THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial,
    factor?: number
  ) => void;
  /** Apply a 0..1 coverage. Idempotent. */
  setCoverage: (coverage: number) => void;
  /** Current coverage. */
  coverage(): number;
  dispose: () => void;
}

/** Cold white, slightly blue: snow in daylight is not pure #fff. */
const SNOW_COLOR = new THREE.Color(0xdce8f2);

export function createSnowCover(): SnowCoverResult {
  const entries: SnowEntry[] = [];
  let current = -1;
  const scratch = new THREE.Color();

  return {
    register: (material, factor = 1) => {
      // Guard against double registration, which would capture an already-snowed colour as
      // the base and make the snow permanent.
      if (entries.some((e) => e.material === material)) return;
      entries.push({ material, base: material.color.clone(), factor });
    },
    setCoverage: (coverage) => {
      const c = Math.min(1, Math.max(0, coverage));
      if (Math.abs(c - current) < 0.004) return; // no visible change; skip the work
      current = c;
      for (const e of entries) {
        // Snow only lightens: mixing toward white at strength `c * factor`.
        scratch.copy(e.base).lerp(SNOW_COLOR, c * e.factor);
        e.material.color.copy(scratch);
      }
    },
    coverage: () => (current < 0 ? 0 : current),
    dispose: () => {
      // Restore original colours so a disposed scene is not left white.
      for (const e of entries) e.material.color.copy(e.base);
      entries.length = 0;
    },
  };
}
