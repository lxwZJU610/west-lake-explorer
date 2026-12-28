/**
 * Instancing + wind sway + LOD bookkeeping.
 *
 * Every species channel is one {@link THREE.InstancedMesh} per LOD tier, so the
 * vegetation layer costs a handful of draw calls per species instead of one per
 * tree. Three things are worth recording here because they are easy to get
 * wrong:
 *
 * 1. Per-instance colour goes through `InstancedMesh.setColorAt`, which three
 *    converts to `instanceColor`. The vertex shader multiplies the baked
 *    vertex-colour gradient into it, so one shared material per channel still
 *    gives every tree its own tint.
 *
 * 2. Per-instance sway phase is carried in a separate `instancePhase`
 *    InstancedBufferAttribute. Passing it as a shader attribute rather than
 *    baking a per-mesh uniform means the whole forest animates from ONE uniform
 *    update per frame instead of touching instance matrices (which would force
 *    a full 64 KB matrix re-upload every frame).
 *
 * 3. LOD tiers are MUTUALLY EXCLUSIVE. The previous implementation only tested
 *    `distance <= fadeFar`, so within 520 m of the focus the detailed LOD0 mesh
 *    AND the cheap LOD1 mesh of the same instances were both drawn, on top of
 *    each other, at exactly the same transforms. That is coplanar geometry
 *    z-fighting at forest scale: the dark/light speckle over every canopy, the
 *    doubled triangle count, and part of why a close-up tree read as a mess of
 *    floating cards. `fadeNear` is now enforced as a lower bound.
 */
import * as THREE from "three";

// The backing arrays cover the entire lake. Only the compacted prefix is
// used, including the off-camera tail needed for mirrors and shadows.
function uploadActive(attribute: THREE.BufferAttribute, count: number): void {
  // Preserve any pending larger prefix if rendering skipped a frame.
  const length = count * attribute.itemSize;
  if (!attribute.updateRanges.length || attribute.updateRanges[0].count < length) {
    attribute.clearUpdateRanges();
    attribute.addUpdateRange(0, length);
  }
  attribute.needsUpdate = true;
}

/** Camera-to-instance distance range in metres, excluding the upper bound. */
export interface TierOptions {
  /** Distance below which this tier is hidden (mutual exclusion with the LOD below). */
  fadeNear: number;
  /** Distance above which this tier is hidden. */
  fadeFar: number;
  /** Shadow casting is only affordable on the near tier. */
  castShadow: boolean;
  /** Receiving shadows is cheap, so every tier can do it. */
  receiveShadow: boolean;
}

export interface SwayTarget {
  mesh: THREE.InstancedMesh;
  material: THREE.Material;
  /** Local-space height used to weight the sway (higher = more movement). */
  height: number;
  /** How strongly this species moves; willows sway far more than pines. */
  amplitude: number;
}

const SWAY_UNIFORM_TIME = "uSwayTime";
const SWAY_UNIFORM_STRENGTH = "uSwayStrength";
const SWAY_UNIFORM_AMOUNT = "uSwayAmount";
const SWAY_UNIFORM_HEIGHT = "uSwayHeight";
const SWAY_UNIFORM_NEAR = "uSwayNear";

/**
 * Patch a material with wind sway. The patch is applied ONCE per material (the
 * library caches materials, and sway materials are requested by unique key), and
 * it is written so that `uSwayAmount = 0` restores the geometry exactly.
 */
function applySway(material: THREE.Material, target: Omit<SwayTarget, "mesh" | "material">): void {
  const mat = material as THREE.MeshStandardMaterial;
  const previous = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    previous.call(mat, shader, renderer);

    shader.uniforms[SWAY_UNIFORM_TIME] = { value: 0 };
    shader.uniforms[SWAY_UNIFORM_STRENGTH] = { value: 1 };
    shader.uniforms[SWAY_UNIFORM_AMOUNT] = { value: target.amplitude };
    shader.uniforms[SWAY_UNIFORM_HEIGHT] = { value: Math.max(0.5, target.height) };
    shader.uniforms[SWAY_UNIFORM_NEAR] = { value: 0 };
    shader.uniforms.uSwayCameraPos = { value: new THREE.Vector3() };

    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
        uniform float ${SWAY_UNIFORM_TIME};
        uniform float ${SWAY_UNIFORM_STRENGTH};
        uniform float ${SWAY_UNIFORM_AMOUNT};
        uniform float ${SWAY_UNIFORM_HEIGHT};
        // Distance (metres) from the camera to the scene focus. Used only to
        // FADE the effect out when the whole lake is on screen.
        uniform float ${SWAY_UNIFORM_NEAR};
        // Camera world position. three.js declares \`cameraPosition\` for the
        // FRAGMENT shader only, so the vertex stage needs its own uniform.
        uniform vec3 uSwayCameraPos;
        attribute float instancePhase;`
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
        {
          #ifdef USE_INSTANCING
            // Instance origin in world space (translation column).
            vec3 swayWorld = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
          #else
            vec3 swayWorld = vec3(0.0);
          #endif

          // Both falloffs below are safe by construction: they are 0..1 and
          // are multiplied by a displacement of at most a few centimetres.
          float swayDistToCam = distance(swayWorld, uSwayCameraPos);
          float swayProx = 1.0 - smoothstep(150.0, 420.0, swayDistToCam);
          float swayFocusFade = 1.0 - smoothstep(600.0, 2400.0, ${SWAY_UNIFORM_NEAR});

          // 0 at the base, 1 at the top: only the crown moves.
          float swayW = clamp(position.y / max(${SWAY_UNIFORM_HEIGHT}, 0.5), 0.0, 1.0);
          swayW *= swayW;

          float swayT = ${SWAY_UNIFORM_TIME} + instancePhase;
          // Two incommensurate frequencies so the motion never looks periodic.
          float swayGust = 0.62 * sin(swayT * 0.9 + swayDistToCam * 0.012)
                         + 0.38 * sin(swayT * 2.13 + instancePhase * 1.7);
          // Always positive: wind bends, it never pulls a tree past rest.
          swayGust = 0.5 + 0.5 * swayGust;

          // Final amplitude is in METRES and deliberately tiny (<= ~6 cm).
          float swayAmp = 0.06
                        * ${SWAY_UNIFORM_AMOUNT}
                        * ${SWAY_UNIFORM_STRENGTH}
                        * swayProx * swayFocusFade;

          transformed.x += swayAmp * swayW * swayGust;
          transformed.z += swayAmp * swayW * (0.55 * swayGust + 0.25 * sin(swayT * 1.37 + instancePhase));
        }`
      );
    mat.userData.swayShader = shader;
  };
  // Force a program rebuild key so patched and unpatched variants never collide.
  mat.customProgramCacheKey = () => "willow-sway-v1";
  mat.needsUpdate = true;
}

export class VegetationInstancer {
  private readonly swayTargets: SwayTarget[] = [];
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly textures: THREE.Texture[] = [];
  private strength = 1;
  private enabled = true;
  private lastTime = -1;

  constructor(private readonly parent: THREE.Group) {}

  /** Register a geometry so `dispose()` can release it. */
  own<T extends THREE.BufferGeometry>(geometry: T): T {
    this.geometries.push(geometry);
    return geometry;
  }

  ownMaterial<T extends THREE.Material>(material: T): T {
    if (!this.materials.includes(material)) this.materials.push(material);
    return material;
  }

  ownTexture<T extends THREE.Texture>(texture: T): T {
    this.textures.push(texture);
    return texture;
  }

  /**
   * Create one InstancedMesh from a list of matrices.
   * @param tints optional per-instance tint (one THREE.Color per matrix)
   * @param phases optional per-instance sway phase, radians
   */
  createMesh(
    name: string,
    sourceGeometry: THREE.BufferGeometry,
    material: THREE.Material,
    matrices: THREE.Matrix4[],
    tier: TierOptions,
    opts?: {
      tints?: THREE.Color[];
      phases?: number[];
      swayAmplitude?: number;
      swayHeight?: number;
      /** Set true when sway is patched onto this material. */
      sway?: boolean;
    }
  ): THREE.InstancedMesh {
    // Each mesh gets its own geometry wrapper so per-instance attributes can
    // never collide between the LOD tiers that share the same source geometry.
    let geometry: THREE.BufferGeometry = sourceGeometry;
    const mesh = new THREE.InstancedMesh(geometry, material, matrices.length);
    mesh.name = name;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < matrices.length; i++) mesh.setMatrixAt(i, matrices[i]);
    mesh.instanceMatrix.needsUpdate = true;

    const tints = opts?.tints;
    if (tints && tints.length === matrices.length) {
      for (let i = 0; i < tints.length; i++) mesh.setColorAt(i, tints[i]);
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }

    const phases = opts?.phases;
    if (phases && phases.length === matrices.length) {
      // ------------------------------------------------------------------
      // CRITICAL: `instancePhase` is a PER-INSTANCE attribute, so its length
      // equals the instance count of THIS mesh — not the vertex count. It must
      // therefore live on a geometry owned exclusively by this mesh.
      //
      // The vegetation builds several LOD meshes that share one source
      // geometry object. Writing `instancePhase` onto that shared geometry made
      // the second mesh overwrite the first mesh's data with a different length,
      // which the GPU read past the end of — producing wildly stretched
      // triangles across the lake.
      // ------------------------------------------------------------------
      geometry = geometry.clone();
      mesh.geometry = geometry;
      const attr = new THREE.InstancedBufferAttribute(new Float32Array(phases), 1);
      attr.setUsage(THREE.DynamicDrawUsage);
      geometry.setAttribute("instancePhase", attr);
      this.own(geometry);
    }

    mesh.castShadow = tier.castShadow;
    mesh.receiveShadow = tier.receiveShadow;

    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();

    this.parent.add(mesh);

    if (opts?.sway && opts.swayAmplitude && opts.swayHeight) {
      this.swayTargets.push({
        mesh,
        material,
        height: opts.swayHeight,
        amplitude: opts.swayAmplitude,
      });
    }
    return mesh;
  }

  /** Patch wind sway onto a material. Call before creating the meshes. */
  registerSwayMaterial(material: THREE.Material, config: { amplitude: number; height: number }): THREE.Material {
    applySway(material, config);
    this.ownMaterial(material);
    return material;
  }

  /** Camera world position, pushed into the sway shader each frame. */
  private readonly cameraPos = new THREE.Vector3();
  private camera?: THREE.Camera;
  private readonly clip = new THREE.Matrix4();
  private readonly lastClip = new THREE.Matrix4();
  private readonly frustum = new THREE.Frustum();
  private readonly reflectedFrustum = new THREE.Frustum();
  private readonly reflectedClip = new THREE.Matrix4();
  private readonly instance = new THREE.Matrix4();
  private readonly bounds = new THREE.Sphere();

  /** Supply the live camera position so wind proximity fade follows the view. */
  setCameraPosition(camera: THREE.Camera): void {
    this.camera = camera;
    camera.getWorldPosition(this.cameraPos);
    this.clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  }

  /** Per-frame update. Cheap: one uniform write per swaying species. */
  update(elapsedSeconds: number, cameraDistanceNear: number): void {
    if (!this.enabled) return;
    if (Math.abs(elapsedSeconds - this.lastTime) < 1e-4) return;
    this.lastTime = elapsedSeconds;
    for (const target of this.swayTargets) {
      const shader = target.material.userData.swayShader as
        | { uniforms: Record<string, THREE.IUniform> }
        | undefined;
      if (!shader) continue;
      shader.uniforms[SWAY_UNIFORM_TIME].value = elapsedSeconds;
      shader.uniforms[SWAY_UNIFORM_STRENGTH].value = this.strength;
      shader.uniforms[SWAY_UNIFORM_NEAR].value = cameraDistanceNear;
      const camUniform = shader.uniforms.uSwayCameraPos;
      if (camUniform && camUniform.value instanceof THREE.Vector3) {
        (camUniform.value as THREE.Vector3).copy(this.cameraPos);
      }
    }
  }

  /** Global wind strength, 0..2. `0` freezes the trees exactly at rest pose. */
  setSwayStrength(strength: number): void {
    this.strength = Math.max(0, strength);
    this.enabled = this.strength > 0;
    for (const target of this.swayTargets) {
      const shader = target.material.userData.swayShader as
        | { uniforms: Record<string, { value: number }> }
        | undefined;
      if (shader) shader.uniforms[SWAY_UNIFORM_STRENGTH].value = this.strength;
    }
  }

  get swayStrength(): number {
    return this.strength;
  }

  private readonly lastLodPosition = new THREE.Vector3(Infinity, Infinity, Infinity);
  private readonly tiers: {
    mesh: THREE.InstancedMesh;
    tier: TierOptions;
    matrices: THREE.Matrix4[];
    tints: THREE.Color[];
    phases: number[];
    indices: Uint32Array;
    batch?: { members: Uint32Array; hidden: Uint32Array; total: number; visible: number };
  }[] = [];

  trackTier(mesh: THREE.InstancedMesh, tier: TierOptions, slot: {
    matrices: THREE.Matrix4[];
    tints: THREE.Color[];
    phases: number[];
  }): void {
    if (tier.fadeFar === Infinity && tier.fadeNear === 0) return;
    const indices = new Uint32Array(slot.matrices.length).fill(0xffffffff);
    // Pack the main-camera subset first for every finite distance band.
    // Shadows retain the entire band. Offscreen views test their own projection.
    const batch = Number.isFinite(tier.fadeFar) ? {
      members: new Uint32Array(indices.length), hidden: new Uint32Array(indices.length),
      total: mesh.count, visible: mesh.count,
    } : undefined;
    if (batch) {
      if (!mesh.geometry.boundingSphere) mesh.geometry.computeBoundingSphere();
      mesh.onBeforeRender = (renderer, _scene, camera) => {
        if (camera === this.camera) {
          mesh.count = batch.visible;
          return;
        }
        mesh.count = batch.total;
        if (!renderer?.getRenderTarget()) return;
        // Use the virtual camera's final oblique clip plane and wider FOV.
        // Scan the full distance band backwards, including main-hidden instances.
        // Only trim a proven invisible suffix; no repacking or buffer uploads.
        this.reflectedClip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
        this.reflectedFrustum.setFromProjectionMatrix(this.reflectedClip);
        while (mesh.count > 0) {
          mesh.getMatrixAt(mesh.count - 1, this.instance);
          this.bounds.copy(mesh.geometry.boundingSphere!);
          this.bounds.radius += 0.5; // local-space wind allowance, as in updateLod
          this.bounds.applyMatrix4(this.instance).applyMatrix4(mesh.matrixWorld);
          if (this.reflectedFrustum.intersectsSphere(this.bounds)) break;
          mesh.count--;
        }
      };
      mesh.onAfterRender = () => { mesh.count = batch.total; };
    }
    this.tiers.push({ mesh, tier, matrices: slot.matrices, tints: slot.tints, phases: slot.phases, indices, batch });
  }

  /** Compact each distance band in source order. Keep tint and wind phase
   * attached to the same tree, and skip uploads when membership is stable. */
  updateLod(): void {
    const moved = this.cameraPos.distanceToSquared(this.lastLodPosition) >= 4;
    if (!moved && this.clip.equals(this.lastClip)) return;
    if (moved) this.lastLodPosition.copy(this.cameraPos);
    this.lastClip.copy(this.clip);
    this.frustum.setFromProjectionMatrix(this.clip);
    for (const { mesh, tier, matrices, tints, phases, indices, batch } of this.tiers) {
      if (!batch && !moved) continue;
      const nearSq = tier.fadeNear ** 2;
      const farSq = tier.fadeFar ** 2;
      const phase = mesh.geometry.getAttribute("instancePhase");
      let count = 0;
      let changed = false;
      const append = (i: number) => {
        if (indices[count] !== i) {
          indices[count] = i;
          mesh.setMatrixAt(count, matrices[i]);
          if (mesh.instanceColor) mesh.setColorAt(count, tints[i]);
          if (phase) phase.setX(count, phases[i]);
          changed = true;
        }
        count++;
      };
      if (moved) {
        if (batch) batch.total = 0;
        for (let i = 0; i < matrices.length; i++) {
          const e = matrices[i].elements;
          const d2 = (e[12] - this.cameraPos.x) ** 2
                   + (e[13] - this.cameraPos.y) ** 2
                   + (e[14] - this.cameraPos.z) ** 2;
          if (d2 < nearSq || d2 >= farSq) continue;
          if (batch) batch.members[batch.total++] = i;
          else append(i);
        }
      }
      if (batch) {
        let hidden = 0;
        for (let j = 0; j < batch.total; j++) {
          const i = batch.members[j];
          // Pad in local space before scaling for wind displacement.
          this.bounds.copy(mesh.geometry.boundingSphere!);
          this.bounds.radius += 0.5;
          this.bounds.applyMatrix4(matrices[i]);
          if (!this.camera || this.frustum.intersectsSphere(this.bounds)) append(i);
          else batch.hidden[hidden++] = i;
        }
        batch.visible = count;
        for (let j = 0; j < hidden; j++) append(batch.hidden[j]);
      }
      mesh.count = count;
      mesh.visible = count > 0;
      if (!changed) continue;
      if (batch) {
        uploadActive(mesh.instanceMatrix, count);
        if (mesh.instanceColor) uploadActive(mesh.instanceColor, count);
        if (phase instanceof THREE.BufferAttribute) uploadActive(phase, count);
        continue;
      }
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      if (phase) phase.needsUpdate = true;
    }
  }

  dispose(): void {
    for (const g of this.geometries) g.dispose();
    for (const t of this.textures) t.dispose();
    for (const m of this.materials) m.dispose();
    this.geometries.length = 0;
    this.textures.length = 0;
    this.materials.length = 0;
    this.swayTargets.length = 0;
    this.tiers.length = 0;
    this.parent.clear();
  }
}
