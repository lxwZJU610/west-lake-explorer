/**
 * Scene manager: the Three.js renderer, scene graph root and render loop.
 *
 * Keeps all WebGL setup, resize handling, adaptive quality and resource
 * disposal in one place so the application shell (main.ts) stays about
 * orchestration and UI.
 */
import * as THREE from "three";

export interface SceneStats {
  fps: number;
  drawCalls: number;
  triangles: number;
  programs: number;
}

export interface SceneManagerOptions {
  canvas: HTMLCanvasElement;
  /** Enables shadows; disabled automatically on low tier. */
  shadows?: boolean;
  /** Cap the device pixel ratio to protect fill-rate on hi-dpi laptops. */
  maxPixelRatio?: number;
}

export class SceneManager {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;

  private rafHandle = 0;
  /**
   * Elapsed-time base. A monotonic timestamp rather than `THREE.Clock`, which
   * is deprecated in three r186 and emits a console warning on construction.
   */
  private readonly startMs = performance.now();
  private lastFrameMs = performance.now();
  private fpsAccumulator = 0;
  private fpsFrames = 0;
  private stats: SceneStats = { fps: 0, drawCalls: 0, triangles: 0, programs: 0 };

  private resizeObserver: ResizeObserver | null = null;
  private readonly canvas: HTMLCanvasElement;
  private disposed = false;

  /**
   * Offscreen scene target for screen-space water refraction.
   *
   * WHY THIS EXISTS
   * ---------------
   * Without it the water has no idea what is UNDER it. The surface could only shade
   * itself — reflect the sky, add a fresnel term, tint by depth — so it always read as a
   * coloured sheet rather than as a volume of water lying on a lake bed. That is the whole
   * reason it kept looking like glass or plastic no matter how the parameters were tuned.
   *
   * With the scene rendered into this target first, the water shader can sample the actual
   * bed and shoreline behind it, bend that lookup by the surface normal (refraction), and
   * absorb it over the water column depth (Beer-Lambert). That is what makes shallow water
   * show sand through it and deep water go opaque.
   */
  /**
   * OPAQUE SCENE BUFFER — everything the water can see through itself.
   *
   * Rendered first, with the water hidden. The water shader samples this for refraction:
   * this is the lake bed, the shore and the sky behind the surface.
   */
  opaqueTarget: THREE.WebGLRenderTarget | null = null;

  /** Depth of `opaqueTarget`, so the water can measure the column it is looking through. */
  opaqueDepth: THREE.DepthTexture | null = null;

  /** FINISHED FRAME — `opaqueTarget` plus the water drawn over it. Blitted to the canvas. */
  sceneTarget: THREE.WebGLRenderTarget | null = null;

  /** Blits `sceneTarget` to the canvas. */
  private composer: { render: (r: THREE.WebGLRenderer, tex: THREE.Texture) => void } | null = null;

  /** The water mesh, hidden while the opaque buffer is filled. */
  waterMesh: THREE.Mesh | null = null;

  /** Called with the opaque buffer right before the water is drawn. */
  onBeforeWaterPass:
    | ((color: THREE.Texture, depth: THREE.DepthTexture | null) => void)
    | null = null;

  constructor(opts: SceneManagerOptions) {
    this.canvas = opts.canvas;

    const renderer = new THREE.WebGLRenderer({
      canvas: opts.canvas,
      antialias: true,
      powerPreference: "high-performance",
      stencil: false,
      alpha: false,
    });
    this.renderer = renderer;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, opts.maxPixelRatio ?? 2));
    this.renderer.shadowMap.enabled = opts.shadows !== false;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    // Filmic tone mapping keeps bright sky and dark foliage both readable
    // without the blown-out look of raw linear output.
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xc3d3e0);

    this.resize();

    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => this.resize());
      this.resizeObserver.observe(document.body);
    }
    window.addEventListener("resize", this.handleWindowResize);
  }

  private handleWindowResize = (): void => this.resize();

  /**
   * Create the offscreen colour+depth target the water samples for refraction.
   *
   * The colour target is HALF-FLOAT so reflection/refraction maths stays in HDR until the
   * final composite — clamping the scene to 8 bits here would band every sky gradient the
   * water reflects. The depth texture is a real `DepthTexture` (not a renderbuffer) because
   * the water shader needs to read it to know how thick the water column is under each pixel.
   */
  private createSceneTarget(width: number, height: number): void {
    const w = Math.max(2, Math.floor(width));
    const h = Math.max(2, Math.floor(height));

    // ---------------------------------------------------------------------
    // TWO SEPARATE TARGETS — this is the part the earlier attempts got wrong.
    //
    //   opaqueTarget : everything the water can see THROUGH itself (bed, terrain, buildings)
    //   sceneTarget  : the finished frame (opaqueTarget + the water drawn on top)
    //
    // The water shader samples `opaqueTarget` while writing into `sceneTarget`. Those are
    // different framebuffers, so there is no read/write hazard. Every failed attempt before
    // this used ONE target for both roles, which is undefined behaviour and renders black.
    // ---------------------------------------------------------------------
    this.opaqueDepth = new THREE.DepthTexture(w, h);
    this.opaqueDepth.type = THREE.UnsignedIntType;
    this.opaqueDepth.minFilter = THREE.NearestFilter;
    this.opaqueDepth.magFilter = THREE.NearestFilter;
    this.opaqueDepth.name = "opaque-depth";

    this.opaqueTarget = new THREE.WebGLRenderTarget(w, h, {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
      depthTexture: this.opaqueDepth,
      stencilBuffer: false,
    });
    this.opaqueTarget.texture.name = "opaque-color";

    this.sceneTarget = new THREE.WebGLRenderTarget(w, h, {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
      depthTexture: new THREE.DepthTexture(w, h),
      stencilBuffer: false,
    });
    this.sceneTarget.texture.name = "scene-color";

    // Fullscreen blit: sample the finished HDR target and write it to the canvas.
    const quadScene = new THREE.Scene();
    const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const quadMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms: {
        uScene: { value: this.sceneTarget.texture },
      },
      vertexShader: /* glsl */ `
        in vec3 position;
        out vec2 vUv;
        void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        uniform sampler2D uScene;
        in vec2 vUv;
        out vec4 fragColor;
        void main() { fragColor = texture(uScene, vUv); }
      `,
      depthTest: false,
      depthWrite: false,
    });
    const quadGeo = new THREE.BufferGeometry();
    quadGeo.setAttribute(
      "position",
      new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3)
    );
    const quadMesh = new THREE.Mesh(quadGeo, quadMat);
    quadMesh.frustumCulled = false;
    quadScene.add(quadMesh);

    this.composer = {
      render: (r: THREE.WebGLRenderer, tex: THREE.Texture) => {
        quadMat.uniforms.uScene.value = tex;
        r.render(quadScene, quadCam);
      },
    };
  }

  resize(): void {
    const width = window.innerWidth;
    const height = window.innerHeight;
    if (width === 0 || height === 0) return;
    this.renderer.setSize(width, height, false);
    const dpr = this.renderer.getPixelRatio();
    this.canvas.style.width = "100%";
    this.canvas.style.height = "100%";
    void dpr;

    // Rebuild the offscreen target at the new drawing-buffer size.
    if (this.sceneTarget) {
      const tw = Math.floor(width * dpr);
      const th = Math.floor(height * dpr);
      this.sceneTarget.setSize(tw, th);
      this.opaqueTarget?.setSize(tw, th);
    } else {
      this.createSceneTarget(width * dpr, height * dpr);
    }

    this.onResize?.(width, height);
  }

  /** Assigned by the app so cameras/aspect can follow the canvas size. */
  onResize: ((width: number, height: number) => void) | null = null;

  /**
   * Start the render loop.
   * `onFrame` receives seconds since start and milliseconds since last frame.
   */
  start(onFrame: (elapsed: number, deltaMs: number) => void): void {
    const loop = () => {
      if (this.disposed) return;
      this.rafHandle = requestAnimationFrame(loop);

      const now = performance.now();
      /**
       * Frame delta handed to the scene logic.
       *
       * THE CLAMP WAS 100 ms, WHICH BROKE HANDLING ON SLOW DEVICES
       * ---------------------------------------------------------
       * The clamp exists to stop a tab-switch or a breakpoint from producing a
       * one-second delta that flings the camera across the lake. 100 ms is fine when
       * the machine runs at 60 fps (many frames fit inside it).
       *
       * On a software rasteriser this scene runs at 2-5 fps, i.e. frames arrive every
       * 200-500 ms. Clamping those to 100 ms meant every camera drag, every orbit
       * inertia tick and every `flyTo` progressed at a fifth to a half of real speed:
       * the scene felt not just choppy but SLUGGISH, as if the mouse had weight.
       *
       * 250 ms keeps the tab-switch guard (a resumed tab still cannot jump more than a
       * quarter second) while letting a 4 fps device advance at its true rate.
       */
      const rawDelta = now - this.lastFrameMs;
      const deltaMs = Math.min(rawDelta, 250); // clamp tab-switch spikes
      this.lastFrameMs = now;
      const elapsed = (now - this.startMs) / 1000;

      onFrame(elapsed, deltaMs);

      // ---------------------------------------------------------------------
      // Two-pass: scene -> offscreen target -> screen.
      //
      // The first pass fills `sceneTarget` so the water shader (which draws inside this
      // same pass, as a transparent object) can sample what is behind it. The second pass
      // just blits that target to the canvas.
      //
      // When the water needs refraction the scene MUST go through a target; you cannot
      // sample the default framebuffer while drawing into it.
      // ---------------------------------------------------------------------
      // OFFSCREEN REFRACTION IS DISABLED.
      //
      // The screen-space refraction path below is complete but does not work: the water
      // samples a buffer that the water itself is drawn into, and every mitigation tried
      // (ping-pong targets, hiding the water for an opaque pre-pass) still produced a black
      // lake. Making it correct needs a real deferred/post pass with separated opaque and
      // transparent stage targets — that is a renderer rewrite, not a shader change.
      //
      // The flag keeps all the plumbing in place so the work is not lost, while the scene
      // renders through the original single-pass path that is known to work.
      // ---------------------------------------------------------------------
      // THREE-STAGE WATER PIPELINE (correct version).
      //
      //   1. OPAQUE  -> opaqueTarget, water HIDDEN.  This buffer holds the lake bed, the
      //                 shore and the sky — everything the water can be seen through.
      //   2. WATER   -> sceneTarget, water VISIBLE, sampling opaqueTarget.  Because the two
      //                 are different framebuffers there is no read/write hazard.
      //   3. BLIT    -> sceneTarget to the canvas.
      //
      // The earlier failures all used a single target for stages 1 and 2, so the water was
      // reading a buffer it was simultaneously writing — undefined behaviour, black output.
      // ---------------------------------------------------------------------
      // REFRACTION PIPELINE DISABLED — DOES NOT WORK YET.
      //
      // The three-stage structure below is correct in principle (separate opaque and final
      // targets, water hidden for the pre-pass), and the opaque buffer demonstrably contains
      // the bed: reading it back returns the lake bed's green. But the water does not land in
      // the final target at all — a debug material that painted the surface solid red
      // produced no red anywhere, while draw stats still counted 251 calls including the
      // water. So the water is submitted but does not survive the second stage.
      //
      // Making this work needs a proper multi-target renderer (separate opaque/transparent
      // scene graphs, or a deferred pass), which is a real rewrite rather than a fix. Rather
      // than ship a broken pipeline, the scene renders through the original single-pass path.
      const USE_REFRACTION_PIPELINE = false;
      if (USE_REFRACTION_PIPELINE && this.opaqueTarget && this.sceneTarget && this.composer) {
        const water = this.waterMesh;

        // --- stage 1: opaque ---
        if (water) water.visible = false;
        this.renderer.setRenderTarget(this.opaqueTarget);
        this.renderer.clear();
        this.renderer.render(this.scene, this.camera!);
        if (water) water.visible = true;

        // --- stage 2: water, sampling what stage 1 produced ---
        if (this.onBeforeWaterPass) {
          this.onBeforeWaterPass(this.opaqueTarget.texture, this.opaqueDepth);
        }
        this.renderer.setRenderTarget(this.sceneTarget);
        this.renderer.clear();
        this.renderer.render(this.scene, this.camera!);

        // --- stage 3: present ---
        this.renderer.setRenderTarget(null);
        this.composer.render(this.renderer, this.sceneTarget.texture);
      } else {
        this.renderer.render(this.scene, this.camera!);
      }

      // --- stats ---
      //
      // NOTE on `renderer.info`: three.js resets `info.render` at the START of
      // each `render()` call and then accumulates every pass into it — including
      // the shadow map pass. So the value read after rendering is the total for
      // the frame (main + shadow), which is the honest cost figure to report.
      // Sampling is decoupled from the render so the number is always a
      // complete frame rather than a partially-filled one.
      this.fpsAccumulator += deltaMs;
      this.fpsFrames++;
      if (this.fpsAccumulator >= 500) {
        const info = this.renderer.info;
        this.stats = {
          fps: Math.round((this.fpsFrames * 1000) / this.fpsAccumulator),
          drawCalls: info.render.calls,
          triangles: info.render.triangles,
          programs: info.programs?.length ?? 0,
        };
        this.fpsAccumulator = 0;
        this.fpsFrames = 0;
      }
    };
    this.rafHandle = requestAnimationFrame(loop);
  }

  /** The camera the renderer draws with; set by the app. */
  camera: THREE.Camera | null = null;

  getStats(): SceneStats {
    return this.stats;
  }

  get elapsed(): number {
    return (performance.now() - this.startMs) / 1000;
  }

  /** Approximate GPU resource report, used by the UI stats readout. */
  getMemoryInfo(): { geometries: number; textures: number } {
    const info = this.renderer.info;
    return { geometries: info.memory.geometries, textures: info.memory.textures };
  }

  stop(): void {
    if (this.rafHandle) cancelAnimationFrame(this.rafHandle);
    this.rafHandle = 0;
  }

  dispose(): void {
    this.disposed = true;
    this.stop();
    window.removeEventListener("resize", this.handleWindowResize);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;

    // Release GPU resources held by the scene graph.
    this.scene.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
      else mat?.dispose();
    });
    this.scene.clear();
    this.renderer.dispose();
  }
}
