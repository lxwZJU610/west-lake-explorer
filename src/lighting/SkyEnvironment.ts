/**
 * Sky environment map.
 *
 * Why this exists
 * ---------------
 * A physically-based water surface is almost entirely *reflection*: with no
 * environment map, `MeshPhysicalMaterial` has nothing to reflect and the lake
 * renders near-black no matter how the colours are tuned.
 *
 * Rendering the real sky gradient scene into a PMREM cube map gives the water
 * (and every other reflective surface) a correct, energy-consistent
 * environment. It also makes `scene.environment` available for subtle ambient
 * specular on stone and lacquer.
 *
 * The map is small (256 px source) and generated once per atmosphere preset —
 * effectively free — and it removes the need for any hand-written fake
 * reflection term in the water shader.
 */
import * as THREE from "three";

export interface EnvMapResult {
  texture: THREE.Texture;
  dispose: () => void;
}

/** Vertical sky gradient rendered into a scene for PMREM capture. */
function skyScene(zenith: THREE.Color, horizon: THREE.Color, sunDir: THREE.Vector3): THREE.Scene {
  const scene = new THREE.Scene();

  const geo = new THREE.SphereGeometry(100, 32, 20);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      uZenith: { value: zenith.clone() },
      uHorizon: { value: horizon.clone() },
      uSun: { value: sunDir.clone().normalize() },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uZenith;
      uniform vec3 uHorizon;
      uniform vec3 uSun;
      varying vec3 vDir;
      void main() {
        float h = clamp(vDir.y, 0.0, 1.0);
        // Same curve as the visible sky dome so water and sky agree.
        float t = pow(h, 0.55);
        vec3 col = mix(uHorizon, uZenith, t);

        // Ground hemisphere: a muted, slightly warm bounce so the lower half
        // of the reflection is not pure black.
        if (vDir.y < 0.0) {
          float g = clamp(-vDir.y, 0.0, 1.0);
          vec3 ground = mix(uHorizon * 0.75, vec3(0.16, 0.17, 0.14), pow(g, 0.5));
          col = ground;
        }

        // A soft sun disc gives the water a broad specular highlight.
        float sd = max(dot(normalize(vDir), normalize(uSun)), 0.0);
        col += vec3(1.0, 0.94, 0.82) * pow(sd, 420.0) * 6.0;
        col += vec3(1.0, 0.9, 0.75) * pow(sd, 24.0) * 0.16;

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });

  scene.add(new THREE.Mesh(geo, mat));
  return scene;
}

/**
 * Build a PMREM environment map from a sky gradient.
 * Returns the texture plus a disposer that releases the temporary resources.
 */
export function buildSkyEnvironment(
  renderer: THREE.WebGLRenderer,
  zenith: number,
  horizon: number,
  sunDirection: THREE.Vector3
): EnvMapResult {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();

  const scene = skyScene(new THREE.Color(zenith), new THREE.Color(horizon), sunDirection);
  const target = pmrem.fromScene(scene, 0, 0.1, 1000);

  // The source scene and the generator are no longer needed once the cube
  // render target exists; the render target itself is owned by the caller.
  const disposeScene = () => {
    scene.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      const mat = m.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
      else mat?.dispose();
    });
  };
  disposeScene();
  pmrem.dispose();

  return {
    texture: target.texture,
    dispose: () => target.dispose(),
  };
}
