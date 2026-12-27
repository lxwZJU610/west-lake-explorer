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

  resize(): void {
    const width = window.innerWidth;
    const height = window.innerHeight;
    if (width === 0 || height === 0) return;
    this.renderer.setSize(width, height, false);
    this.canvas.style.width = "100%";
    this.canvas.style.height = "100%";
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

      this.renderer.render(this.scene, this.camera!);
      // Submit the complete frame together. On Iris Xe, leaving submission
      // to the browser can bunch several frames after a reflection update.
      this.renderer.getContext().flush();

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
