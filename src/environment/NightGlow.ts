/**
 * Night landmark lighting: a modest glow on the major buildings after dark.
 *
 * Phase four, section 三.2: "必要时加入合理的夜间景观灯光，但不要让所有建筑、树木和湖面都像霓虹灯
 * 一样发光".
 *
 * The narrow interpretation matters. Real West Lake at night lights a HANDFUL of structures
 * — the two pagodas are floodlit, the pavilions carry lanterns — while everything else goes
 * dark. So this module:
 *   * only touches the lacquer/timber of the two pagodas,
 *   * ramps in over the same night factor the sky uses, so lamps do not appear before dusk,
 *   * stays subtle (emissive intensity well under 1) so it reads as floodlighting, not as a
 *     light bulb.
 *
 * Implementation is pure material state — `emissive` / `emissiveIntensity` — so there is no
 * extra draw call, no light object, and nothing to allocate per frame.
 */
import * as THREE from "three";

interface LitEntry {
  material: THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial;
  /** Emissive colour when fully lit. */
  glow: THREE.Color;
  /** Maximum emissive intensity at full night. */
  maxIntensity: number;
}

export interface NightGlowResult {
  /** Register a material that should glow at night. */
  register: (
    material: THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial,
    glowHex: number,
    maxIntensity: number
  ) => void;
  /** Apply a night factor 0..1. Idempotent. */
  setNight: (night: number) => void;
  dispose: () => void;
}

export function createNightGlow(): NightGlowResult {
  const entries: LitEntry[] = [];
  let current = -1;

  return {
    register: (material, glowHex, maxIntensity) => {
      // ONE material, ONE entry. Any material in this list must not be shared with
      // something that should stay dark, so registration is deliberate and checked.
      if (entries.some((e) => e.material === material)) return;
      entries.push({
        material,
        glow: new THREE.Color(glowHex),
        maxIntensity,
      });
    },
    setNight: (night) => {
      const n = Math.min(1, Math.max(0, night));
      if (Math.abs(n - current) < 0.01) return;
      current = n;
      // Lamps fade in only past the point where the sky is genuinely dark (0.45..0.95),
      // so a golden-hour sky never has lit windows.
      const t = Math.max(0, (n - 0.45) / 0.5);
      const ramp = Math.min(1, t) * Math.min(1, t);
      for (const e of entries) {
        e.material.emissive.copy(e.glow);
        e.material.emissiveIntensity = ramp * e.maxIntensity;
      }
    },
    dispose: () => {
      for (const e of entries) {
        e.material.emissive.setHex(0x000000);
        e.material.emissiveIntensity = 0;
      }
      entries.length = 0;
    },
  };
}
