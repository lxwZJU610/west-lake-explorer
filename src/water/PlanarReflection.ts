/**
 * Planar reflection for the lake.
 *
 * Why a dedicated implementation
 * ------------------------------
 * West Lake's most recognisable visual feature is that things reflect in it:
 * 雷峰塔, 苏堤's tree line, the hills. An environment map alone cannot do that —
 * it only reflects the sky, so the water reads as a flat blue sheet even when
 * the material is physically correct.
 *
 * Cost control (this is the important part)
 * -----------------------------------------
 * A reflection pass renders the whole scene a second time, so it must be
 * rationed:
 *   * it renders at a FRACTION of the screen resolution (default 1/2, and less
 *     on the low quality tier),
 *   * it is NOT updated every frame — the reflected image only changes
 *     perceptibly when the camera moves, so it is refreshed on a timer and when
 *     the camera has actually moved more than a threshold,
 *   * only opaque, large objects are reflected: the source scene uses a layer
 *     mask so small props and particles can opt out,
 *   * the low quality tier can disable it entirely.
 *
 * Technique
 * ---------
 * Standard mirrored-camera planar reflection: reflect the camera about the
 * water plane y = 0, render the scene through an oblique near-plane clipped
 * frustum into a render target, then sample that target in the water shader
 * using screen-space UVs distorted by the ripple normal.
 */
import * as THREE from "three";

/**
 * Layer that marks objects EXCLUDED from the reflection pass.
 *
 * Everything in the scene lives on the default layer (0). The reflection
 * virtual camera renders layer 0 but disables this "exclude" layer, so we can
 * opt specific objects out — most importantly the water surface itself, which
 * must not reflect itself.
 */
export const REFLECTION_EXCLUDE_LAYER = 2;

export interface PlanarReflectionOptions {
  /** Width/height of the reflection target, as a fraction of the viewport. */
  resolutionScale?: number;
  /** Minimum ms between reflection updates. */
  updateIntervalMs?: number;
  /** Camera must move at least this many metres before a refresh. */
  movementThreshold?: number;
}

export interface PlanarReflection {
  /** Render target texture the water shader samples. */
  texture: THREE.Texture;
  /**
   * The live render target (diagnostics only).
   *
   * Exposed so a verification tool can read its pixels back and prove the
   * reflection is rendering real content rather than silently clearing to black.
   * Null until the first `update()` has sized it.
   */
  renderTarget: THREE.WebGLRenderTarget | null;
  /** Matrix used to project world positions into reflection UV space. */
  textureMatrix: THREE.Matrix4;
  /** Call once per frame; decides internally whether to re-render. */
  update: (renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, horizon?: number, sunlight?: number) => void;
  /** Resize the internal target (call on canvas resize). */
  setSize: (width: number, height: number) => void;
  /** Enable/disable entirely (e.g. on the low quality tier). */
  setEnabled: (enabled: boolean) => void;
  dispose: () => void;
}

/**
 * Build the planar reflection helper.
 *
 * @param waterLevel Y height of the water plane (0 in this scene)
 */
export function createPlanarReflection(
  renderer: THREE.WebGLRenderer,
  options: PlanarReflectionOptions = {},
  waterLevel = 0
): PlanarReflection {
  const resolutionScale = options.resolutionScale ?? 0.5;
  // Throttle changes in daylight while the camera is at rest.
  const updateInterval = options.updateIntervalMs ?? 160;
  const moveThreshold = options.movementThreshold ?? 4;

  let target: THREE.WebGLRenderTarget | null = null;
  let enabled = true;
  let lastUpdate = 0;
  let lastHorizon = -1;
  let lastSunlight = -1;
  let lastFov = -1;
  const lastCamPos = new THREE.Vector3(NaN, NaN, NaN);
  const dir = new THREE.Vector3();
  const lastCamDir = new THREE.Vector3(NaN, NaN, NaN);

  // Scratch objects, allocated once (this runs every frame).
  const reflectorPlane = new THREE.Plane();
  const normal = new THREE.Vector3();
  const reflectorWorldPosition = new THREE.Vector3();
  const cameraWorldPosition = new THREE.Vector3();
  const rotationMatrix = new THREE.Matrix4();
  const lookAtPosition = new THREE.Vector3(0, 0, -1);
  const clipPlane = new THREE.Vector4();
  const view = new THREE.Vector3();
  const targetVec = new THREE.Vector3();
  const q = new THREE.Vector4();
  const virtualCamera = new THREE.PerspectiveCamera();
  const textureMatrix = new THREE.Matrix4();

  const makeTarget = (w: number, h: number): THREE.WebGLRenderTarget =>
    new THREE.WebGLRenderTarget(Math.max(2, Math.floor(w)), Math.max(2, Math.floor(h)), {
      // Half-float keeps highlights from banding without the cost of full float.
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      // Reflected treetops and buildings must occlude the hills behind them.
      depthBuffer: true,
      stencilBuffer: false,
      generateMipmaps: false,
    });

  function ensureTarget(w: number, h: number): THREE.WebGLRenderTarget {
    const tw = Math.max(2, Math.floor(w * resolutionScale));
    const th = Math.max(2, Math.floor(h * resolutionScale));
    if (!target) {
      target = makeTarget(tw, th);
    } else if (target.width !== tw || target.height !== th) {
      target.setSize(tw, th);
    }
    return target;
  }

  /**
   * Update the texture matrix so the water shader can map a world position into
   * the reflection image. Must be called with the SAME virtual camera used for
   * the reflection render.
   */
  function updateTextureMatrix(camera: THREE.PerspectiveCamera): void {
    textureMatrix.set(
      0.5, 0.0, 0.0, 0.5,
      0.0, 0.5, 0.0, 0.5,
      0.0, 0.0, 0.5, 0.5,
      0.0, 0.0, 0.0, 1.0
    );
    textureMatrix.multiply(camera.projectionMatrix);
    textureMatrix.multiply(camera.matrixWorldInverse);
  }

  function renderReflection(scene: THREE.Scene, camera: THREE.PerspectiveCamera): void {
    const tgt = ensureTarget(renderer.domElement.width, renderer.domElement.height);
    if (!tgt) return;

    // The mirror plane must pass through the lake, never through the camera.
    // Otherwise the reflection vector is zero and the virtual eye stays above water.
    reflectorWorldPosition.set(0, waterLevel, 0);
    normal.set(0, 1, 0);
    reflectorPlane.setFromNormalAndCoplanarPoint(normal, reflectorWorldPosition);
    cameraWorldPosition.setFromMatrixPosition(camera.matrixWorld);
    if (cameraWorldPosition.y <= waterLevel) return;
    view.copy(cameraWorldPosition);
    view.y = 2 * waterLevel - view.y;
    rotationMatrix.extractRotation(camera.matrixWorld);
    lookAtPosition.set(0, 0, -1);
    lookAtPosition.applyMatrix4(rotationMatrix);
    lookAtPosition.add(cameraWorldPosition);

    targetVec.subVectors(reflectorWorldPosition, lookAtPosition);
    targetVec.reflect(normal).negate();
    targetVec.add(reflectorWorldPosition);

    virtualCamera.position.copy(view);
    virtualCamera.up.set(0, 1, 0);
    virtualCamera.up.applyMatrix4(rotationMatrix);
    virtualCamera.up.reflect(normal);
    virtualCamera.lookAt(targetVec);
    virtualCamera.far = camera.far;
    virtualCamera.near = camera.near;
    virtualCamera.fov = camera.fov;
    // Leave room for ripple displacement and border fading outside the visible lake.
    virtualCamera.zoom = camera.zoom * 0.8;
    virtualCamera.aspect = camera.aspect;
    // The scene's content is authored on the DEFAULT layer (0), so the virtual
    // camera must render layer 0. Objects that must not appear in the
    // reflection (the water surface itself) are moved to
    // REFLECTION_EXCLUDE_LAYER, which is disabled here.
    virtualCamera.layers.set(0);
    virtualCamera.layers.disable(REFLECTION_EXCLUDE_LAYER);
    virtualCamera.updateMatrixWorld();
    virtualCamera.updateProjectionMatrix();
    // `updateMatrixWorld()` refreshes `matrixWorld` but NOT `matrixWorldInverse` —
    // that is only recomputed inside `renderer.render()`. The clip plane below and
    // `updateTextureMatrix()` both read `matrixWorldInverse`, so without this the
    // reflection used LAST frame's inverse matrix. On the first frame that is the
    // identity, which projects every world position to a UV outside [0,1] and the
    // shader's bounds check then discards the whole reflection.
    virtualCamera.matrixWorldInverse.copy(virtualCamera.matrixWorld).invert();

    // Oblique near-plane clipping: clip everything below the water surface so
    // geometry under the lake never appears in the reflection.
    reflectorPlane.applyMatrix4(virtualCamera.matrixWorldInverse);
    clipPlane.set(
      reflectorPlane.normal.x,
      reflectorPlane.normal.y,
      reflectorPlane.normal.z,
      reflectorPlane.constant
    );
    const projectionMatrix = virtualCamera.projectionMatrix;
    q.x = (Math.sign(clipPlane.x) + projectionMatrix.elements[8]) / projectionMatrix.elements[0];
    q.y = (Math.sign(clipPlane.y) + projectionMatrix.elements[9]) / projectionMatrix.elements[5];
    q.z = -1.0;
    q.w = (1.0 + projectionMatrix.elements[10]) / projectionMatrix.elements[14];
    clipPlane.multiplyScalar(2.0 / clipPlane.dot(q));
    projectionMatrix.elements[2] = clipPlane.x;
    projectionMatrix.elements[6] = clipPlane.y;
    projectionMatrix.elements[10] = clipPlane.z + 1.0;
    projectionMatrix.elements[14] = clipPlane.w;

    updateTextureMatrix(virtualCamera);

    // --- Render ---------------------------------------------------------
    const previousTarget = renderer.getRenderTarget();
    const previousXr = renderer.xr.enabled;
    const previousShadowAuto = renderer.shadowMap.autoUpdate;
    renderer.xr.enabled = false;
    // Shadows are not needed in a low-resolution reflection and cost a full
    // extra pass, so skip them here.
    renderer.shadowMap.autoUpdate = false;

    renderer.setRenderTarget(tgt);
    renderer.state.buffers.depth.setMask(true);
    renderer.clear();
    renderer.render(scene, virtualCamera);

    renderer.shadowMap.autoUpdate = previousShadowAuto;
    renderer.xr.enabled = previousXr;
    renderer.setRenderTarget(previousTarget);
  }

  return {
    get texture() {
      // Before the first render there is no target; materialise a 1x1 target so
      // the shader always has something bound.
      if (!target) target = makeTarget(2, 2);
      return target.texture;
    },
    /**
     * The live render target, for diagnostics only.
     *
     * Reading its pixels back is the only way to prove the reflection is actually
     * rendering something rather than silently clearing to black. Null until the
     * first `update()` has sized it.
     */
    get renderTarget() {
      return target;
    },
    textureMatrix,
    update(_renderer, scene, camera, horizon = 0, sunlight = 0) {
      // `_renderer` is accepted for API symmetry but the closure's `renderer`
      // (the same object) is what the render path uses.
      if (!enabled) return;
      const now = performance.now();

      // Motion bypasses the lighting throttle to avoid dragging a stale reflection.
      camera.getWorldPosition(cameraWorldPosition);
      camera.getWorldDirection(dir);

      const moved =
        !Number.isFinite(lastCamPos.x) ||
        cameraWorldPosition.distanceTo(lastCamPos) > moveThreshold ||
        dir.dot(lastCamDir) < 0.9995;

      const lightChanged = horizon !== lastHorizon || Math.abs(sunlight - lastSunlight) > 0.01;
      if (!moved && camera.getEffectiveFOV() === lastFov && camera.aspect === virtualCamera.aspect && (!lightChanged || now - lastUpdate < updateInterval)) return;
      lastUpdate = now;
      lastHorizon = horizon;
      lastSunlight = sunlight;
      lastFov = camera.getEffectiveFOV();
      lastCamPos.copy(cameraWorldPosition);
      lastCamDir.copy(dir);

      camera.updateMatrixWorld();
      renderReflection(scene, camera);
    },
    setSize(w, h) {
      lastFov = -1;
      // Recreate the target at the new viewport size x resolutionScale.
      const tw = Math.max(2, Math.floor(w * resolutionScale));
      const th = Math.max(2, Math.floor(h * resolutionScale));
      if (!target) target = makeTarget(tw, th);
      else target.setSize(tw, th);
    },
    setEnabled(v) {
      if (v && !enabled) lastFov = -1;
      enabled = v;
    },
    dispose() {
      target?.dispose();
      target = null;
    },
  };
}
