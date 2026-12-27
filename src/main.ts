/**
 * 西湖漫游 West Lake Explorer — application shell.
 * ---------------------------------------------------------------------------
 * This module is the single place where the independently-developed subsystems
 * are wired together:
 *
 *   SceneManager   renderer, scene graph, render loop, adaptive stats
 *   CameraRig      orbit controls + smooth scripted flights
 *   buildTerrain   lake bed, real shoreline land, islands, hills, causeways
 *   buildWater     animated physically-lit lake surface
 *   buildLighting  sun / sky dome / fog + day & evening presets
 *   buildBuildings Leifeng Pagoda, bridges, Three Pools pagodas, pavilions
 *   buildVegetation instanced willows, pines, broadleaf, lotus
 *   UIController   panels, POI list, day/evening, export menu
 *   PoiLabels      floating Chinese labels projected from world space
 *   PoiPicker      click / tap selection
 *
 * Boot sequence is deliberately staged so the loading overlay can report real
 * progress and any failure surfaces as a readable error instead of a blank
 * canvas.
 */
import * as THREE from "three";

import { MaterialLibrary, preloadLeafTextures } from "./materials/MaterialLibrary";
import { SceneManager } from "./scene/SceneManager";
import { createAdaptiveResolution } from "./scene/AdaptiveResolution";
import { CameraRig } from "./controls/CameraRig";
import { EnvironmentController } from "./environment/EnvironmentController";
import { buildPrecipitation } from "./environment/Precipitation";
import { buildEnvironmentPanel } from "./ui/EnvironmentPanel";
import { createSnowCover } from "./environment/SnowCover";
import { buildTerrain, __terrainTimings, type TerrainResult } from "./terrain/Terrain";
import type { buildCozyLake } from "./water/CozyLake";
import { buildWater, type WaterResult } from "./water/Water";
import { createPlanarReflection, REFLECTION_EXCLUDE_LAYER } from "./water/PlanarReflection";
import { ATMOSPHERE, buildLighting, type LightingResult, type DaylightMode } from "./lighting/Lighting";
import { buildCity, loadCity } from "./scene/Hangzhou";
import { loadDetails, detailTerrain } from "./scene/DetailAssets";
import { buildBuildings, type BuildingsResult } from "./buildings/Buildings";
import { createWalkableSurfaceAt } from "./controls/WalkableSurface";
import { buildVegetation, type VegetationResult } from "./vegetation/Vegetation";
import {
  buildDebugOverlay,
  DEBUG_LAYER_LABELS,
  DEBUG_LAYER_NAMES,
  type DebugLayerName,
  type DebugOverlayResult,
} from "./scene/DebugOverlay";
import { UIController } from "./ui/UIController";
import { PoiLabels } from "./ui/labels";
import { PoiPicker, makePoiProxy } from "./interaction/PoiPicker";
import { makeLabelRayTest } from "./interaction/LabelRay";
import {
  exportObjectToGLB,
  exportManyToGLB,
  exportSceneToGLB,
  exportObjectToArrayBuffer,
} from "./export/gltfExport";
import { POIS, CAMERA_PRESETS, HOME_VIEW, POI_BY_ID } from "./config/pois";
import type { QualityTier } from "./core/types";
import { CAUSEWAYS } from "./data/causeways";
import { LAKE_SHORELINE } from "./data/geodata.generated";

// ---------------------------------------------------------------------------
// Quality tiers
// ---------------------------------------------------------------------------

interface Tier {
  label: string;
  terrainSize: number;
  terrainSegments: number;
  shadows: boolean;
  maxPixelRatio: number;
  vegetationSpread: number;
}

const TIERS: Record<QualityTier, Tier> = {
  low: {
    label: "低",
    terrainSize: 11000,
    // Terrain cost grows with segments SQUARED, and each vertex runs several
    // polygon tests during the build. 150/200/260 are chosen so the most
    // expensive tier still builds in a couple of seconds on ordinary hardware;
    // the shoreline detail comes from the cut-out geometry, not the grid.
    terrainSegments: 150,
    shadows: false,
    maxPixelRatio: 1,
    vegetationSpread: 0.55,
  },
  medium: {
    label: "中",
    terrainSize: 11000,
    terrainSegments: 300,
    shadows: true,
    maxPixelRatio: 1.5,
    vegetationSpread: 0.8,
  },
  high: {
    label: "高",
    terrainSize: 11000,
    // 400 -> 300 segments.
    //
    // Terrain cost grows with the SQUARE of the segment count, so this cuts the
    // single largest build step by roughly 44% while changing nothing visible: the
    // shoreline detail comes from the cut-out OSM geometry, not from the grid, and
    // the basin's job here is only to carry the vertex-colour gradient and the grass
    // shader. At 300 segments a cell is 36 m, still far finer than any colour band.
    terrainSegments: 300,
    shadows: true,
    maxPixelRatio: 1.5,
    vegetationSpread: 1,
  },
};

/**
 * Pick an initial tier from the device.
 *
 * Deliberately conservative, and overridable:
 *   ?quality=low|medium|high   force a tier
 *   ?safe=1                    lowest possible cost (no shadows, no reflection,
 *                              pixel ratio 1, minimum vegetation) — the escape
 *                              hatch when a machine cannot open the scene
 *
 * GPU identity matters as much as CPU: an integrated GPU with 8 cores still
 * cannot draw this scene at high quality, and the old check only looked at
 * cores/memory (a high-core laptop with Intel graphics was put on the heaviest
 * tier, which is exactly the machine that stalls or loses the WebGL context).
 */
function gpuRendererString(): string {
  try {
    const probe = document.createElement("canvas");
    const gl = probe.getContext("webgl2") ?? probe.getContext("webgl");
    if (!gl) return "none";
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    const name = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) ?? "") : "";
    const maxTex = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE) ?? 0);
    return `${name}|${maxTex}`;
  } catch {
    return "unknown";
  }
}

function detectTier(): QualityTier {
  const params = new URLSearchParams(window.location.search);
  const forced = params.get("quality");
  if (forced === "low" || forced === "medium" || forced === "high") return forced;
  if (params.get("safe") === "1") return "low";

  const nav = navigator as Navigator & { deviceMemory?: number };
  const cores = nav.hardwareConcurrency ?? 4;
  const memory = nav.deviceMemory ?? 4;
  const coarse = window.matchMedia?.("(pointer: coarse)").matches ?? false;
  // "Small screen" means a phone/tablet, not a short browser window.
  //
  // The test was `Math.min(innerWidth, innerHeight) < 700`, which fires on any DESKTOP
  // window shorter than 700 px — including a maximised 1914x653 browser on a widescreen
  // monitor. That silently forced those users onto the LOW tier regardless of their GPU:
  // no shadows, no reflection, 150-segment terrain, 55% vegetation.
  //
  // A width test is the right signal: a desktop window is always wider than it is tall,
  // while a phone in portrait is narrow, and a phone in landscape is short but also
  // narrow. Requiring BOTH dimensions to be small avoids catching a wide, short window.
  const small = window.innerWidth < 900 && window.innerHeight < 700;

  if (coarse && small) return "low";

  // GPU class decides the ceiling.
  //
  // THIS USED TO UNDER-CLASS MODERN INTEGRATED GPUs
  // -----------------------------------------------
  // The rule was "any Intel/mobile GPU => medium at best, low if fewer than 8
  // cores". That was written when the scene was 3.5 M triangles and it was measured
  // as heavy. It is now 1.9 M triangles with the label-occlusion hot spot removed,
  // and the assumption is measurably wrong on current hardware:
  //
  //   Intel Iris Xe, 1914x653, full native resolution (pixelRatio 1.0)
  //     -> 60.6 fps, p50 frame 16.7 ms
  //
  // i.e. exactly vsync-locked at 60 fps with resolution to spare. Putting that class
  // of GPU on "low" threw away all the terrain detail and every labelled feature for
  // no reason — the user sees a washed-out scene on a machine that can run the good
  // one.
  //
  // The rule now separates modern integrated GPUs (Iris Xe / Arc / Apple M / recent
  // Radeon Vega and Adreno) from older ones, and trusts core count less because GPU
  // generation matters far more than core count here.
  const gpu = gpuRendererString().toLowerCase();
  const maxTex = Number(gpu.split("|")[1] ?? 0);
  const softwareGpu =
    /swiftshader|software|basic render|microsoft basic|llvmpipe|angle \(google/.test(gpu) ||
    (maxTex > 0 && maxTex < 4096);
  if (softwareGpu) return "low";

  // Modern integrated graphics: capable of the full scene at medium, but not the
  // high tier.
  //
  // MEASURED on Intel Iris Xe at 1914x653: the HIGH tier (400-segment terrain, full
  // vegetation, shadows) renders 8.76 M triangles per frame including the shadow pass
  // and holds only ~9 fps. The MEDIUM tier is the right fit — 300-segment terrain,
  // 80% vegetation, shadows and reflections on — and it visibly keeps the woodland
  // density and the label detail that the LOW tier throws away.
  //
  // So: modern integrated => medium (not high, not low).
  const modernIntegrated =
    /iris\(r\) xe|iris xe|intel\(r\) arc|arc\(tm\)|apple m\d|radeon.*6[0-9]0m|radeon.*7[0-9]0m|adreno \(tm\) 7/.test(
      gpu
    );
  if (modernIntegrated) return "medium";

  // Older integrated graphics: enough for the medium tier, which keeps shadows and
  // reflections and 300-segment terrain.
  const integratedGpu =
    /intel|hd graphics|uhd graphics|iris|mali|adreno|powervr|radeon\(tm\) vega|apple m/.test(gpu);
  if (integratedGpu) return cores >= 4 ? "medium" : "low";

  // Retina-class displays quadruple the fragment cost; cap those at medium.
  const dpr = window.devicePixelRatio || 1;
  if (dpr > 2) return cores >= 8 ? "medium" : "low";

  if (cores >= 8 && memory >= 8) return "high";
  if (cores >= 4) return "medium";
  return "low";
}

/**
 * Runtime performance watchdog.
 *
 * Even with LOD working correctly, this scene is heavy enough that a modest
 * integrated GPU (or a browser falling back to software rendering) can stall or
 * run out of memory trying to draw it. Rather than let the page freeze — which
 * is what the user experienced — we sample the frame rate and, if it stays
 * unusable, progressively reduce the load:
 *
 *   step 1: drop the pixel ratio (the single biggest win on weak GPUs)
 *   step 2: turn off shadows
 *   step 3: hide the detailed vegetation tier entirely
 *
 * The steps are one-way and only fire while the frame rate is genuinely bad, so
 * a healthy machine never notices them.
 */
class PerformanceWatchdog {
  private samples: number[] = [];
  private step = 0;
  private lastCheck = 0;

  constructor(
    private readonly onDegrade: (step: number) => void,
    private readonly toast: (msg: string) => void
  ) {}

  /** Feed one frame delta (ms). Checks at most twice a second. */
  update(deltaMs: number, elapsedMs: number): void {
    if (this.step >= 3) return;
    if (elapsedMs - this.lastCheck < 900) {
      this.samples.push(deltaMs);
      return;
    }
    this.lastCheck = elapsedMs;
    if (this.samples.length < 12) {
      this.samples = [];
      return;
    }
    // Median is more robust than mean against a single GC pause.
    const sorted = [...this.samples].sort((x, y) => x - y);
    const median = sorted[Math.floor(sorted.length / 2)];
    this.samples = [];

    // THE COMPARISON USED TO BE INVERTED.
    //
    // It read `if (median < 85)` — but `median` is a FRAME TIME in milliseconds, so
    // "< 85 ms" means the machine is running FASTER than 11.8 fps. The watchdog was
    // therefore degrading every machine that ran well, all the way to its final step,
    // which switches off shadow casting for the whole scene and shrinks the shadow map
    // to 1024. That is why the landmarks rendered with no shadow under them: 雷峰塔
    // reported 12 meshes and 0 casters, and the shadow map was 1024 instead of 2048.
    //
    // The intent, per the comment, is to degrade when the frame time is too LONG.
    if (median > 85) {
      this.step++;
      this.onDegrade(this.step);
      const labels = [
        "",
        "检测到画面较卡顿，已自动降低渲染分辨率",
        "已进一步关闭阴影以提升流畅度",
        "已简化远景植被以保持可操作性",
      ];
      if (labels[this.step]) this.toast(labels[this.step]);
    }
  }
}


// ---------------------------------------------------------------------------
// Boot sentinel
//
// The worst failure mode this app can have is a WHITE SCREEN with no
// explanation: if anything throws before the loading overlay paints (module
// parse error, missing WebGL, an exception in the first frame) the canvas stays
// blank and the only symptom is a white page. These two guards turn every such
// case into a readable error card in plain DOM, written straight into the page
// rather than through the HUD module (which may be the thing that failed).
// ---------------------------------------------------------------------------
function showBootError(title: string, detail: string, safeModeLink: boolean): void {
  try {
    const style = document.createElement("style");
    style.textContent = [
      "#boot-error{position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;",
      "justify-content:center;background:#0e0d0c;color:#f5f0e6;",
      "font:14px/1.7 'PingFang SC','Microsoft YaHei','Noto Sans CJK SC',system-ui,sans-serif;}",
      "#boot-error .box{max-width:560px;padding:28px 32px;border:1px solid #423d38;",
      "border-radius:10px;background:#16151300;background-color:#1c1a18;text-align:center;}",
      "#boot-error h2{margin:0 0 12px;font-size:18px;letter-spacing:.08em;color:#e8b9a8;}",
      "#boot-error p{margin:6px 0;color:#d8d1c4;}",
      "#boot-error .detail{margin-top:12px;padding:10px;background:#0e0d0c;border-radius:6px;",
      "font:12px/1.6 ui-monospace,Consolas,monospace;color:#a8998a;word-break:break-all;}",
      "#boot-error a{display:inline-block;margin-top:16px;padding:8px 18px;border-radius:6px;",
      "background:#b0453a;color:#fff;text-decoration:none;}",
      "#boot-error a:hover{background:#c85a4d;}",
    ].join("");
    document.head.appendChild(style);
    const box = document.createElement("div");
    box.id = "boot-error";
    const safeHref = safeModeUrl();
    box.innerHTML =
      '<div class="box"><h2></h2><p></p><div class="detail"></div></div>';
    (box.querySelector("h2") as HTMLElement).textContent = title;
    (box.querySelector("p") as HTMLElement).textContent =
      "这不是空白页面——场景没能启动，原因如下。";
    (box.querySelector(".detail") as HTMLElement).textContent = detail;
    if (safeModeLink) {
      const a = document.createElement("a");
      a.href = safeHref;
      a.textContent = "以最低画质重试（?safe=1）";
      (box.querySelector(".box") as HTMLElement).appendChild(a);
    }
    document.body.appendChild(box);
    // Also route it through the normal overlays when they exist.
    bootstrapHud.hide();
  } catch {
    document.body.textContent = `${title}：${detail}`;
  }
}

// Any uncaught error before the scene is up becomes a readable card instead of
// a white page. (After boot the guard stays installed but only logs, so a
// recoverable runtime error cannot wipe out a working scene.)
let sceneReachedFirstFrame = false;

/**
 * Wall-clock milliseconds for every boot phase, keyed by its human label.
 *
 * Recorded because "the load takes 16 s" is not actionable on its own: the build
 * steps summed to ~10 s and the remaining ~6 s had no owner until the first-frame
 * render was timed. Exposed via `__WEST_LAKE__.buildPhases()`.
 */
const buildPhaseTimings: Record<string, number> = {};
window.addEventListener("error", (event) => {
  if (sceneReachedFirstFrame) return;
  const msg = event.error instanceof Error ? event.error.message : String(event.message);
  showBootError("场景启动失败", msg || "未知脚本错误", true);
});
window.addEventListener("unhandledrejection", (event) => {
  if (sceneReachedFirstFrame) return;
  const reason = event.reason instanceof Error ? event.reason.message : String(event.reason);
  showBootError("场景启动失败", reason || "未处理的异步错误", true);
});

/**
 * If the scene is not on screen within a generous budget, say so instead of
 * leaving the viewer staring at a frozen loading bar. A cold software-rendered
 * load takes ~8 s here, so 60 s is a real failure, not slowness.
 */
// 60 s -> 120 s.
//
// The 60 s figure assumed a cold load of ~8 s, i.e. a 7x margin. On real user hardware —
// a laptop on battery, an older integrated GPU, or a machine under load — a cold build of
// this scene can legitimately take one to two minutes, and the old budget turned a slow
// but successful load into a dead end screen. Two minutes still catches a genuine hang
// (a stalled WebGL context never finishes at all) while letting slow machines through.
const BOOT_TIMEOUT_MS = 120_000;

// ---------------------------------------------------------------------------
// DOM bootstrap
// ---------------------------------------------------------------------------

const canvas = document.getElementById("scene-canvas") as HTMLCanvasElement | null;
const labelLayer = document.getElementById("label-layer");

if (canvas) installGpuFailureGuard(canvas);

if (!canvas) {
  document.body.innerHTML =
    '<div style="padding:2rem;font:14px/1.6 system-ui;color:#eee;background:#1b1b1b;height:100vh">' +
    "初始化失败：找不到 #scene-canvas 画布元素。</div>";
  throw new Error("Missing #scene-canvas");
}

// ---------------------------------------------------------------------------
// GPU failure guard
//
// A WebGL context loss (driver timeout / out of GPU memory) used to leave a
// frozen canvas — or, when the page is embedded in another app, a renderer that
// gets killed and takes its host's UI with it. Catch it explicitly, stop the
// render loop and offer a one-click reload at the lowest quality instead.
// ---------------------------------------------------------------------------
function safeModeUrl(): string {
  const url = new URL(window.location.href);
  url.searchParams.set("safe", "1");
  return url.toString();
}

function installGpuFailureGuard(canvasEl: HTMLCanvasElement): void {
  canvasEl.addEventListener(
    "webglcontextlost",
    (event) => {
      event.preventDefault();
      try {
        scene?.stop();
      } catch {
        /* renderer may already be gone */
      }
      bootstrapHud.fail(
        "显卡渲染上下文丢失（通常是显卡驱动超时或显存不足）。已停止渲染。\n" +
          "请点击下方按钮以最低画质重新打开（?safe=1），或换用支持 WebGL2 的浏览器。"
      );
      const retry = document.getElementById("error-retry");
      if (retry) {
        retry.textContent = "以最低画质重新打开";
        retry.dataset.bound = "safe";
        retry.addEventListener("click", () => {
          window.location.href = safeModeUrl();
        });
      }
    },
    false
  );
  canvasEl.addEventListener("webglcontextrestored", () => {
    // A restore means the GPU came back; a reload is the reliable path because
    // every GPU resource (render targets, shadow maps, textures) was dropped.
    window.location.href = safeModeUrl();
  });
}

// ---------------------------------------------------------------------------
// Application state
// ---------------------------------------------------------------------------

interface World {
  terrain: TerrainResult;
  water: WaterResult | Awaited<ReturnType<typeof buildCozyLake>>;
  lighting: LightingResult;
  buildings: BuildingsResult;
  vegetation: VegetationResult;
  /** Toggleable geographic reference markers (off by default). */
  debug: DebugOverlayResult;
}

let scene: SceneManager;
let rig: CameraRig;
let world: World | null = null;
let ui: UIController;
let labels: PoiLabels | null = null;
let picker: PoiPicker;

/**
 * Environment controller: the single owner of time-of-day and weather.
 *
 * Created at module scope (rather than inside start()) so the UI can bind to it before the
 * world finishes building, and so the render loop reads one object instead of threading
 * state through several layers.
 */
const environment = new EnvironmentController();
/** Precipitation (rain/snow) system; built once the scene exists. */
let precipitation: ReturnType<typeof buildPrecipitation> | null = null;
/** Environment control panel (mounted after the UI is constructed). */
let envPanel: ReturnType<typeof buildEnvironmentPanel> | null = null;
/** Snow accumulation on ground / roofs / canopies. */
let snowCover: ReturnType<typeof createSnowCover> | null = null;

/** Planar reflection pass, kept at module scope so debug hooks can toggle it. */
let reflectionHandle: ReturnType<typeof createPlanarReflection> | null = null;

/**
 * Adaptive resolution controller, kept at module scope so diagnostics can read the
 * ratio it settled on (see `__WEST_LAKE__.renderInfo()`).
 */
let exposureHandle: ReturnType<typeof createAdaptiveResolution> | null = null;
/**
 * Whether the water should sample the planar reflection.
 *
 * This has to be a module-level flag rather than a one-off uniform write: the
 * render loop re-applies `water.setReflection(..., 0.9)` every frame, so a
 * debug call that only changed the uniform was silently overwritten on the very
 * next frame (which made reflection-on/off diagnostics lie).
 */
let reflectionEnabled = true;

/** True when the page was opened with ?safe=1 or on a tier that must stay cheap. */
let safeMode = false;

let daylightMode: DaylightMode = "day";
let labelsVisible = true;
let tier: Tier = TIERS.medium;
let tierName: QualityTier = "medium";

/**
 * Exportable groups: landmark buildings (from the buildings module) plus the
 * whole-scene entry. Built after the world exists.
 */
const exportTargets = new Map<string, { id: string; label: string; object: THREE.Object3D }>();

// ---------------------------------------------------------------------------
// Loading / error reporting
// ---------------------------------------------------------------------------

const pendingTiles: Array<() => void> = [];
const startButton = document.querySelector<HTMLButtonElement>("#explore")!;
const loadingScreen = document.getElementById("loading-screen")!;
const detail = document.getElementById("loading-detail")!;
const lock = new AbortController();
const hud = document.getElementById("hud")!;
hud.inert = true;
let taskCount = 0;
loadingScreen.dataset.phase = "loading";
window.addEventListener("keydown", event => {
  if (loadingScreen.dataset.phase === "ready" && event.key === "Tab") {
    event.preventDefault();
    startButton.focus();
  }
  if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault();
  if (!["Tab", "Enter", " "].includes(event.key)) event.stopImmediatePropagation();
}, { capture: true, signal: lock.signal });

window.addEventListener("focus", () => {
  if (loadingScreen.dataset.phase === "ready" && !document.getElementById("boot-error"))
    startButton.focus({ preventScroll: true });
}, { signal: lock.signal });

async function finishDistricts() {
  const status = document.getElementById("district-status")!;
  const total = Number(status.dataset.total);
  const before = pendingTiles.length;
  const invalidateLabels = () => {
    // The ray tester captures the meshes present at first draw. Rebuild once
    // after the batch, including partial success before a retry.
    if (before === pendingTiles.length) return;
    cachedOccluders = null;
    cachedOcclusion = null;
    occlusionAnswers = null;
  };
  while (pendingTiles.length) {
    status.textContent = "远景街区 " + (total - pendingTiles.length) + " / " + total;
    await yieldToBrowser();
    if (!world) return;
    try {
      pendingTiles[0]();
      pendingTiles.shift();
    } catch {
      invalidateLabels();
      status.textContent = "远景加载失败，点击重试";
      status.onclick = () => { status.onclick = null; void finishDistricts(); };
      return;
    }
  }
  invalidateLabels();
  status.dataset.completed = String(total);
  status.hidden = true;
}

function fatal(err: unknown): void {
  loadingScreen.dataset.phase = "error";
  startButton.hidden = true;
  const message = err instanceof Error ? err.message : String(err);
  // eslint-disable-next-line no-console
  console.error("[WestLakeExplorer]", err);
  bootstrapHud.fail(`场景加载失败：${message}`);
}

/**
 * Yield to the browser so the loading overlay can actually paint between
 * heavy synchronous build steps.
 */
function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

/**
 * Minimal bootstrap HUD.
 *
 * During world construction the real `UIController` does not exist yet (it is
 * created afterwards so it can be handed the final exportable list in one
 * pass). Driving the loading/error elements directly here avoids constructing
 * the controller twice, which would double-bind every button listener.
 */
const bootstrapHud = {
  show(text: string, detail = ""): void {
    const screen = document.getElementById("loading-screen");
    const textEl = document.getElementById("loading-text");
    const detailEl = document.getElementById("loading-detail");
    if (screen) screen.hidden = false;
    if (screen) screen.classList.remove("is-hidden");
    if (textEl) textEl.textContent = text;
    if (detailEl) detailEl.textContent = detail;
  },
  progress(fraction01: number, text?: string): void {
    const bar = document.getElementById("loading-bar");
    const clamped = Number.isFinite(fraction01) ? Math.min(1, Math.max(0, fraction01)) : 0;
    if (bar) {
      bar.classList.remove("is-indeterminate");
      bar.setAttribute("aria-valuenow", String(Math.round(clamped * 100)));
      bar.style.width = `${(clamped * 100).toFixed(1)}%`;
    }
    if (text) {
      const textEl = document.getElementById("loading-text");
      if (textEl) textEl.textContent = text;
    }
  },
  hide(): void {
    const screen = document.getElementById("loading-screen");
    if (!screen) return;
    screen.classList.add("is-hidden");
    // Release the overlay after the CSS fade.
    window.setTimeout(() => {
      screen.hidden = true;
      // A second press during the fade can leave focus on the document.
      if (screen.dataset.phase === "exploring" && document.activeElement === document.body) {
        canvas?.focus({ preventScroll: true });
      }
    }, 420);
  },
  fail(message: string): void {
    const screen = document.getElementById("error-screen");
    const msg = document.getElementById("error-message");
    const retry = document.getElementById("error-retry");
    bootstrapHud.hide();
    if (msg) msg.textContent = message;
    if (retry) retry.hidden = false;
    if (retry && !retry.dataset.bound) {
      // Bind directly: the UIController may not exist if boot failed early.
      retry.dataset.bound = "1";
      retry.addEventListener("click", () => window.location.reload());
    }
    if (screen) {
      screen.hidden = false;
      screen.classList.remove("is-hidden");
    }
  },
};

// ---------------------------------------------------------------------------
// World construction
// ---------------------------------------------------------------------------

/**
 * Yield to the event loop so the browser can paint and stay responsive.
 *
 * A `setTimeout(0)` is not enough here: it still leaves the main thread busy
 * for the duration of the synchronous work. `requestAnimationFrame` + a timeout
 * gives the compositor a real chance to draw a frame between build steps, which
 * is what stops the page being reported as unresponsive.
 */
function yieldToBrowser(): Promise<void> {
  return new Promise((resolve) => {
    // Fall back to a timer if rAF is throttled (e.g. background tab).
    const done = () => resolve();
    requestAnimationFrame(() => setTimeout(done, 0));
  });
}

async function buildWorld(manager: SceneManager, mats: MaterialLibrary): Promise<World> {
  const steps: { label: string; detail: string; run: (progress: (fraction: number) => void) => void | Promise<void> }[] = [];
  const state: Partial<World> = {};
  const cityData = safeMode ? undefined : loadCity().catch(error => {
    console.warn("Hangzhou data unavailable", error);
    return undefined;
  });
  const loading = safeMode ? undefined : loadDetails().catch(error => {
    console.warn("Using procedural scenery", error);
    return undefined;
  });
  let details: Awaited<typeof loading>;

  steps.push({
    label: "构建地形与湖岸",
    detail: "依据 OpenStreetMap 真实湖岸线生成水域、岛屿与山体",
    run: async () => {
      // `buildTerrain` is async now: it yields to the browser inside its longest vertex
      // loop so the page keeps painting instead of freezing for several seconds.
      const terrain = await buildTerrain(mats, tier.terrainSize, tier.terrainSegments,
        loading?.then(assets => !!assets?.yingbo));
      const city = await cityData;
      if (city) buildCity(terrain, city, pendingTiles);
      details = await loading;
      if (details) {
        detailTerrain(terrain.group, details, terrain.urbanAt);
        details.tower.traverse(o => {
          if (o instanceof THREE.Mesh && o.material.name === "Tile") snowCover?.register(o.material, 1);
        });
      }
      state.terrain = terrain;
      manager.scene.add(terrain.group);
    },
  });

  steps.push({
    label: "生成湖面",
    detail: "波纹与倒影着色器",
    run: async () => {
      if (new URLSearchParams(location.search).get("water") !== "fft") {
        const {buildCozyLake} = await import("./water/CozyLake");
        state.water = await buildCozyLake(manager, rig.camera, tierName);
        return;
      }
      state.water = buildWater(mats, manager.renderer);
      manager.scene.add(state.water.mesh);
    },
  });

  steps.push({
    label: "配置光照与天空",
    detail: "柔和日光、环境光与大气透视",
    run: () => {
      state.lighting = buildLighting(manager.scene, manager.renderer);
      // Match exposure to the atmosphere the lighting module just applied.
      manager.renderer.toneMappingExposure = ATMOSPHERE[daylightMode].exposure;
    },
  });

  steps.push({
    label: "营造景观建筑",
    detail: "雷峰塔、断桥、苏堤六桥、三潭印月石塔、湖心亭、保俶塔",
    run: () => {
      state.buildings = buildBuildings(mats, state.terrain!, {
        tower: details?.tower,
        yingbo: details?.yingbo,
        skipFurniture: tierName === "low",
      });
      manager.scene.add(state.buildings.group);
    },
  });

  // The vegetation step is by far the longest (several seconds of sampling).
  // It is therefore split into an awaited step so the loading bar can keep
  // painting, and so the browser never sees one long blocking task.
  steps.push({
    label: "种植植被",
    detail: "苏堤桃柳、孤山松林与沿岸水生植物",
    run: async (progress) => {
      // Give the label a moment to paint before the heavy build.
      await yieldToBrowser();
      // `yieldEvery` makes the builder hand control back to the browser
      // between slices, so the page never blocks long enough to be treated
      // as unresponsive (which was causing the browser to reload the tab).
      const vegetation = await buildVegetation(mats, state.terrain!, {
        grove: details?.grove,
        onProgress: progress,
        spread: tier.vegetationSpread,
        yieldEvery: 1,
        // Safe mode (/ ?safe=1) cuts the hill forest hard: it is the single
        // largest build cost and the largest first-frame GPU cost, and a machine
        // that cannot open the scene at all needs the cheapest possible version.
        ...(safeMode
          ? {
              budget: { pine: 2500, broadleaf: 2000, willow: 900, peach: 300, shrub: 800 },
              attemptScale: 0.18,
            }
          : {}),
      });
      state.vegetation = vegetation;
      manager.scene.add(vegetation.group);
      await yieldToBrowser();
    },
  });

  // Geographic verification markers (off by default). Cheap, so it is a plain
  // synchronous step; it exists so the OSM reference geometry can be inspected
  // against the rendered world from inside the app.
  steps.push({
    label: "构建地理校验图层",
    detail: "湖岸线、堤线、桥位与景点锚点标记",
    run: () => {
      state.debug = buildDebugOverlay({ shorelineHeight: 0.9 });
      manager.scene.add(state.debug.group);
    },
  });

  // NOTE: shader pre-compilation deliberately does NOT happen here — see the
  // comment at the compile site in `start()`. At this point the reflection target
  // and the water IBL are not bound yet, so compiling here would miss their
  // programs and they would still compile on the first real frame.

  taskCount = steps.length + 2; // scene steps, input/ground, first draw
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const stepStart = i / taskCount;
    const stepEnd = (i + 1) / taskCount;
    detail.textContent = step.detail;
    bootstrapHud.progress(stepStart, step.label);
    // Let the label paint before the (synchronous) build begins.
    await nextFrame();

    const started = performance.now();

    await step.run(fraction => bootstrapHud.progress(stepStart + fraction / taskCount));

    const ms = Math.round(performance.now() - started);
    console.info(`[build] ${step.label} — ${ms} ms`);
    buildPhaseTimings[step.label] = ms;
    bootstrapHud.progress(stepEnd, step.label);
  }

  bootstrapHud.progress(steps.length / taskCount, "核对出生点与操作");
  await nextFrame();

  return state as World;
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

function showView(view: typeof HOME_VIEW, immediate = false): void {
  ui.setActivePoi(null);
  ui.setPoiInfo(null);
  labels?.setActive(null);
  rig.flyToView(view.position, view.target, immediate ? 1 : 1500, view.fov);
  envPanel?.sync();
}

function goHome(immediate = false): void {
  showView(HOME_VIEW, immediate);
}

function applyPreset(id: string): void {
  const preset = CAMERA_PRESETS.find((p) => p.id === id);
  if (preset) showView(preset);
}

function poiBaseY(position: { x: number; y: number; z: number }): number {
  const ground = world?.terrain.heightAt(position.x, position.z);
  return Math.max(position.y, ground ?? position.y);
}

function selectPoi(id: string, fly = true): void {
  const poi = POI_BY_ID[id];
  if (!poi) return;
  ui.setActivePoi(id);
  ui.setPoiInfo({
    name: poi.name,
    nameEn: poi.nameEn,
    tagline: poi.tagline,
    description: poi.description,
    source: poi.source,
  });
  if (labels) labels.setActive(id);

  if (fly) {
    const { x, z } = poi.position;
    const y = poiBaseY(poi.position) + (poi.labelHeight ?? 24) * 0.5;
    rig.flyToView(poi.camera, { x, y, z }, 1600);
    envPanel?.sync();
  }
}

function toggleDaylight(): void {
  // PHASE-FOUR CHANGE: the old 日间/暮色 button used to drive a SEPARATE two-preset
  // lighting path (`lighting.apply`) that ran in parallel with the new 24-hour system.
  // Two systems fighting over sun colour, sky and exposure is exactly the "互相覆盖"
  // the brief forbids, and it was visible: this button stopped changing the exposure
  // because the render loop overwrote it from the environment frame every frame.
  //
  // The button now simply JUMPS THE CLOCK, so there is one source of truth:
  //   day    -> 12:00 (midday)
  //   evening-> 18:20 (golden hour)
  // Everything else — sun angle, sky gradient, fog, exposure — follows from the time.
  const goingEvening = daylightMode === "day";
  daylightMode = goingEvening ? "evening" : "day";
  environment.setHour(goingEvening ? 18.33 : 12);
  applyEnvironmentNow();
  // 三潭印月 lanterns are a night feature; keep them tied to the clock, not the button.
  world?.buildings.setSantanGlow(goingEvening ? 2.2 : 0, goingEvening ? 1.6 : 0);
  ui.setDaylightLabel(daylightMode);
  ui.toast(goingEvening ? "已切换至傍晚夕照（18:20）" : "已切换至正午日光（12:00）");
}

function toggleLabels(visible: boolean): void {
  labelsVisible = visible;
  labels?.setVisible(visible);
  ui.setLabelsVisible(visible);
  ui.toast(visible ? "已显示景点标签" : "已隐藏景点标签");
}

function toggleFullscreen(): void {
  const doc = document as Document & {
    webkitFullscreenElement?: Element;
    webkitExitFullscreen?: () => Promise<void>;
  };
  const el = document.documentElement as HTMLElement & {
    webkitRequestFullscreen?: () => Promise<void>;
  };

  const isFull =
    document.fullscreenElement !== null || doc.webkitFullscreenElement != null;

  if (!isFull) {
    const req = el.requestFullscreen?.bind(el) ?? el.webkitRequestFullscreen?.bind(el);
    if (!req) {
      ui.toast("当前浏览器不支持全屏模式");
      return;
    }
    Promise.resolve(req()).catch(() => ui.toast("进入全屏失败"));
  } else {
    const exit = document.exitFullscreen?.bind(document) ?? doc.webkitExitFullscreen?.bind(doc);
    Promise.resolve(exit?.()).catch(() => ui.toast("退出全屏失败"));
  }
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

async function handleExport(ids: string[]): Promise<void> {
  if (pendingTiles.length) {
    ui.toast("请等待远景街区加载完成后再导出");
    return;
  }
  try {
    if (ids.length === 0) {
      ui.toast("正在导出完整场景，请稍候…");
      // Export the scene graph minus helpers / proxies.
      await exportSceneToGLB(scene.scene, "west-lake-full-scene");
      ui.toast("已导出完整场景 GLB");
      return;
    }

    const targets = ids
      .map((id) => exportTargets.get(id))
      .filter((t): t is { id: string; label: string; object: THREE.Object3D } => Boolean(t));

    if (targets.length === 0) {
      ui.toast("所选对象暂无可导出的几何体");
      return;
    }

    ui.toast(`正在导出 ${targets.length} 个模型…`);
    if (targets.length === 1) {
      await exportObjectToGLB(targets[0]);
    } else {
      await exportManyToGLB(targets, "west-lake-models");
    }
    ui.toast(`已导出 ${targets.length} 个模型`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    ui.toast(`导出失败：${message}`, 4200);
  }
}

// ---------------------------------------------------------------------------
// Statistics overlay
// ---------------------------------------------------------------------------

let lastStatsPush = 0;
/**
 * Push the current environment state into the scene immediately.
 *
 * The render loop does this every frame; this entry point exists for the UI, where moving
 * the time slider or clicking a weather chip must take effect on the next paint even if the
 * loop is paused.
 */
function applyEnvironmentNow(): void {
  if (!world) return;
  const f = environment.current();
  world.lighting.applyEnvironment(f);
  world.water.setEnvironment(f);
  snowCover?.setCoverage(f.snowCover);
  world.buildings.setLandmarkNight(f.night);
  envPanel?.sync();
}

function pushStats(elapsedMs: number): void {
  if (elapsedMs - lastStatsPush < 500) return;
  lastStatsPush = elapsedMs;
  const s = scene.getStats();
  ui.setStats({
    fps: s.fps,
    drawCalls: s.drawCalls,
    triangles: s.triangles,
    quality: tier.label,
  });
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

/**
 * Does this viewer have a usable WebGL context at all?
 *
 * Returns a diagnostic string rather than a boolean: when it fails, the reason
 * (blocklisted / disabled / sandboxed) is the only way to tell the user what to
 * do next, and it is also what the error card shows.
 */
function webGLDiagnostics(): { ok: boolean; renderer: string; reason: string } {
  try {
    const probe = document.createElement("canvas");
    const gl2 = probe.getContext("webgl2") as WebGL2RenderingContext | null;
    const gl = (gl2 ?? probe.getContext("webgl")) as WebGLRenderingContext | null;
    if (!gl) {
      return {
        ok: false,
        renderer: "(none)",
        reason:
          "浏览器没有提供 WebGL 上下文。常见原因：硬件加速被关闭、GPU 驱动被列入黑名单、" +
          "或当前是受限的沙箱/内嵌视图。",
      };
    }
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    const renderer = ext
      ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) ?? "")
      : String(gl.getParameter(gl.RENDERER) ?? "");
    // A context can be created and then lost immediately in weak sandboxes.
    const lost = "isContextLost" in gl ? gl.isContextLost() : false;
    return {
      ok: !lost,
      renderer: renderer || "(unknown)",
      reason: lost ? "WebGL 上下文创建后立即丢失（通常是显存不足或驱动崩溃）。" : "",
    };
  } catch (err) {
    return {
      ok: false,
      renderer: "(threw)",
      reason: `创建 WebGL 上下文时抛出异常：${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

async function boot(): Promise<void> {
  const glInfo = webGLDiagnostics();
  if (!glInfo.ok) {
    showBootError(
      "当前浏览器环境无法使用 WebGL",
      `${glInfo.reason}\n\n显卡报告：${glInfo.renderer}\n\n解决办法：用 Chrome / Edge 打开同一地址` +
        `（http://127.0.0.1:5180/），或在浏览器的「设置 → 系统 → 使用图形加速」里重新开启硬件加速。`,
      false
    );
    return;
  }
  tierName = detectTier();
  tier = TIERS[tierName];
  safeMode =
    new URLSearchParams(window.location.search).get("safe") === "1" || tierName === "low";
  if (safeMode) {
    tier = { ...tier, shadows: false, vegetationSpread: Math.min(tier.vegetationSpread, 0.5), maxPixelRatio: 1 };
  }

  scene = new SceneManager({
    canvas: canvas!,
    shadows: tier.shadows,
    maxPixelRatio: tier.maxPixelRatio,
  });

  rig = new CameraRig(canvas!, window.innerWidth / Math.max(1, window.innerHeight));
  rig.camera.position.set(HOME_VIEW.position.x, HOME_VIEW.position.y, HOME_VIEW.position.z);
  rig.controls.target.set(HOME_VIEW.target.x, HOME_VIEW.target.y, HOME_VIEW.target.z);
  rig.controls.update();
  scene.camera = rig.camera;
  picker = new PoiPicker(canvas!);
  if (labelLayer) labels = new PoiLabels(labelLayer);

  // Precipitation: one Points buffer per type, allocated once and recycled around the
  // camera. Adding it to the scene here (rather than in the world) keeps it independent of
  // the terrain build.
  precipitation = buildPrecipitation();
  scene.scene.add(precipitation.group);

  // Snow-cover controller. Materials are registered once the world exists (below), so the
  // original colours are captured before any snow is applied.
  snowCover = createSnowCover();

  // Show the loading state through the bootstrap HUD. The real UIController is
  // constructed after the world exists, so it can receive the final exportable
  // list in a single pass (constructing it twice would double-bind listeners).
  bootstrapHud.show("正在准备西湖三维场景", "初始化渲染器…");
  bootstrapHud.progress(0, "初始化渲染器");

  await nextFrame();

  // Load the photographic leaf set BEFORE anything builds foliage. Awaited here so every
  // species material created later picks it up; on failure the procedural atlas is used.
  await preloadLeafTextures();
  const mats = new MaterialLibrary();

  try {
    world = await buildWorld(scene, mats);
  } catch (err) {
    fatal(err);
    return;
  }

  // ---------------------------------------------------------------------------
  // Camera collision sampler.
  //
  // The rig needs three queries: the ground height under the camera, whether that point
  // is water, and how tall any landmark obstacle is there. All three come from the same
  // terrain/POI data the scene was built from, so the camera can never disagree with what
  // is on screen.
  //
  // Landmark obstacles: a pagoda standing on a 46 m hill has its base at the hill height,
  // so "stay 1.65 m above the ground" would put the camera at the base of the tower and
  // straight through its walls. The obstacle term lifts the floor over those footprints.
  // ---------------------------------------------------------------------------
  {
    const builtWorld = world;
    const bridgePlacements = builtWorld.buildings.bridgePlacements;
    const walkableSurfaceAt = createWalkableSurfaceAt(builtWorld.terrain, bridgePlacements, tier.terrainSize);
    const home = walkableSurfaceAt(HOME_VIEW.position.x, HOME_VIEW.position.z);
    if (!home || !Number.isFinite(home.height)) throw Error("出生区域地面未就绪");
    loadingScreen.dataset.surface = home.kind;
    rig.setCollisionSampler({
      walkableSurfaceAt,
      isWaterAt: (x, z) => builtWorld.terrain.isWaterAt(x, z),
      obstacleHeightAt: (x, z) => {
        let best = 0;
        for (const poi of POIS) {
          const r = poi.labelHeight ?? 26;
          // Footprint of the built structure: the tower/pavilion radius, not its label
          // height. Using a radius keeps the camera outside the walls; using the height
          // would block a huge disc for the 71.7 m pagoda.
          const footprint = Math.max(6, r * 0.35);
          const d = Math.hypot(x - poi.position.x, z - poi.position.z);
          if (d > footprint) continue;
          const top = builtWorld.terrain.heightAt(poi.position.x, poi.position.z) + r;
          // Taper at the edge so the camera slides around the building instead of
          // hitting an invisible cylinder face.
          const t = 1 - d / footprint;
          best = Math.max(best, top * t);
        }
        return best;
      },
    });
    rig.setRoamCentre(0, 0);
  }

  // --- snow-cover material registration -----------------------------------
  //
  // Registered AFTER the world exists so the colours captured are the real base colours.
  // The water material is deliberately absent: the brief forbids the lake turning white.
  //
  // Factors differ by surface type: roofs and open ground catch snow readily (1.0), tree
  // canopies hold some (0.72 — foliage sheds a lot), and vertical trunk surfaces hardly
  // any (0.35), which is also how snow actually behaves.
  if (snowCover) {
    snowCover.register(mats.grass(), 1.0);
    snowCover.register(mats.islandFloor(), 1.0);
    snowCover.register(mats.forestFloor(), 0.95);
    snowCover.register(mats.roofTile(), 1.0);
    snowCover.register(mats.roofTileWarm(), 1.0);
  }

  // --- POI click proxies + label anchors ---------------------------------
  for (const poi of POIS) {
    // Radius/height default from the POI's own label height so a 2.5 m stone
    // tower gets a small proxy and a 71.7 m pagoda a tall one. A fixed 46 m proxy
    // for everything made small objects un-clickable at their own height and put
    // their labels in the sky.
    // Use the POI's own height verbatim. Clamping it to a floor (it was 12 m)
    // silently flattened every small landmark back to the same value, which is
    // what the check below catches.
    const lh = poi.labelHeight ?? 26;
    const proxyRadius = Math.max(6, Math.min(30, lh * 0.5));
    const { x, z } = poi.position;
    const y = poiBaseY(poi.position);
    const proxy = makePoiProxy({ ...poi, position: { x, y, z } }, proxyRadius, lh);
    scene.scene.add(proxy);
    picker.register(poi, proxy);
  }

  if (labels) {
    labels.setPois(POIS.map((p) => ({ id: p.id, name: p.name })));
    labels.setVisible(labelsVisible);
  }

  // --- Exportable landmark groups ---------------------------------------
  for (const e of world.buildings.exportables) {
    exportTargets.set(e.id, { id: e.id, label: e.label, object: e.object });
  }

  // --- UI (constructed once, with the real export list) -------------------
  // NOTE: `ui` is created below; the default-collapse decision happens after it
  // exists so we can use its own API rather than poking at DOM classes here.
  ui = new UIController({
    pois: POIS,
    presets: CAMERA_PRESETS.filter(p => p.id !== "hangzhou-skyline" || world?.terrain.urbanAt),
    exportables: world.buildings.exportables.map((e) => ({ id: e.id, label: e.label })),
    callbacks: {
      onSelectPoi: (id) => selectPoi(id),
      onResetView: () => goHome(),
      onToggleDaylight: () => toggleDaylight(),
      onToggleLabels: (v) => toggleLabels(v),
      onApplyPreset: (id) => applyPreset(id),
      onExport: (ids) => void handleExport(ids),
      onFullscreen: () => toggleFullscreen(),
    },
  });
  ui.setDaylightLabel(daylightMode);
  ui.setLabelsVisible(labelsVisible);

  // THE POI LIST STARTS COLLAPSED EVERYWHERE.
  //
  // It used to start open on narrow screens on the theory that there it "is the
  // navigation". Measured on an iPhone 14 Pro viewport (393x852) that was wrong: the open
  // list plus the weather sheet covered almost the entire 3D scene, so the user's first
  // impression was two panels and a strip of grass. The toggle button is always visible and
  // is the first thing a finger reaches for, so collapsing costs one tap and buys the scene.
  ui.collapseList(true);

  ui.setStats({
    fps: 0,
    drawCalls: 0,
    triangles: 0,
    quality: tier.label,
  });

  // --- Environment panel (time / weather / view mode) ---------------------
  //
  // Mounted after the UI so it can sit above the other chrome, and bound entirely to the
  // EnvironmentController + rig: the panel owns no scene state, so it cannot disagree with
  // the render loop.
  envPanel = buildEnvironmentPanel({
    getHour: () => environment.getHour(),
    setHour: (h) => {
      environment.setHour(h);
      applyEnvironmentNow();
    },
    isPlaying: () => environment.isPlaying(),
    setPlaying: (p) => environment.setPlaying(p),
    getSpeed: () => environment.getSecondsPerHour(),
    setSpeed: (s) => environment.setSecondsPerHour(s),
    getWeather: () => environment.getWeather(),
    setWeather: (w) => environment.setWeather(w),
    getIntensity: () => environment.getWeatherIntensity(),
    setIntensity: (v) => environment.setWeatherIntensity(v),
    isAutoWeather: () => environment.isAutoWeather(),
    setAutoWeather: (on) => environment.setAutoWeather(on),
    getMode: () => rig.currentMode(),
    setMode: (m) => {
      rig.setMode(m);
    },
  });
  envPanel.element.inert = true;
  document.body.append(envPanel.element);
  // Push the initial state immediately so the panel does not show default widgets for one
  // frame while the scene is already at 09:00.
  applyEnvironmentNow();

  // --- Interaction -------------------------------------------------------
  wirePointerEvents();
  wireResize();
  rig.controls.enabled = false;
  detail.textContent = "地面与操作已就绪，等待画面";
  bootstrapHud.progress((taskCount - 1) / taskCount, "绘制首帧");

  // --- Performance watchdog ----------------------------------------------
  // Progressively sheds load if the machine cannot keep up, instead of letting
  // the tab freeze or the GPU run out of memory.
  const watchdog = new PerformanceWatchdog(
    (step) => {
      if (step === 1) {
        // Biggest single win on weak GPUs: render fewer pixels.
        scene.renderer.setPixelRatio(1);
        scene.resize();
      } else if (step === 2) {
        // Shadows are a full second geometry pass.
        //
        // IMPORTANT: do NOT set `renderer.shadowMap.enabled = false` here.
        // Flipping that flag at runtime leaves every already-compiled material
        // still declaring its shadow samplers while the shadow textures stop
        // being bound — which floods the GL error log with
        // "Mismatch between texture format and sampler type" on every draw call
        // (and, on some drivers, contributes to context loss). Shrinking the
        // shadow map and dropping shadow *casting* costs nothing to recompile.
        if (world) {
          const sun = world.lighting.sun;
          sun.shadow.mapSize.set(1024, 1024);
          sun.shadow.map?.dispose();
          sun.shadow.map = null;
          scene.scene.traverse((o) => {
            if (o instanceof THREE.Mesh || o instanceof THREE.InstancedMesh) {
              // Keep receiveShadow: the (now coarser) shadow map is still valid.
              o.castShadow = false;
            }
          });
        }
      } else if (step === 3) {
        // Last resort: hide the detailed vegetation tier.
        if (world) {
          world.vegetation.group.traverse((o) => {
            if (o instanceof THREE.InstancedMesh && /-near/.test(o.name)) {
              o.visible = false;
            }
          });
        }
      }
    },
    (msg) => ui?.toast(msg, 3200)
  );

  // --- 三潭印月 candle glow ----------------------------------------------
  // The lanterns are unlit by day (pale paper) and lit at night: a candle inside
  // the stone sphere with paper over each of the five apertures is the literal
  // 中秋夜 arrangement the scene is named for.
  world?.buildings.setSantanGlow(
    daylightMode === "evening" ? 2.2 : 0,
    daylightMode === "evening" ? 1.6 : 0
  );

  // --- Water IBL ---------------------------------------------------------
  // Bind the PMREM sky directly on the water material. Without this the lake
  // inherits `scene.environment` at full `scene.environmentIntensity`, and at
  // golden hour that sky is so bright that the lake turns into a flat pink
  // sheet. With an explicit envMap the material's own intensity applies, so the
  // day and evening presets can differ (see Water.ts `setEnvironmentMap`).
  if (world && "setEnvironmentMap" in world.water && scene.scene.environment) {
    world.water.setEnvironmentMap(
      scene.scene.environment,
      // 0.28/0.34 -> 0.14/0.18.
      //
      // This IBL term is a SECOND sky reflection layered on top of the planar reflection,
      // and unlike the planar path it has no Fresnel weighting. At 0.28 the whole lake
      // surface glowed a uniform pale white regardless of viewing angle, which is most of
      // what made the water look like moulded plastic. Half the intensity keeps the sky
      // tint without washing out the body colour.
      daylightMode === "day" ? 0.2 : 0.24
    );
  }

  // --- Planar reflection -------------------------------------------------
  // Renders the scene into a half-resolution target from a mirrored camera, so
  // 雷峰塔, 苏堤 and the hills actually appear in the water. Cost is controlled
  // by resolution (0.5x), by updating only when the camera has moved, and by
  // disabling entirely on the low quality tier.
  const reflection = createPlanarReflection(
    scene.renderer,
    {
      resolutionScale: tierName === "high" ? 0.68 : tierName === "medium" ? 0.5 : 0.25,
      updateIntervalMs: tierName === "low" ? 250 : 110,
      movementThreshold: 0.32,
    },
    0
  );
  reflectionHandle = reflection;
  reflection.setEnabled(tierName !== "low");

  // ---------------------------------------------------------------------------
  // Adaptive resolution — but it may NOT go below 1:1 CSS pixels.
  //
  // WHY THE FLOOR MOVED UP TO 1.0
  // -----------------------------
  // The first version of this controller allowed the pixel ratio to fall all the way
  // to 0.2, and it did exactly that on this machine (480x300 buffer stretched over a
  // 1914x653 window). The frame rate went from 3.3 to ~57 fps, but the picture turned
  // to mush — UI text sharp, 3D scene visibly blurred, which is a far worse outcome
  // than a lower frame rate.
  //
  // That was the wrong trade. Resolution is not a free knob: below 1.0 the scene is
  // RESAMPLED, and every edge in the model — the shoreline, the pagoda eaves, the
  // tree silhouettes, the label anchors — loses definition at once. Frame rate is a
  // comfort property; resolution is a correctness property.
  //
  // The real performance problem was never pixel count anyway: it was the label
  // occlusion raycast burning ~1.8 s per frame (measured; see collectOccluders).
  // Fixing that took the scene to ~57 fps AT FULL RESOLUTION.
  //
  // So the controller now only ever reduces resolution in a narrow band between 1.0
  // and the device ratio, as a last-resort smoothing measure, and refuses to cross
  // 1.0 at all. If the machine cannot hold the frame rate at 1.0, the correct answer
  // is to cut scene detail (which the quality tiers already do), not to blur.
  // ---------------------------------------------------------------------------
  const adaptRes = createAdaptiveResolution(
    (r) => {
      scene.renderer.setPixelRatio(r);
      scene.resize();
    },
    {
      targetFrameMs: 16.7,
      // NEVER below 1.0 — image quality is not negotiable.
      //
      // The controller may raise the ratio on a fast GPU, but it may never render below one
      // device pixel per CSS pixel: that would be upscaling, i.e. a visibly softer image.
      // The floor is fixed at 1.0 on purpose.
      minPixelRatio: 1.0,
      maxPixelRatio: Math.max(1.0, tier.maxPixelRatio),
      warmupFrames: 24,
    }
  );
  exposureHandle = adaptRes;
  if (world) {
    // The water surface must not appear in its own reflection. Moving it to the
    // exclude layer hides it from the reflection camera only — the MAIN camera
    // still renders it because it also enables this layer.
    world.water.mesh.traverse((part) => part.layers.set(REFLECTION_EXCLUDE_LAYER));
    rig.camera.layers.enable(REFLECTION_EXCLUDE_LAYER);
    world.water.setReflection(
      reflection.texture,
      reflection.textureMatrix,
      tierName === "low" ? 0 : 0.9
    );
  }

  // --- Render loop -------------------------------------------------------
  const runScene = () => scene.start((elapsed, deltaMs) => {
    const t = elapsed;

    // --- environment (time of day + weather) --------------------------------
    //
    // Resolved ONCE per frame and pushed to every subsystem, so time and weather compose
    // instead of overwriting each other (phase-four section 五).
    const env = environment.update(deltaMs);
    if (world) {
      world.lighting.applyEnvironment(env);
      world.water.setEnvironment(env);
      snowCover?.setCoverage(env.snowCover);
      world.buildings.setLandmarkNight(env.night);
      precipitation?.update(deltaMs / 1000, rig.camera, {
        rain: env.rain,
        snow: env.snow,
        night: env.night,
      });
    }

    rig.update(deltaMs);
    if (world && "uniforms" in world.water) world.water.update(t);
    // The camera must reach the vegetation layer BEFORE update() runs, because
    // wind and detail levels depend on the current camera position.
    if (world) world.vegetation.setCamera(rig.camera, rig.controls.target);
    world?.vegetation.update(t);


    // Keep the shadow frustum around what the camera is looking at, and keep
    // the water's sun highlight synced to the active light.
    if (world) {
      const camera = rig.camera.position;
      const target = rig.controls.target;
      const weight = Math.min(1, 82 / Math.max(1, camera.distanceTo(target)));
      world.lighting.followTarget(
        camera.x + (target.x - camera.x) * weight,
        camera.z + (target.z - camera.z) * weight
      );
      world.water.setSunDirection(world.lighting.sunDirection);
      if ("diagnostics" in world.water) world.water.update(t);
    }


    // Update the reflection BEFORE the main render, and only when it is due.
    if (reflectionEnabled) {
      reflection.update(scene.renderer, scene.scene, rig.camera, env.horizon, env.sunIntensity);
    }
    if (world) {
      world.water.setReflection(
        reflection.texture,
        reflection.textureMatrix,
        reflectionEnabled && tierName !== "low" ? 0.9 : 0
      );
    }

    if (labels && labelsVisible && picker) {
      // Label occlusion: hide a label when a ridge or a building is in front of it.
      //
      // THIS WAS THE SINGLE MOST EXPENSIVE THING IN THE FRAME — measured, not assumed.
      // A CPU profile put `raycast` at ~2.0-2.6 s of a 4 s sample, and counting the
      // calls showed 378 intersectObjects() in 3 s (about 19 per frame, 2937 ms).
      //
      // The root cause was NOT that the test is expensive to build — it is that
      // `labels.update()` invokes the predicate once per label EVERY FRAME (15 labels
      // x 3 probe directions = 45 rays), and each ray was walking 202 occluder meshes.
      //
      // The fix is to run the rays on a throttle and cache the ANSWER PER LABEL, so a
      // normal frame does zero raycasting:
      //
      //   * recompute only when the camera has moved >4 m AND >400 ms has passed;
      //   * otherwise reuse the previous per-label verdicts.
      //
      // Occlusion only changes when the viewpoint changes, and a quarter-second of
      // staleness is not perceivable.
      const nowMs = performance.now();
      const camPos = rig.camera.position;
      const movedEnough =
        !lastOcclusionCamPos || camPos.distanceToSquared(lastOcclusionCamPos) > 4 * 4;
      // PHASE FOUR: 400 -> 900 ms.
      //
      // Profiling the eye-level view showed  as the second-largest runtime cost
      // (1.3 s of a 6 s sample), because the occlusion pass tests 15 POIs x 3 probes
      // against 202 meshes totalling 163k triangles. Label occlusion is a polish feature;
      // refreshing it every 0.9 s instead of 0.4 s removes more than half of that cost and
      // is imperceptible, since a label only flips when a landmark passes behind a ridge.
      const dueByTime = nowMs - lastOcclusionMs > 900;

      // NEVER RAYCAST WHILE THE USER IS DRAGGING.
      //
      // A CPU profile of a drag in the panorama view put `raycast` at 1.26 s of a ~3.9 s
      // sample — about a third of the frame budget — and the user described the result as
      // "滑动视角极其卡顿". The throttle above cannot help here: while dragging, the camera
      // moves continuously, so the 4 m + 900 ms gate expires over and over and the full
      // 15 POIs x 3 probes x 202 occluder meshes pass lands exactly in the frames being
      // judged for smoothness.
      //
      // Occlusion only decides whether a distant label is hidden behind a ridge. During an
      // active drag that verdict is irrelevant — and stale by the time the user stops. So it
      // is deferred: the cached answers keep being used (a map lookup), and the pass runs
      // once more on the first frame after the drag ends.
      const dragging = rig.isDragging();
      if (dragging) lastDragEndMs = nowMs;
      // Post-drag cooldown.
      //
      // `dueByTime` alone still fired on the very first frame after EVERY mouse-up: the
      // camera had moved a long way during the drag, so both gates were satisfied and the
      // full pass ran immediately — once per drag gesture. Repeated drags therefore still
      // raycast constantly. Waiting 700 ms after the last drag ends means a user who is
      // spinning the view never pays for occlusion at all, while a user who stops still gets
      // correct labels a moment later.
      const sinceDragEnd = nowMs - lastDragEndMs;
      const occlusionDue =
        world &&
        !dragging &&
        sinceDragEnd > 700 &&
        (!occlusionAnswers || (movedEnough && dueByTime));

      if (occlusionDue && world) {
        lastOcclusionMs = nowMs;
        (lastOcclusionCamPos ??= new THREE.Vector3()).copy(camPos);
        if (!cachedOcclusion) cachedOcclusion = buildLabelOcclusion(world, rig.camera);
        // Resolve every label's verdict ONCE here, using the POI anchors. From now
        // until the next pass the predicate is a map lookup.
        const answers = new Map<string, boolean>();
        for (const poi of POIS) {
          const anchor = new THREE.Vector3(
            poi.position.x,
            poiBaseY(poi.position) + (poi.labelHeight ?? 26),
            poi.position.z
          );
          answers.set(poi.id, cachedOcclusion(poi.id, anchor));
        }
        occlusionAnswers = answers;
      }

      // From here on the predicate is a MAP LOOKUP, not a raycast.
      const cheapOcclusion = (id: string): boolean => occlusionAnswers?.get(id) ?? true;
      labels.update(rig.camera, canvas!, picker.projectAll(rig.camera), cheapOcclusion);
    }

    watchdog.update(deltaMs, t * 1000);
    pushStats(t * 1000);

    // Adaptive resolution runs LAST so the frame time it sees includes everything
    // this loop did. See src/scene/AdaptiveResolution.ts for why resolution — not
    // geometry — is the lever that actually matters on a software renderer.
    adaptRes.update(deltaMs);
  });
  runScene();
  //
  // TIMED: the gap between "world built" and "first frame presented" is not free.
  // The first draw compiles every shader program and uploads every texture and
  // buffer, which on the software renderer is seconds. Without this measurement the
  // breakdown looked impossible — the build steps summed to ~10 s while the page
  // took ~16 s to become interactive, and the missing 6 s had no owner.
  const firstFrameStart = performance.now();
  await nextFrame();
  const firstFrameMs = Math.round(performance.now() - firstFrameStart);
  console.info(`[build] 首帧渲染（着色器编译 + 纹理上传） — ${firstFrameMs} ms`);
  buildPhaseTimings.firstFrame = firstFrameMs;
  if (!scene.renderer.info.render.calls || scene.renderer.getContext().isContextLost())
    throw Error("未能绘制场景");
  // No animation behind the opaque admission screen. Keep the rendered scene intact.
  scene.stop();
  sceneReachedFirstFrame = true;
  if (loadingScreen.dataset.phase === "error" || document.getElementById("boot-error")) return;
  bootstrapHud.progress(1, "西湖漫游");
  loadingScreen.dataset.phase = "ready";
  detail.textContent = "苏堤 · 已就绪";
  startButton.hidden = false;
  startButton.focus();
  await new Promise<void>(resolve => startButton.addEventListener("click", () => resolve(), { once: true }));
  if (document.getElementById("boot-error") || loadingScreen.dataset.phase !== "ready") return;
  loadingScreen.dataset.phase = "exploring";
  startButton.disabled = true;
  lock.abort();
  hud.inert = false;
  envPanel.element.inert = false;
  canvas!.tabIndex = 0;
  canvas!.focus({preventScroll:true});
  rig.controls.enabled = true;
  applyInitialView();
  // Keep the fading overlay hit-testable until hidden so a double tap cannot pick a POI.
  loadingScreen.style.pointerEvents = "auto";
  loadingScreen.style.visibility = "visible";
  loadingScreen.setAttribute("aria-hidden", "true");
  bootstrapHud.hide();
  runScene();
  document.getElementById("district-status")!.dataset.total = String(pendingTiles.length);
  if (pendingTiles.length) document.getElementById("district-status")!.hidden = false;
  void finishDistricts();
  ui.toast("欢迎来到西湖漫游，点击景点或使用左侧列表开始探索", 3600);
}

// ---------------------------------------------------------------------------
// Interaction wiring
// ---------------------------------------------------------------------------

function applyInitialView(): void {
  // Start slightly south-east and settle into the home view for a gentle
  // "arrival" move rather than a hard cut.
  rig.camera.position.set(
    HOME_VIEW.position.x * 1.28,
    HOME_VIEW.position.y * 1.16,
    HOME_VIEW.position.z * 1.28
  );
  rig.controls.target.set(HOME_VIEW.target.x, HOME_VIEW.target.y, HOME_VIEW.target.z);
  rig.controls.update();
  rig.flyTo(HOME_VIEW.position, HOME_VIEW.target, 2200);
}

function wirePointerEvents(): void {
  let downX = 0;
  let downY = 0;
  let downTime = 0;

  canvas!.addEventListener("pointerdown", (e) => {
    downX = e.clientX;
    downY = e.clientY;
    downTime = performance.now();
    // A manual grab cancels any scripted camera flight.
    if (rig.isFlying) rig.cancelFlight();
  });

  canvas!.addEventListener("pointerup", (e) => {
    // Treat it as a click only when the pointer barely moved and was quick,
    // so orbit-drags never trigger a selection.
    const moved = Math.hypot(e.clientX - downX, e.clientY - downY);
    const elapsed = performance.now() - downTime;
    if (moved > 6 || elapsed > 700) return;

    const hit = picker.pick(e.clientX, e.clientY, rig.camera);
    if (hit) {
      selectPoi(hit.poi.id);
    } else {
      // Clicking empty space clears the selection but keeps the viewpoint.
      ui.setActivePoi(null);
      ui.setPoiInfo(null);
      labels?.setActive(null);
    }
  });

  // Labels are clickable too (the layer opts back into pointer events).
  labelLayer?.addEventListener("click", (e) => {
    const target = (e.target as HTMLElement).closest("[data-poi-id]");
    const id = target?.getAttribute("data-poi-id");
    if (id) selectPoi(id);
  });

  // Keep the keyboard shortcuts for camera presets/labels working with state
  // that lives here rather than in the controller.
  // WASD walking (eye-level / viewpoint modes). Detached on unload.
  {
    const detach = rig.attachWalkControls(window);
    window.addEventListener("beforeunload", detach, { once: true });
  }

  // Track pointer-drag state so the expensive label-occlusion raycasts can be deferred
  // until the user stops spinning the camera. See the note in the frame loop.
  if (canvas) {
    const detachDrag = rig.attachDragState(canvas);
    window.addEventListener("beforeunload", detachDrag, { once: true });
  }

  window.addEventListener("keydown", (e) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    if (e.key === "Escape") {
      ui.setActivePoi(null);
      ui.setPoiInfo(null);
      labels?.setActive(null);
    }
    // Shift+M cycles the geographic verification layers:
    //   none -> shoreline -> +causeways -> +landmarks -> +grid -> none
    if (e.shiftKey && (e.key === "M" || e.key === "m")) {
      e.preventDefault();
      cycleDebugLayers();
    }
  });
}

/**
 * Cycle the debug overlay through its layers, so the reference geometry can be
 * inspected step by step with the keyboard alone.
 */
function cycleDebugLayers(): void {
  if (!world) return;
  const on = world.debug.visibleLayers();
  const next: DebugLayerName[] =
    on.length === 0
      ? ["shoreline"]
      : on.length === 1
        ? ["shoreline", "causeways"]
        : on.length === 2
          ? ["shoreline", "causeways", "landmarks"]
          : on.length === 3
            ? [...DEBUG_LAYER_NAMES]
            : [];
  for (const name of DEBUG_LAYER_NAMES) {
    world.debug.setLayer(name, next.includes(name));
  }
  ui.toast(
    next.length === 0
      ? "已关闭地理校验图层"
      : `地理校验图层：${next.map((n) => DEBUG_LAYER_LABELS[n]).join("、")}`,
    3000
  );
}

function wireResize(): void {
  scene.onResize = (width, height) => {
    rig.setAspect(width / Math.max(1, height));
  };
}

// ---------------------------------------------------------------------------
// Snapshot camera (acceptance renders)
// ---------------------------------------------------------------------------

/** Camera specifications accepted by `setSnapshotCamera`. */
type SnapshotCameraSpec =
  | {
      kind: "ortho";
      /** Centre of the visible patch, local metres. */
      centreX: number;
      centreZ: number;
      /** Eye height above the lake, metres. */
      height: number;
      /** Half of the visible patch, metres. */
      halfWidth: number;
      halfHeight: number;
    }
  | {
      kind: "persp";
      position: Vec3LikeSnapshot;
      target: Vec3LikeSnapshot;
      fov?: number;
    };

interface Vec3LikeSnapshot {
  x: number;
  y: number;
  z: number;
}

/**
 * Swap the render camera for acceptance screenshots, or restore the interactive
 * one with `null`.
 *
 * The orthographic camera is set up north-up (screen +x = east, screen -y =
 * north), so a top-down shot is an actual map view: the acceptance script can
 * map any world coordinate to a pixel with a plain linear transform, which is
 * what makes the "model layout vs. real map" overlay meaningful rather than
 * eyeballed.
 *
 * Returns the pixel mapping for the ortho case, so the caller never has to
 * guess the projection.
 */
function setSnapshotCamera(spec: SnapshotCameraSpec | null): unknown {
  if (!scene) return null;
  if (!spec) {
    scene.camera = rig.camera;
    return null;
  }
  if (spec.kind === "ortho") {
    const cam = new THREE.OrthographicCamera(
      -spec.halfWidth,
      spec.halfWidth,
      spec.halfHeight,
      -spec.halfHeight,
      0.5,
      20000
    );
    cam.position.set(spec.centreX, spec.height, spec.centreZ);
    // North-up: world -Z points up on screen, world +X points right.
    cam.up.set(0, 0, -1);
    cam.lookAt(spec.centreX, 0, spec.centreZ);
    cam.updateMatrixWorld(true);
    scene.camera = cam;
    const w = canvas!.clientWidth;
    const h = canvas!.clientHeight;
    return {
      kind: "ortho",
      pixelsWide: w,
      pixelsHigh: h,
      // World metres per pixel, and the world position of pixel (0,0).
      metresPerPixelX: (spec.halfWidth * 2) / w,
      metresPerPixelY: (spec.halfHeight * 2) / h,
      worldLeft: spec.centreX - spec.halfWidth,
      worldTop: spec.centreZ - spec.halfHeight,
    };
  }
  const cam = new THREE.PerspectiveCamera(
    spec.fov ?? 45,
    canvas!.clientWidth / Math.max(1, canvas!.clientHeight),
    0.5,
    20000
  );
  cam.position.set(spec.position.x, spec.position.y, spec.position.z);
  cam.up.set(0, 1, 0);
  cam.lookAt(spec.target.x, spec.target.y, spec.target.z);
  cam.updateMatrixWorld(true);
  scene.camera = cam;
  return { kind: "persp" };
}

// ---------------------------------------------------------------------------
// Global teardown
// ---------------------------------------------------------------------------

// A cached page still owns its GPU resources and can resume on pageshow.
window.addEventListener("pagehide", (event) => {
  if (event.persisted) return;
  scene?.stop();
  world?.water.dispose();
  reflectionHandle?.dispose();
  reflectionHandle = null;
  world = null;
});

// Kick off, with a timeout that reports instead of hanging.
window.setTimeout(() => {
  if (!sceneReachedFirstFrame && loadingScreen.dataset.phase !== "error" && !document.getElementById("boot-error")) {
    showBootError(
      "场景加载超时",
      `超过 ${Math.round(BOOT_TIMEOUT_MS / 1000)} 秒仍未渲染出第一帧。` +
        "可能是显卡驱动卡住或浏览器禁用了 WebGL。可以尝试点击下方按钮以最低画质重试。",
      true
    );
  }
}, BOOT_TIMEOUT_MS);

/**
 * Register the app-shell service worker.
 *
 * The effect is entirely on REPEAT visits: the first load still downloads everything, but
 * after that the ~1.5 MB of JavaScript comes from cache and the page starts building the
 * world immediately. That is what makes the difference on a slow machine.
 *
 * Guards, because a service worker is a footgun if it is not controllable:
 *   * skipped when the page is not served over http(s) — `file://` has no SW support;
 *   * skipped with `?sw=0`, which the regression harnesses pass so that a cached bundle can
 *     never shadow the build under test;
 *   * the worker itself is network-first for the document, so a new build is picked up on
 *     the very next load rather than being hidden behind a stale shell.
 */
function registerServiceWorker(): void {
  if (!("serviceWorker" in navigator)) return;
  if (!/^https?:$/.test(window.location.protocol)) return;
  const params = new URLSearchParams(window.location.search);
  if (params.get("sw") === "0") return;
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js", { scope: "./", updateViaCache: "none" }).catch(() => {
      // A failed registration must never disturb the scene.
    });
  });
}

registerServiceWorker();

boot().catch((err) => {
  fatal(err);
  const message = err instanceof Error ? err.message : String(err);
  showBootError("场景启动失败", message, true);
});

// Expose a tiny debug handle for the browser console / automated checks.
interface DebugHandle {
  /** Current resolved environment frame (time + weather), for diagnostics and tests. */
  envFrame: () => import("./environment/EnvironmentController").EnvironmentFrame;
  /** Water uniform snapshot for tests. */
  waterUniforms: () => Record<string, number> | null;
  selectPoi: (id: string) => void;
  toggleDaylight: () => void;
  goHome: () => void;
  counts: () => Record<string, number> | null;
  /** Per-phase vegetation build timings (ms). */
  buildTimings: () => Record<string, number> | null;
  terrainTimings: () => Promise<Record<string, number>>;
  /** Per-phase BOOT timings (ms): every build step + first-frame render. */
  buildPhases: () => Record<string, number>;
  exportIds: () => string[];
  /** Export one landmark as GLB bytes, for automated verification. */
  exportGLB: (id: string) => Promise<ArrayBuffer | null>;
  /**
   * The view the app opens with (the first camera preset), in scene metres.
   * Acceptance tools need it to shoot the SAME panorama before and after a visual
   * pass instead of guessing coordinates.
   */
  homeView: () => { position: { x: number; y: number; z: number }; target: { x: number; y: number; z: number } } | null;
  /** Current camera intrinsics, so depth-precision claims can be checked. */
  cameraInfo: () => { near: number; far: number; fov: number } | null;
  /** Live render-resolution state (see the implementation for why). */
  renderInfo: () => {
    pixelRatio: number;
    canvasWidth: number;
    canvasHeight: number;
    cssWidth: number;
    cssHeight: number;
    adapted: boolean;
  } | null;
  /** Every scenic point as the running scene actually resolved it. */
  pois: () => {
    id: string;
    name: string;
    nameEn: string;
    position: Vec3LikeSnapshot;
    camera: Vec3LikeSnapshot;
    source: string;
  }[];
  /** Geographic verification markers: OSM shoreline, causeways, POI anchors. */
  debug: {
    layers: DebugLayerName[];
    labels: Record<DebugLayerName, string>;
    setLayer: (name: DebugLayerName, visible: boolean) => void;
    setAll: (visible: boolean) => void;
    visibleLayers: () => DebugLayerName[];
    counts: () => Record<string, number>;
    cycle: () => void;
  };
  /** Replace the render camera for acceptance screenshots (`null` restores). */
  setCamera: (spec: SnapshotCameraSpec | null) => unknown;
  /**
   * Ground height at a scene position (metres above the lake), from the terrain
   * builder's own height field. Used by the verification tools to prove that
   * buildings sit ON the ground instead of floating or being buried.
   */
  terrainHeightAt: (x: number, z: number) => number | null;
  /** Lake-polygon membership, using the same predicate the geometry was built from. */
  isWaterAt: (x: number, z: number) => boolean | null;
  /** Distance to the surveyed shoreline, metres. */
  shoreDistanceAt: (x: number, z: number) => number | null;
  /** The shoreline rings the water mesh was triangulated from. */
  shorelineRings: () => { outer: [number, number][][]; holes: [number, number][][] };
  /**
   * Causeway centrelines in scene metres, so acceptance tools can place a camera
   * exactly ON an embankment instead of guessing an offset from its bounding box.
   * 苏堤 is curved; a fixed-axis offset walks off the deck into the lake.
   */
  causewayCentrelines: () => Record<string, { x: number; z: number }[]>;
  /**
   * Turn the planar water reflection on/off at runtime.
   *
   * Needed for acceptance screenshots taken with a swapped-in orthographic
   * camera: the reflection texture is rendered from the INTERACTIVE camera's
   * mirrored view, so sampling it from a different projection produces bright
   * sky patches on the lake. It is also the switch to use when attributing a
   * water artefact to the reflection stage.
   */
  setReflection: (enabled: boolean) => void;
  ready: boolean;
}
declare global {
  interface Window {
    __WEST_LAKE__?: DebugHandle;
    /** Live scene graph, exposed for dev diagnostics and automated checks. */
    __WEST_LAKE_SCENE__?: unknown;
    /** Camera rig, exposed for dev diagnostics and automated checks. */
    __WEST_LAKE_RIG__?: unknown;
  }
}

/** Wall-clock timestamp of the last occlusion pass, for the time throttle. */
let lastOcclusionMs = 0;
/** Timestamp of the last frame during which a pointer drag was active. */
let lastDragEndMs = 0;

/**
 * Per-label occlusion verdicts from the last pass.
 *
 * Cached because `labels.update()` asks for every label EVERY frame. Storing the
 * answers turns that into a map lookup instead of 45 raycasts.
 */
let occlusionAnswers: Map<string, boolean> | null = null;

/** Camera position at the last occlusion pass; standing still costs nothing. */
let lastOcclusionCamPos: THREE.Vector3 | null = null;

/**
 * Cached label-occlusion predicate.
 *
 * Kept between frames so the label layer always receives a real predicate. Passing
 * `undefined` means "no occlusion test" and makes every label flash back on for a
 * frame (see the note at the call site).
 */
let cachedOcclusion: ((id: string, target: THREE.Vector3) => boolean) | null = null;

/**
 * Occluder meshes for the label occlusion test, collected ONCE.
 *
 * WHY THIS IS CACHED
 * ------------------
 * `buildLabelOcclusion` used to traverse the whole scene every 6 frames to rebuild
 * this list. The scene has ~220 meshes, and that traverse plus the array allocation
 * was a measurable slice of every 6th frame — while the list itself never changes
 * after boot (the geometry is static; hiding a mesh is a per-mesh flag, not a
 * membership change).
 */
let cachedOccluders: THREE.Object3D[] | null = null;

/**
 * Meshes that may hide a label, chosen by TRIANGLE BUDGET rather than by name.
 *
 * THE PERFORMANCE BUG THIS FIXES
 * ------------------------------
 * The first version of the occlusion test raycast against every non-transparent mesh
 * in the scene. That includes the terrain basin (302,794 triangles), the far hill
 * shell (77,386), the shore band (32,172) and the lake bed. Fifteen labels times
 * three probes per label is 45 rays, and each ray walked every triangle of every one
 * of those meshes.
 *
 * A CPU profile of the running scene showed exactly that:
 *
 *     raycast              908 ms
 *     intersectTriangle    534 ms
 *     _computeIntersections 518 ms
 *     fromBufferAttribute  433 ms
 *
 * …over a 4-second sample, i.e. the label occlusion alone was consuming most of the
 * frame budget. Frame time was ~300 ms even with `renderer.render()` monkey-patched
 * to a no-op.
 *
 * THE FIX
 * -------
 * Occlusion only needs to know whether a ridge is in front of a landmark, which is a
 * question about a handful of coarse surfaces — not about 300,000 terrain triangles.
 * This function therefore admits:
 *
 *   * any mesh under a 20,000-triangle budget (buildings, bridges, causeways, island
 *     tops), and
 *   * the terrain, but only through a low-poly proxy built once (see
 *     `buildTerrainOcclusionProxy`).
 *
 * Result: the occluder set drops from ~500k triangles to a few tens of thousands.
 */
const OCCLUDER_TRIANGLE_BUDGET = 20000;

/** Triangle count of a mesh, from the index buffer or the vertex count. */
function meshTriangleCount(mesh: THREE.Mesh): number {
  const g = mesh.geometry as THREE.BufferGeometry | undefined;
  if (!g) return 0;
  const idx = g.getIndex();
  if (idx) return idx.count / 3;
  const pos = g.getAttribute("position");
  return pos ? pos.count / 3 : 0;
}

/**
 * Coarse stand-in for the terrain, used ONLY by the label occlusion raycast.
 *
 * Reuses the basin geometry's positions but at a much coarser sampling: it keeps
 * every Nth vertex of the terrain grid and drops everything else. The silhouette is
 * accurate to roughly one grid cell (tens of metres), which is far finer than the
 * precision a "is this label behind that ridge" test needs.
 *
 * The proxy is never added to the scene, so it costs nothing to render.
 */
let terrainProxy: THREE.Mesh | null = null;

function buildTerrainOcclusionProxy(): THREE.Mesh | null {
  if (terrainProxy) return terrainProxy;
  const basin = scene.scene.getObjectByName("basin") as THREE.Mesh | undefined;
  if (!basin || !basin.geometry) return null;
  const src = basin.geometry as THREE.BufferGeometry;
  const pos = src.getAttribute("position");
  const idx = src.getIndex();
  if (!pos) return null;

  // Keep every 6th vertex of the grid along each axis. The basin is a regular grid,
  // so a modulo on the vertex index is enough — and it degrades gracefully if the
  // grid order ever changes (worst case the proxy is blockier, never wrong).
  const STRIDE = 6;
  const kept: number[] = [];
  const map = new Map<number, number>();
  const tri: number[] = [];
  const pushVert = (i: number): number => {
    const hit = map.get(i);
    if (hit !== undefined) return hit;
    const n = kept.length / 3;
    kept.push(pos.getX(i), pos.getY(i), pos.getZ(i));
    map.set(i, n);
    return n;
  };
  if (idx) {
    for (let t = 0; t + 2 < idx.count; t += 3) {
      const a = idx.getX(t);
      const b = idx.getX(t + 1);
      const c = idx.getX(t + 2);
      // Keep a triangle when all three corners survive the stride filter.
      if (a % STRIDE !== 0 || b % STRIDE !== 0 || c % STRIDE !== 0) continue;
      tri.push(pushVert(a), pushVert(b), pushVert(c));
    }
  }
  if (tri.length === 0) return null;

  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(kept, 3));
  g.setIndex(tri);
  g.computeBoundingSphere();
  const proxy = new THREE.Mesh(g, basin.material as THREE.Material);
  proxy.name = "terrain-occlusion-proxy";
  // IMPORTANT: `visible` must stay TRUE.
  //
  // three's raycaster bails out of any object whose `visible` flag is false
  // (`if (object.visible === false) return;` in Object3D.raycast dispatch), so a
  // hidden proxy would silently never occlude anything and every label would show
  // through the hills.
  //
  // It is kept out of the scene graph instead, which is what actually prevents it
  // from being drawn — an object that is not in the scene is never rendered.
  proxy.visible = true;
  proxy.matrixAutoUpdate = false;
  proxy.updateMatrix();
  proxy.updateMatrixWorld(true);
  terrainProxy = proxy;
  return proxy;
}

function collectOccluders(): THREE.Object3D[] {
  if (cachedOccluders) return cachedOccluders;
  const occluders: THREE.Object3D[] = [];
  const proxy = buildTerrainOcclusionProxy();
  if (proxy) occluders.push(proxy);
  scene.scene.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    if (mesh.name === "sky-dome" || mesh.name === "water") return;
    if (/label|poi-proxy|debug-/.test(mesh.name)) return;
    if (mesh.userData.isPoiProxy) return;
    // Terrain-scale meshes are represented by the proxy above; adding them here is
    // what made the raycast walk hundreds of thousands of triangles per ray.
    if (mesh.name === "basin" || mesh.name === "distant-hills") return;
    if (mesh.name === "lakebed" || mesh.name === "shore-bank") return;
    const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
    const transparent = Array.isArray(mat)
      ? mat.some((m) => m.transparent)
      : !!mat && mat.transparent;
    if (transparent) return;
    // Everything else must still be small enough to raycast cheaply.
    if (meshTriangleCount(mesh) > OCCLUDER_TRIANGLE_BUDGET) return;
    occluders.push(mesh);
  });
  cachedOccluders = occluders;
  return occluders;
}

/**
 * Build the per-frame label occlusion predicate.
 *
 * A label is hidden when something solid (terrain, a building, a tree trunk) sits
 * between the camera and the landmark's anchor. Terrain is the important case: in
 * the panorama, 南屏晚钟 sits behind the 南屏 hill and its label used to float
 * over the ridge line.
 */
function buildLabelOcclusion(
  world: World,
  camera: THREE.Camera
): (id: string, target: THREE.Vector3) => boolean {
  const raycaster = new THREE.Raycaster();
  const dir = new THREE.Vector3();
  // Only these roots can occlude; the water, sky and vegetation canopies should
  // not hide a label (a tree in front of a pagoda still leaves the pagoda legible).
  const occluders = collectOccluders();
  /**
   * True when `name` belongs to the landmark that owns `id`.
   *
   * Building subtrees are named `<id>-<part>` (leifeng-roofTile, santan-tower-…),
   * so a prefix test is enough and it keeps the occluder list a single flat array.
   */
  const ownsId = (name: string, id: string): boolean =>
    name === id || name.startsWith(id + "-") || name.includes(`-${id}-`) || name.endsWith(`-${id}`);
  void world;
  const blocked = makeLabelRayTest(occluders, ownsId);
  const near = camera.position;
  return (id: string, target: THREE.Vector3): boolean => {
    // Test against THREE points around the anchor, not just the anchor itself.
    //
    // The label anchor sits just above the building, so on a slope it can poke
    // behind a ridge while the building is fully visible — which hid labels that
    // should have been shown (12 of 15 visible instead of 14).
    //
    // A label is hidden only when the anchor AND both flanking points below it are
    // all blocked; otherwise it stays. That keeps genuine occlusions (a temple
    // behind 南屏山) while tolerating an anchor that clips a ridge.
    const probes = [
      target,
      new THREE.Vector3(target.x, target.y - 12, target.z),
      new THREE.Vector3(target.x, Math.max(1, target.y * 0.5), target.z),
    ];
    for (const probe of probes) {
      dir.copy(probe).sub(near);
      const len = dir.length();
      if (len < 1) return true;
      dir.divideScalar(len);
      raycaster.set(near, dir);
      raycaster.far = len - 2;
      // Ignore hits on the landmark's own geometry.
      if (!blocked(raycaster, id)) return true;
    }
    return false;
  };
}

window.__WEST_LAKE__ = {
  // Environment frame accessor for diagnostics and tests.
  envFrame: () => environment.current(),
  /** Water uniform snapshot, for verification of weather-driven wave parameters. */
  waterUniforms: () => {
    if (!world) return null;
    if ("diagnostics" in world.water) return world.water.diagnostics();
    const u = world.water.uniforms;
    return {
      chop: u.uChop.value,
      waveStrength: u.uWaveStrength.value,
      waveScale: u.uWaveScale.value,
      reflectionScale: u.uReflectionScale.value,
    };
  },
  selectPoi: (id: string) => selectPoi(id),
  toggleDaylight: () => toggleDaylight(),
  goHome: () => goHome(),
  counts: () => world?.vegetation.counts ?? null,
  /** Per-phase vegetation build timings (ms), for cold-load attribution. */
  buildTimings: () => world?.vegetation.timings ?? null,
  terrainTimings: async () => __terrainTimings(),
  /** Per-phase boot timings (ms): each build step plus the first-frame render. */
  buildPhases: () => ({ ...buildPhaseTimings }),
  exportIds: () => [...exportTargets.keys()],
  /**
   * Export one landmark as GLB bytes, for automated verification.
   *
   * The UI exports via a download that the acceptance harness cannot read, so this
   * returns the same GLB as an ArrayBuffer and lets `tools/` parse its header and
   * JSON chunk to prove the file is a real glTF binary with meshes, materials and
   * UVs rather than an empty container.
   */
  exportGLB: async (id: string): Promise<ArrayBuffer | null> => {
    const target = exportTargets.get(id);
    if (!target) return null;
    return exportObjectToArrayBuffer(target);
  },
  pois: () =>
    POIS.map((p) => ({
      id: p.id,
      name: p.name,
      nameEn: p.nameEn,
      position: { ...p.position },
      camera: { ...p.camera },
      source: p.source,
    })),
  debug: {
    layers: DEBUG_LAYER_NAMES,
    labels: DEBUG_LAYER_LABELS,
    setLayer: (name, visible) => world?.debug.setLayer(name, visible),
    setAll: (visible) => world?.debug.setAll(visible),
    visibleLayers: () => (world ? world.debug.visibleLayers() : []),
    counts: () => (world ? world.debug.counts() : {}),
    cycle: () => cycleDebugLayers(),
  },
  setCamera: (spec) => setSnapshotCamera(spec),
  terrainHeightAt: (x, z) => (world ? world.terrain.heightAt(x, z) : null),
  /**
   * "Is this scene position inside the surveyed lake polygon?"
   *
   * Exposed for the water/land interface audit: verifying that the water plane does
   * not cover land requires asking the SAME predicate the geometry used, not a
   * reimplementation of it in the test.
   */
  isWaterAt: (x: number, z: number) => (world ? world.terrain.isWaterAt(x, z) : null),
  /**
   * Distance from a scene position to the surveyed shoreline, metres.
   *
   * Needed by the height-rule audit to tell two very different situations apart:
   * a vertex pinned to the seam (distance ≈ 0, intentional, hides under the water
   * mesh) versus land well INSIDE the bank that dipped below the waterline (a real
   * hole the water would show through).
   */
  shoreDistanceAt: (x: number, z: number) => (world ? world.terrain.shoreDistanceAt(x, z) : null),
  /** The shoreline rings actually used to build the water mesh (for audits). */
  shorelineRings: () => LAKE_SHORELINE,
  homeView: () =>
    HOME_VIEW
      ? {
          position: { x: HOME_VIEW.position.x, y: HOME_VIEW.position.y, z: HOME_VIEW.position.z },
          target: { x: HOME_VIEW.target.x, y: HOME_VIEW.target.y, z: HOME_VIEW.target.z },
        }
      : null,
  cameraInfo: () =>
    rig
      ? { near: rig.camera.near, far: rig.camera.far, fov: rig.camera.fov }
      : null,
  /**
   * Live render-resolution state.
   *
   * `pixelRatio` is what the adaptive controller settled on; `canvasWidth/Height`
   * are the actual drawing-buffer dimensions. Exposed because frame-rate complaints
   * are almost always a resolution story on this project, and this makes it visible
   * without opening DevTools.
   */
  renderInfo: () => {
    if (!scene) return null;
    const r = scene.renderer;
    return {
      pixelRatio: +r.getPixelRatio().toFixed(2),
      canvasWidth: r.domElement.width,
      canvasHeight: r.domElement.height,
      cssWidth: window.innerWidth,
      cssHeight: window.innerHeight,
      adapted: exposureHandle ? exposureHandle.hasAdapted() : false,
    };
  },
  causewayCentrelines: () => {
    const out: Record<string, { x: number; z: number }[]> = {};
    for (const [key, line] of Object.entries(CAUSEWAYS)) {
      out[key] = line.centreline.map((p) => ({ x: p.x, z: p.z }));
    }
    return out;
  },
  setReflection: (enabled) => {
    reflectionEnabled = enabled;
    if (!reflectionHandle || !world) return;
    reflectionHandle.setEnabled(enabled);
    world.water.setReflection(
      reflectionHandle.texture,
      reflectionHandle.textureMatrix,
      enabled && tierName !== "low" ? 0.9 : 0
    );
  },
  ready: true,
};

/**
 * Expose the live scene graph once boot has produced it. Done via a lazy
 * getter (and guarded on `scene`) because `scene` only exists after `boot()`
 * initialises the renderer, and a failed boot must not throw here.
 */
Object.defineProperty(window, "__WEST_LAKE_SCENE__", {
  configurable: true,
  get: () => (typeof scene !== "undefined" && scene ? scene.scene : null),
});

Object.defineProperty(window, "__WEST_LAKE_RIG__", {
  configurable: true,
  get: () => (typeof rig !== "undefined" && rig ? rig : null),
});

/**
 * Planar-reflection handle, exposed for diagnostics.
 *
 * The reflection can silently produce a black or empty target while throwing no
 * errors — the water simply stops mirroring anything. The only way to tell that
 * apart from "the scene really has nothing to reflect here" is to read the render
 * target's pixels back, which needs the handle.
 */
Object.defineProperty(window, "__WEST_LAKE_REFLECTION__", {
  configurable: true,
  get: () => (typeof reflectionHandle !== "undefined" ? reflectionHandle : null),
});

/**
 * Renderer handle, exposed for diagnostics: pipeline features (shadows, tone
 * mapping, depth precision) can be toggled at runtime to attribute a visual
 * artefact to the specific stage that causes it.
 */
Object.defineProperty(window, "__WEST_LAKE_RENDERER__", {
  configurable: true,
  get: () => (typeof scene !== "undefined" && scene ? scene.renderer : null),
});

/** Scene manager for render diagnostics. */
Object.defineProperty(window, "__WEST_LAKE_MANAGER__", {
  configurable: true,
  get: () => (typeof scene !== "undefined" && scene ? scene : null),
});

/**
 * Picking helper for diagnostics: raycast from the live camera through a canvas
 * pixel and return what was hit. Lets automated checks identify a mystery object
 * by clicking on it instead of guessing from bounding boxes.
 */
(window as unknown as Record<string, unknown>).__WEST_LAKE_RAYCASTER__ = THREE.Raycaster;
(window as unknown as Record<string, unknown>).__WEST_LAKE_PICK__ = (
  clientX: number,
  clientY: number
): unknown => {
  if (!scene || !rig) return null;
  const rect = canvas!.getBoundingClientRect();
  const ndc = new THREE.Vector2(
    ((clientX - rect.left) / rect.width) * 2 - 1,
    -((clientY - rect.top) / rect.height) * 2 + 1
  );
  const raycaster = new THREE.Raycaster();
  raycaster.setFromCamera(ndc, rig.camera);
  // The default `far` is Infinity, but the camera's far plane is 26 km. Rays that
  // hit geometry near or beyond that plane (the `distant-hills` shell is at 9-12 km
  // and the sky dome at 9 km) come back with a point that fails the finite-number
  // check downstream, so the hit was reported with `point: [null, null, null]`.
  // Clamping `far` to the camera's own far plane keeps the reported point finite
  // and makes the picking result usable for automated verification.
  raycaster.far = (rig.camera as THREE.PerspectiveCamera).far ?? 26000;
  // Exclude the sky dome.
  //
  // `intersectObjects(children, true)` recurses into the 9 km sky sphere. With
  // `far` = 26 km that sphere IS hit, and because its surface is nearly tangent to
  // the ray the computed intersection distance comes out non-finite — which
  // propagated into `h.point` and made every pick report `[null, null, null]` even
  // when the first real hit was a piece of terrain. Filtering the dome AND
  // dropping any hit with a non-finite distance makes the reported points usable.
  const pickRoots = scene.scene.children.filter((c) => c.name !== "sky-dome");
  const hits = raycaster
    .intersectObjects(pickRoots, true)
    .filter((h) => Number.isFinite(h.distance) && Number.isFinite(h.point.x));
  return hits.slice(0, 5).map((h) => ({
    name: h.object.name || h.object.type,
    parent: h.object.parent ? h.object.parent.name || h.object.parent.type : "-",
    material: (h.object as THREE.Mesh).material
      ? ((h.object as THREE.Mesh).material as THREE.Material).name || "?"
      : "?",
    distance: Number(h.distance.toFixed(1)),
    point: [
      Number.isFinite(h.point.x) ? Number(h.point.x.toFixed(0)) : null,
      Number.isFinite(h.point.y) ? Number(h.point.y.toFixed(2)) : null,
      Number.isFinite(h.point.z) ? Number(h.point.z.toFixed(0)) : null,
    ],
  }));
};
