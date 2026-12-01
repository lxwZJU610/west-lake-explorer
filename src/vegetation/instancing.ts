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

/** When a tier is on screen, given the camera's distance to its focus point. */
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
    mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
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
      const attr = new THREE.InstancedBufferAttribute(new Float32Array(phases), 1);
      attr.setUsage(THREE.StaticDrawUsage);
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

  /** Supply the live camera position so wind proximity fade follows the view. */
  setCameraPosition(camera: THREE.Camera): void {
    camera.getWorldPosition(this.cameraPos);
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

  /** Meshes that participate in the near/far LOD toggle. */
  readonly tierMeshes: { mesh: THREE.InstancedMesh; tier: TierOptions }[] = [];

  trackTier(mesh: THREE.InstancedMesh, tier: TierOptions): void {
    this.tierMeshes.push({ mesh, tier });
  }

  /**
   * Per-instance distance culling.
   *
   * WHY THIS EXISTS
   * ---------------
   * Tiers used to toggle as a WHOLE: `mesh.visible = effective within [fadeNear,
   * fadeFar]`. So whenever the detailed tier was on — which is whenever the camera is
   * low, i.e. the 苏堤 walk and every landmark view — the mesh drew ALL its instances,
   * including trees kilometres away on the far hills. Measuring the 苏堤 deck viewpoint
   * showed 2439 pine + 2326 pineB + 3287 broadleaf + 3316 broadleafB detailed instances
   * live at once, each ~272 triangles with an alpha-tested leaf material.
   *
   * That is why the deck view was both slow and visually wrong: hillside trees were
   * rasterised at full detail, hundreds of them landing inside single pixels, which is
   * what produced the slab-like canopy along the skyline.
   *
   * Implementation: rewrite each tier's instance buffer once, sorted by distance from a
   * fixed origin, then per frame binary-search the cutoff and write `mesh.count`. Writing
   * `count` is one integer per mesh per frame; no matrix uploads.
   */
  private readonly cullSets: {
    mesh: THREE.InstancedMesh;
    /** Tier this mesh belongs to, so culling can use its own distance range. */
    tier: TierOptions;
    /** Distance from the cull origin, ascending. */
    dist: Float32Array;
    total: number;
    lastCut: number;
  }[] = [];

  private cullOriginX = 0;
  private cullOriginZ = 0;

  /** Set the origin the culling permutations are sorted against. */
  setCullOrigin(x: number, z: number): void {
    this.cullOriginX = x;
    this.cullOriginZ = z;
  }

  /**
   * Build the distance-sorted instance order for a tier mesh.
   *
   * Call AFTER instance matrices are set. Positions come from the slot matrices, so the
   * caller supplies them (it already has them).
   */
  prepareInstanceCulling(
    mesh: THREE.InstancedMesh,
    positions: { x: number; z: number }[],
    originX: number,
    originZ: number,
    tier: TierOptions
  ): void {
    const n = positions.length;
    if (n === 0 || mesh.count !== n) return;
    this.cullOriginX = originX;
    this.cullOriginZ = originZ;

    const dist = new Float32Array(n);
    const order = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
      order[i] = i;
      dist[i] = Math.hypot(positions[i].x - originX, positions[i].z - originZ);
    }
    const idx = Array.from(order).sort((a, b) => dist[a] - dist[b]);

    // Read the existing matrices, then rewrite them in ascending-distance order so that
    // truncating `count` always keeps a prefix of the nearest instances.
    const mats: THREE.Matrix4[] = new Array(n);
    const m = new THREE.Matrix4();
    for (let i = 0; i < n; i++) {
      mats[i] = new THREE.Matrix4();
      mesh.getMatrixAt(i, m);
      mats[i].copy(m);
    }
    const sortedDist = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      mesh.setMatrixAt(i, mats[idx[i]]);
      sortedDist[i] = dist[idx[i]];
    }
    mesh.instanceMatrix.needsUpdate = true;

    this.cullSets.push({ mesh, tier, dist: sortedDist, total: n, lastCut: n });
  }

  /**
   * Per-frame: keep instances within `maxDist` of the camera.
   *
   * The buffer is sorted by distance from the cull origin, so the visible set is a prefix
   * found by binary search on (camera distance to origin + maxDist). That bound is
   * conservative — it never culls something actually on screen — and it converges to the
   * exact set as the camera moves away from the origin.
   *
   * `maxDist` may be given PER TIER. A single global radius is wrong: the detailed tier
   * only ever covers a few hundred metres and the distant tier covers kilometres, so one
   * number either leaves the near tier uncropped or throws away the far tier. Passing a
   * function lets each tier use its own `fadeFar` plus a margin.
   */
  applyInstanceCulling(
    cameraX: number,
    cameraZ: number,
    maxDist: number | ((tier: TierOptions) => number)
  ): void {
    if (this.cullSets.length === 0) return;
    const camOriginDist = Math.hypot(cameraX - this.cullOriginX, cameraZ - this.cullOriginZ);
    for (const rec of this.cullSets) {
      const radius = typeof maxDist === "function" ? maxDist(rec.tier) : maxDist;
      const limit = camOriginDist + radius;
      let lo = 0;
      let hi = rec.total;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (rec.dist[mid] <= limit) lo = mid + 1;
        else hi = mid;
      }
      const cut = Math.min(rec.total, Math.max(1, lo));
      if (cut !== rec.lastCut) {
        rec.mesh.count = cut;
        rec.lastCut = cut;
      }
    }
  }

  /**
   * Show/hide the LOD tiers for the current camera.
   *
   * `distanceToFocus` is the distance from the camera to what it is looking at
   * (the orbit target), NOT the camera's distance from the scene origin.
   *
   * A tier is visible on the half-open band `[fadeNear, fadeFar]`. Enforcing the
   * LOWER bound is what makes adjacent tiers mutually exclusive: the previous
   * version ignored `fadeNear`, so the detailed and the cheap mesh drew the same
   * instances at the same places and z-fought across every canopy.
   *
   * Shadow casting is tied to tier visibility. An invisible mesh is skipped
   * entirely by the shadow pass too, so only the tier actually being viewed pays
   * for shadow submission.
   */
  updateLod(distanceToFocus: number, cameraHeight = Number.POSITIVE_INFINITY): void {
    // VIEW-HEIGHT-AWARE LOD.
    //
    // `distanceToFocus` alone is a poor proxy for how large a tree appears on
    // screen: a camera 500 m away and 470 m UP sees a 12 m tree as a few pixels,
    // while a camera 500 m away and 4 m up sees the same tree filling a large part
    // of the frame. With distance-only switching, the low, human-height views (the
    // 苏堤 walk, the 雷峰塔 lakeside shot) were being given the coarse tiers
    // intended for aerial views — which is why distant trees looked small and
    // sparse from the deck.
    //
    // The correction is an "effective distance": when the camera is low, the
    // effective distance is reduced so the finer tiers stay on further out. At and
    // above ~200 m altitude no correction is applied (aerial views genuinely do
    // want the cheap tiers).
    const LOW_ALT = 30;   // below this the camera is at human height
    const HIGH_ALT = 200; // above this, no correction
    const clampedH = Math.max(0, cameraHeight);
    const lowness =
      clampedH <= LOW_ALT
        ? 1
        : clampedH >= HIGH_ALT
          ? 0
          : 1 - (clampedH - LOW_ALT) / (HIGH_ALT - LOW_ALT);
    // Up to 2.6x more reach for the detailed tier when standing on the ground.
    const effective = distanceToFocus / (1 + 1.6 * lowness);

    for (const entry of this.tierMeshes) {
      const visible =
        distanceToFocus >= 0 &&
        effective >= entry.tier.fadeNear &&
        effective <= entry.tier.fadeFar;
      entry.mesh.visible = visible;
      entry.mesh.castShadow = visible && entry.tier.castShadow;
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
    this.tierMeshes.length = 0;
    this.parent.clear();
  }
}
