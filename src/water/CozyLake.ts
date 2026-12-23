import * as T from "three";
import { Water, tiers, presets } from "cozywater";
import type { EnvironmentFrame } from "../environment/EnvironmentController";
import type { QualityTier } from "../core/types";
import type { SceneManager } from "../scene/SceneManager";
import { cozyBounds } from "./cozyBounds";
import baked from "./west-lake.cwb?url";

import { extendGrid, trimGrid } from "./cozyGrid";

export async function buildCozyLake(manager: SceneManager, camera: T.PerspectiveCamera,
  tier: QualityTier) {
  const {scene, renderer} = manager;
  // Opt-in optical calibration. Leave wave forcing and native lake defaults intact.
  const tinted = new URLSearchParams(location.search).get("tint") === "west";
  const lake = new Water({
    renderer, scene, camera, bounds: cozyBounds, level: 0,
    preset: tinted ? {
      ...presets.lake,
      shallow: "#648974",
      deep: "#315d50",
      absorb: 1.12,
      mirrorBoost: 0.18,
      reflection: 0.88,
    } : "lake",
    quality: {...tiers[tier], density: 1, foamMap: 0},
    shore: {source: {baked}}, wake: false, reflection: false,
  });
  const mesh = lake.mesh;
  mesh.visible = false;
  try {
    await lake.ready;
    mesh.name = "CozyLake";
    mesh.userData.tint = tinted ? "west" : "native";
    mesh.material.defaultDepth = 0;
    mesh.userData.radius = extendGrid(mesh.geometry, camera.far * 1.05);
  } catch (error) {
    lake.dispose();
    throw error;
  }
  mesh.visible = true;
  const sunDir = new T.Vector3(0,1,0);
  const skyZenith = new T.Color(), skyHorizon = new T.Color(), fogColor = new T.Color();
  const {calm, reflection} = lake.look;
  let last = -1, chop = 0;
  return {
    mesh,
    setEnvironment(f: EnvironmentFrame) {
      skyZenith.setHex(f.zenith);
      skyHorizon.setHex(f.horizon);
      fogColor.setHex(f.fogColor);
      lake.setEnvironment({sunDir,skyZenith,skyHorizon,fogColor,fogDensity:f.fogDensity});
      chop = f.waterChop;
      lake.look.calm = Math.max(0,calm-chop*0.6);
      lake.look.reflection = reflection*f.reflectionFactor;
    },
    setSunDirection(dir: T.Vector3) { sunDir.copy(dir); },
    update(seconds: number) {
      const dt = last < 0 ? 0 : T.MathUtils.clamp(seconds-last,0,0.1);
      last = seconds;
      lake.update(dt);
      trimGrid(mesh.geometry, camera.position.x, camera.position.z);
    },
    // The facade clears tRefl in update(). Bind the host's only mirror afterwards.
    setReflection(texture: T.Texture|null, matrix: T.Matrix4, strength: number) {
      mesh.material.setReflection(strength>0 ? texture : null,matrix);
    },
    // Never expose the upstream open-ocean fallback outside the finite map.
    modelDepthAt(x: number, z: number) {
      const { x0, z0, sizeX, sizeZ } = cozyBounds;
      return x >= x0 && x < x0 + sizeX && z >= z0 && z < z0 + sizeZ ? lake.depthAt(x,z) : 0;
    },
    diagnostics() { return {chop, calm:lake.look.calm, reflectionScale:lake.look.reflection}; },
    dispose() {
      lake.dispose();
    }
  };
}
