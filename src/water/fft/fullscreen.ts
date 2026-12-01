/**
 * Fullscreen pass helpers.
 *
 * Ported from Ultra-Water (MIT, https://github.com/Humpalumps/Ultra-Water) so the FFT water
 * simulator can drive its passes. Kept minimal: one big triangle, one RawShaderMaterial
 * factory, one quad wrapper.
 */
import * as THREE from "three";

// One oversized triangle covers the viewport with no diagonal seam.
const geometry = new THREE.BufferGeometry();
geometry.setAttribute(
  "position",
  new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3)
);
const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

export const FULLSCREEN_VERT = /* glsl */ `
in vec3 position;
out vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

export function rawPass(
  fragmentShader: string,
  uniforms: Record<string, THREE.IUniform> = {},
  extra: Record<string, unknown> = {}
): THREE.RawShaderMaterial {
  return new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: FULLSCREEN_VERT,
    fragmentShader,
    uniforms,
    depthTest: false,
    depthWrite: false,
    ...extra,
  });
}

export class FullscreenQuad {
  private readonly mesh: THREE.Mesh;

  constructor(material: THREE.RawShaderMaterial) {
    this.mesh = new THREE.Mesh(geometry, material);
    this.mesh.frustumCulled = false;
  }

  get material(): THREE.RawShaderMaterial {
    return this.mesh.material as THREE.RawShaderMaterial;
  }

  set material(m: THREE.RawShaderMaterial) {
    this.mesh.material = m;
  }

  render(renderer: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget | null): void {
    renderer.setRenderTarget(target);
    renderer.render(this.mesh, camera);
  }
}
