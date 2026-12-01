/**
 * UIController — the presentational layer for West Lake Explorer.
 *
 * Design contract
 * ---------------
 * This module touches the DOM and NOTHING else. It never imports three.js, a
 * scene, a renderer or any scene graph type. All scene work is expressed as
 * callbacks the host (`src/main.ts`) supplies through `UIInit.callbacks`.
 *
 * Every element it drives is looked up by the id contract in `index.html`; the
 * lookups are validated up-front so a missing id fails loudly at construction
 * instead of silently doing nothing later.
 */

import { clamp01 } from "./Hud";

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/** Live render statistics shown in the #stats readout. */
export interface UIState {
  fps: number;
  drawCalls: number;
  triangles: number;
  quality: string;
}

/** Every interaction the UI can request from the host. */
export interface UICallbacks {
  /** A POI was chosen (list click, label click or keyboard). */
  onSelectPoi(id: string): void;
  /** Return the camera to the home view. */
  onResetView(): void;
  /** Switch between daytime and evening lighting. */
  onToggleDaylight(): void;
  /** Show or hide the floating POI labels. */
  onToggleLabels(visible: boolean): void;
  /** Apply one of the named camera presets. */
  onApplyPreset(id: string): void;
  /** Export the given exportable group ids (empty array = the whole scene). */
  onExport(ids: string[]): void;
  /** Toggle browser fullscreen. */
  onFullscreen(): void;
}

/** Everything the controller needs to build itself. */
export interface UIInit {
  pois: { id: string; name: string; nameEn: string; tagline: string; tenScenes?: string }[];
  presets: { id: string; label: string }[];
  exportables: { id: string; label: string }[];
  callbacks: UICallbacks;
}

/** POI detail payload rendered into #poi-info. */
export interface PoiInfo {
  name: string;
  nameEn: string;
  tagline: string;
  description: string;
  source: string;
}

type DaylightMode = "day" | "evening";

// ---------------------------------------------------------------------------
// Small DOM helpers
// ---------------------------------------------------------------------------

/**
 * Look up a required element by id, throwing a clear error when index.html and
 * this controller have drifted apart.
 */
function must<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(
      `UIController: required element #${id} is missing from index.html`
    );
  }
  return el as T;
}

/** Create an element with a class list and optional text. */
function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Format a count with thin thousands separators for the stats readout. */
function formatCount(n: number): string {
  return Math.max(0, Math.round(n)).toLocaleString("en-US");
}

// ---------------------------------------------------------------------------
// UIController
// ---------------------------------------------------------------------------

export class UIController {
  // --- Callbacks -----------------------------------------------------------
  private readonly cb: UICallbacks;

  // --- Element handles -----------------------------------------------------
  private readonly root: HTMLElement;

  private readonly loadingScreen = must("loading-screen");
  private readonly loadingBar = must("loading-bar");
  private readonly loadingText = must("loading-text");
  private readonly loadingDetail = must("loading-detail");

  private readonly errorScreen = must("error-screen");
  private readonly errorMessage = must("error-message");
  private readonly errorRetry = must<HTMLButtonElement>("error-retry");

  private readonly poiListEl = must("poi-list");
  private readonly poiInfoEl = must("poi-info");
  private readonly poiInfoName = must("poi-info-name");
  private readonly poiInfoEn = must("poi-info-en");
  private readonly poiInfoTagline = must("poi-info-tagline");
  private readonly poiInfoDesc = must("poi-info-desc");
  private readonly poiInfoSource = must("poi-info-source");
  private readonly poiInfoClose = must<HTMLButtonElement>("poi-info-close");

  private readonly presetListEl = must("preset-list");

  private readonly btnResetView = must<HTMLButtonElement>("btn-reset-view");
  private readonly btnDaylight = must<HTMLButtonElement>("btn-daylight");
  private readonly btnLabels = must<HTMLButtonElement>("btn-labels");
  private readonly btnHelp = must<HTMLButtonElement>("btn-help");
  private readonly btnExport = must<HTMLButtonElement>("btn-export");
  private readonly btnFullscreen = must<HTMLButtonElement>("btn-fullscreen");
  private readonly btnToggleList = must<HTMLButtonElement>("btn-toggle-list");
  private readonly btnExportAll = must<HTMLButtonElement>("btn-export-all");

  private readonly statsEl = must("stats");
  private readonly helpPanel = must("help-panel");
  private readonly helpClose = must<HTMLButtonElement>("help-close");
  private readonly exportPanel = must("export-panel");
  private readonly exportListEl = must("export-list");
  private readonly exportClose = must<HTMLButtonElement>("export-close");
  private readonly toastEl = must("toast");

  // --- State ---------------------------------------------------------------
  private readonly panelPois: HTMLElement | null;
  private readonly poiRows = new Map<string, HTMLButtonElement>();
  private readonly presetButtons = new Map<string, HTMLButtonElement>();

  private activePoiId: string | null = null;
  private labelsVisible = true;
  private daylight: DaylightMode = "day";

  private toastTimer: number | undefined;
  private retryHandler: (() => void) | null = null;
  private disposed = false;

  /** Detach functions for every listener we add, run by `dispose()`. */
  private readonly teardown: Array<() => void> = [];
  /** Callbacks that fire when a cached POI list entry is clicked. */
  private readonly poiClickHandlers = new Map<string, (event: Event) => void>();

  constructor(init: UIInit) {
    this.cb = init.callbacks;
    this.root = document.documentElement;
    this.panelPois = document.getElementById("panel-pois");

    this.buildPoiList(init.pois);
    this.buildPresetList(init.presets);
    this.buildExportList(init.exportables);
    this.wireButtons();
    this.wirePanels();
    this.wireKeyboard();

    // Loading overlay starts in the indeterminate state until real progress
    // arrives, so the very first frame never shows a frozen 0% bar.
    this.loadingBar.classList.add("is-indeterminate");
    this.setLabelsVisible(true);
    this.setDaylightLabel("day");
  }

  // =========================================================================
  // Construction
  // =========================================================================

  /**
   * Attach a listener and register its removal for `dispose()`.
   *
   * `target` is any EventTarget (elements, `document`, `window`); event keys are
   * resolved against `HTMLElementEventMap`, which `document` shares for the
   * events used here.
   */
  private on<K extends keyof HTMLElementEventMap>(
    target: EventTarget,
    type: K,
    handler: (ev: HTMLElementEventMap[K]) => void,
    options?: AddEventListenerOptions
  ): void {
    const listener = handler as EventListener;
    target.addEventListener(type, listener, options);
    this.teardown.push(() => target.removeEventListener(type, listener, options));
  }

  /** Populate #poi-list from the real POI data passed in by the host. */
  private buildPoiList(
    pois: { id: string; name: string; nameEn: string; tagline: string; tenScenes?: string }[]
  ): void {
    this.poiListEl.textContent = "";

    for (const poi of pois) {
      const item = el("button", "poi-item");
      item.type = "button";
      item.dataset.poiId = poi.id;
      item.setAttribute("aria-label", `${poi.name} ${poi.nameEn}`);

      const nameRow = el("span", "poi-item-name");
      nameRow.appendChild(el("span", "poi-item-zh", poi.name));

      // Ten-Scenes badge, when this POI is one of the 西湖十景.
      if (poi.tenScenes) {
        const badge = el("span", "poi-item-badge", "十景");
        badge.title = poi.tenScenes;
        nameRow.appendChild(badge);
      }

      item.appendChild(nameRow);
      item.appendChild(el("span", "poi-item-en", poi.nameEn));
      item.appendChild(el("span", "poi-item-tagline", poi.tagline));

      const handler = (): void => {
        this.cb.onSelectPoi(poi.id);
      };
      item.addEventListener("click", handler as EventListener);
      this.poiClickHandlers.set(poi.id, handler as (event: Event) => void);

      this.poiListEl.appendChild(item);
      this.poiRows.set(poi.id, item);
    }
  }

  /** Populate #preset-list from CAMERA_PRESETS, passed in as plain data. */
  private buildPresetList(presets: { id: string; label: string }[]): void {
    this.presetListEl.textContent = "";

    for (const preset of presets) {
      const btn = el("button", "btn preset-btn", preset.label);
      btn.type = "button";
      btn.dataset.presetId = preset.id;
      btn.title = `${preset.label}（机位预设）`;
      this.on(btn, "click", () => {
        this.setActivePreset(preset.id);
        this.cb.onApplyPreset(preset.id);
      });

      this.presetListEl.appendChild(btn);
      this.presetButtons.set(preset.id, btn);
    }
  }

  /** Populate #export-list with one row per exportable group. */
  private buildExportList(exportables: { id: string; label: string }[]): void {
    this.exportListEl.textContent = "";

    if (exportables.length === 0) {
      this.exportListEl.appendChild(
        el("p", "export-empty", "暂无可导出的模型分组。")
      );
      this.btnExportAll.disabled = true;
      return;
    }

    for (const group of exportables) {
      const row = el("button", "export-item");
      row.type = "button";
      row.dataset.exportId = group.id;
      row.title = `导出 ${group.label} 为 GLB`;
      row.appendChild(el("span", "export-item-label", group.label));
      row.appendChild(el("span", "export-item-meta", `${group.id}.glb`));

      this.on(row, "click", () => {
        this.closeExportPanel();
        this.cb.onExport([group.id]);
      });

      this.exportListEl.appendChild(row);
    }
  }

  private wireButtons(): void {
    this.on(this.btnResetView, "click", () => this.cb.onResetView());

    this.on(this.btnDaylight, "click", () => this.cb.onToggleDaylight());

    this.on(this.btnLabels, "click", () => {
      this.setLabelsVisible(!this.labelsVisible);
      this.cb.onToggleLabels(this.labelsVisible);
    });

    this.on(this.btnHelp, "click", () => this.toggleHelpPanel());

    this.on(this.btnExport, "click", () => this.toggleExportPanel());

    this.on(this.btnFullscreen, "click", () => this.cb.onFullscreen());

    // Mobile: collapse / expand the POI list.
    this.on(this.btnToggleList, "click", () => this.toggleList());
    this.bindCollapsedHeader();

    this.on(this.btnExportAll, "click", () => {
      this.closeExportPanel();
      this.cb.onExport([]);
    });

    this.on(this.poiInfoClose, "click", () => {
      this.setPoiInfo(null);
      this.setActivePoi(null);
    });

    this.on(this.errorRetry, "click", () => {
      const handler = this.retryHandler;
      this.hideError();
      if (handler) handler();
    });
  }

  private wirePanels(): void {
    this.on(this.helpClose, "click", () => this.closeHelpPanel());
    this.on(this.exportClose, "click", () => this.closeExportPanel());

    // Click the dimmed background area around a modal to dismiss it. The panel
    // itself stops propagation so interior clicks are unaffected.
    for (const panel of [this.helpPanel, this.exportPanel]) {
      this.on(panel, "click", (ev) => {
        const target = ev.target as Node;
        if (!panel.contains(target) || target === panel) {
          if (panel === this.helpPanel) this.closeHelpPanel();
          else this.closeExportPanel();
        }
      });
    }
  }

  private wireKeyboard(): void {
    this.on(
      document,
      "keydown",
      (ev: KeyboardEvent) => {
        // Never steal keys from a text field.
        const target = ev.target as HTMLElement | null;
        const tag = target?.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || target?.isContentEditable) {
          return;
        }

        if (ev.key === "Escape") {
          if (!this.exportPanel.hidden) {
            this.closeExportPanel();
            ev.preventDefault();
            return;
          }
          if (!this.helpPanel.hidden) {
            this.closeHelpPanel();
            ev.preventDefault();
            return;
          }
          if (!this.poiInfoEl.hidden) {
            this.setPoiInfo(null);
            this.setActivePoi(null);
            ev.preventDefault();
            return;
          }
          // Nothing was open — leave Escape for the host / browser.
          return;
        }

        if (ev.ctrlKey || ev.metaKey || ev.altKey) return;

        // Number keys 1..9 apply the matching camera preset.
        if (ev.key >= "1" && ev.key <= "9") {
          const index = Number(ev.key) - 1;
          const btn = this.presetListEl.children[index] as HTMLButtonElement | undefined;
          const presetId = btn?.dataset.presetId;
          if (presetId) {
            this.setActivePreset(presetId);
            this.cb.onApplyPreset(presetId);
            ev.preventDefault();
          }
          return;
        }

        switch (ev.key.toLowerCase()) {
          case "r":
            this.cb.onResetView();
            ev.preventDefault();
            break;
          case "l":
            this.setLabelsVisible(!this.labelsVisible);
            this.cb.onToggleLabels(this.labelsVisible);
            ev.preventDefault();
            break;
          case "n":
            this.cb.onToggleDaylight();
            ev.preventDefault();
            break;
          case "f":
            this.cb.onFullscreen();
            ev.preventDefault();
            break;
          case "h":
          case "?":
            this.toggleHelpPanel();
            ev.preventDefault();
            break;
          default:
            break;
        }
      },
      { capture: false }
    );
  }

  // =========================================================================
  // Loading overlay
  // =========================================================================

  showLoading(text: string, detail?: string): void {
    this.loadingScreen.hidden = false;
    this.loadingScreen.classList.remove("is-hidden");
    this.loadingText.textContent = text;
    this.loadingDetail.textContent = detail ?? "";
    this.errorScreen.hidden = true;
  }

  /** Set progress from 0..1. Values outside the range (or NaN) are clamped. */
  setProgress(fraction01: number, text?: string): void {
    const pct = Math.round(clamp01(fraction01) * 100);
    this.loadingBar.classList.remove("is-indeterminate");
    this.loadingBar.style.width = `${pct}%`;
    this.loadingBar.setAttribute("aria-valuenow", String(pct));
    if (text !== undefined) this.loadingText.textContent = text;
  }

  hideLoading(): void {
    this.loadingScreen.classList.add("is-hidden");
    // Remove from the layout once the fade-out transition has finished.
    window.setTimeout(() => {
      if (!this.disposed) this.loadingScreen.hidden = true;
    }, 460);
  }

  // =========================================================================
  // Error overlay
  // =========================================================================

  showError(message: string, canRetry = false): void {
    this.errorMessage.textContent = message;
    this.errorRetry.hidden = !canRetry;
    this.errorScreen.hidden = false;
    this.loadingScreen.hidden = true;
  }

  hideError(): void {
    this.errorScreen.hidden = true;
  }

  /** Register the handler invoked by #error-retry. */
  onRetry(cb: () => void): void {
    this.retryHandler = cb;
  }

  // =========================================================================
  // POI presentation
  // =========================================================================

  /** Show (or clear, with `null`) the detail panel. */
  setPoiInfo(info: PoiInfo | null): void {
    if (!info) {
      this.poiInfoEl.hidden = true;
      this.poiInfoName.textContent = "";
      this.poiInfoEn.textContent = "";
      this.poiInfoTagline.textContent = "";
      this.poiInfoDesc.textContent = "";
      this.poiInfoSource.textContent = "";
      return;
    }

    this.poiInfoName.textContent = info.name;
    this.poiInfoEn.textContent = info.nameEn;
    this.poiInfoTagline.textContent = info.tagline;
    this.poiInfoDesc.textContent = info.description;
    this.poiInfoSource.textContent = info.source;
    this.poiInfoEl.hidden = false;
    // Reset scroll so a newly selected POI always starts at the top.
    this.poiInfoDesc.parentElement?.scrollTo?.({ top: 0 });
  }

  /** Highlight one POI in the list, or clear the highlight with `null`. */
  setActivePoi(id: string | null): void {
    if (this.activePoiId === id) {
      // Still ensure the DOM agrees, cheaply.
      if (id === null || this.poiRows.get(id)?.classList.contains("is-active")) {
        return;
      }
    }

    if (this.activePoiId !== null) {
      this.poiRows.get(this.activePoiId)?.classList.remove("is-active");
      this.poiRows.get(this.activePoiId)?.removeAttribute("aria-current");
    }

    this.activePoiId = id;

    if (id !== null) {
      const row = this.poiRows.get(id);
      row?.classList.add("is-active");
      row?.setAttribute("aria-current", "true");
      // Keep the highlighted row in view when selection came from the 3D scene.
      row?.scrollIntoView({ block: "nearest" });
    }
  }

  /** Highlight the active camera preset button. */
  setActivePreset(id: string | null): void {
    for (const [presetId, btn] of this.presetButtons) {
      const on = presetId === id;
      btn.classList.toggle("is-active", on);
      btn.setAttribute("aria-pressed", on ? "true" : "false");
    }
  }

  // =========================================================================
  // Stats / mode readouts
  // =========================================================================

  setStats(s: UIState): void {
    const lines = [
      `${s.fps.toFixed(0)} FPS`,
      `${formatCount(s.drawCalls)} draw calls`,
      `${formatCount(s.triangles)} tris`,
      `画质 ${s.quality}`,
    ];
    this.statsEl.textContent = lines.join("\n");
  }

  /** Update the #btn-daylight label to reflect the current lighting mode. */
  setDaylightLabel(mode: DaylightMode): void {
    this.daylight = mode;
    this.btnDaylight.textContent = mode === "day" ? "日间" : "暮色";
    this.btnDaylight.classList.toggle("is-on", mode === "evening");
    this.btnDaylight.setAttribute(
      "title",
      mode === "day" ? "当前为日间光照，点击切换到暮色" : "当前为暮色光照，点击切换到日间"
    );
  }

  /** Reflect label visibility in the #btn-labels toggle state. */
  setLabelsVisible(v: boolean): void {
    this.labelsVisible = v;
    this.btnLabels.classList.toggle("is-on", v);
    this.btnLabels.setAttribute("aria-pressed", v ? "true" : "false");
    this.btnLabels.title = v ? "隐藏景点标注" : "显示景点标注";
  }

  /** Whether labels are currently shown (host may need this to sync state). */
  getLabelsVisible(): boolean {
    return this.labelsVisible;
  }

  /** Current lighting mode as last reported by the host. */
  getDaylightMode(): DaylightMode {
    return this.daylight;
  }

  // =========================================================================
  // Panels
  // =========================================================================

  /** Collapse / expand the POI list, used on narrow screens. */
  toggleList(): void {
    if (!this.panelPois) return;
    const collapsed = this.panelPois.classList.toggle("is-collapsed");
    this.btnToggleList.setAttribute("aria-expanded", collapsed ? "false" : "true");
  }

  isListCollapsed(): boolean {
    return this.panelPois?.classList.contains("is-collapsed") ?? false;
  }

  /**
   * Collapse the POI list without the user having to.
   *
   * Stage four asks for a clean viewing layout: on a wide screen the scene is the
   * subject, and the list is a navigation aid the visitor can open when they want
   * it. The toggle button stays visible and keeps working, so this hides nothing
   * permanently — it only changes the DEFAULT state.
   */
  collapseList(collapsed = true): void {
    if (!this.panelPois) return;
    this.panelPois.classList.toggle("is-collapsed", collapsed);
    this.btnToggleList.setAttribute("aria-expanded", collapsed ? "false" : "true");
  }

  /** Wire the collapsed header so clicking it expands the list. */
  private bindCollapsedHeader(): void {
    if (!this.panelPois) return;
    const head = this.panelPois.querySelector(".panel-head");
    if (!head) return;
    head.addEventListener("click", (e) => {
      if (!this.isListCollapsed()) return;
      // Don't double-handle the toggle button's own click.
      if ((e.target as HTMLElement).closest("button")) return;
      this.collapseList(false);
    });
  }

  private toggleHelpPanel(): void {
    if (this.helpPanel.hidden) {
      this.closeExportPanel();
      this.helpPanel.hidden = false;
    } else {
      this.closeHelpPanel();
    }
  }

  private closeHelpPanel(): void {
    this.helpPanel.hidden = true;
  }

  private toggleExportPanel(): void {
    if (this.exportPanel.hidden) {
      this.closeHelpPanel();
      this.exportPanel.hidden = false;
    } else {
      this.closeExportPanel();
    }
  }

  private closeExportPanel(): void {
    this.exportPanel.hidden = true;
  }

  // =========================================================================
  // Toast
  // =========================================================================

  /** Show a transient message; subsequent calls replace the current one. */
  toast(message: string, ms = 2400): void {
    if (this.toastTimer !== undefined) {
      window.clearTimeout(this.toastTimer);
      this.toastTimer = undefined;
    }

    this.toastEl.textContent = message;
    this.toastEl.hidden = false;
    // Force a reflow so the transition replays when a toast replaces another.
    void this.toastEl.offsetWidth;
    this.toastEl.classList.add("is-visible");

    if (ms > 0) {
      this.toastTimer = window.setTimeout(() => {
        this.toastTimer = undefined;
        if (this.disposed) return;
        this.toastEl.classList.remove("is-visible");
        window.setTimeout(() => {
          if (!this.disposed && !this.toastEl.classList.contains("is-visible")) {
            this.toastEl.hidden = true;
          }
        }, 220);
      }, ms);
    }
  }

  // =========================================================================
  // Misc
  // =========================================================================

  /**
   * Add a `data-*`-free class to <html> indicating the UI is ready. Useful for
   * CSS that should only apply after boot, and for the host to assert on.
   */
  markReady(): void {
    this.root.classList.add("ui-ready");
  }

  /** Detach every listener and clear timers. Safe to call more than once. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.toastTimer !== undefined) {
      window.clearTimeout(this.toastTimer);
      this.toastTimer = undefined;
    }

    for (const off of this.teardown) off();
    this.teardown.length = 0;

    for (const [id, handler] of this.poiClickHandlers) {
      const row = this.poiRows.get(id);
      if (row) row.removeEventListener("click", handler);
    }
    this.poiClickHandlers.clear();
    this.poiRows.clear();
    this.presetButtons.clear();
  }
}
