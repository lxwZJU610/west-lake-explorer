/**
 * Environment control panel: the UI for time of day, weather and view mode.
 *
 * WHY A SEPARATE MODULE
 * ---------------------
 * `UIController` is already ~700 lines and owns the POI list, presets, export panel and
 * help. Phase four adds a whole second control surface (clock slider, nine time buttons,
 * ten weather buttons, an intensity slider, auto-weather and three view-mode buttons).
 * Appending that to the existing controller would have doubled its size for no benefit, so
 * it lives here and mounts its own panel into the page.
 *
 * The panel is deliberately a compact strip along the bottom-right rather than a large
 * draggable window: the brief asks that the weather panel must not obscure the main view
 * (section 六: "不要让天气控制面板遮挡主要景观").
 *
 * It reads and writes ONLY the `EnvironmentController` and the camera rig; it owns no
 * scene state of its own, so it cannot drift out of sync with the render loop.
 */
import { TIME_PRESETS, WEATHERS, WEATHER_ORDER, type WeatherKind } from "../environment/EnvironmentState";
import { VIEW_MODE_LABELS, type ViewMode } from "../controls/ViewConstraints";

export interface EnvironmentPanelOptions {
  getHour(): number;
  setHour(hour: number): void;
  isPlaying(): boolean;
  setPlaying(playing: boolean): void;
  getSpeed(): number;
  setSpeed(secondsPerHour: number): void;
  getWeather(): WeatherKind;
  setWeather(kind: WeatherKind): void;
  getIntensity(): number;
  setIntensity(v: number): void;
  isAutoWeather(): boolean;
  setAutoWeather(on: boolean): void;
  getMode(): ViewMode;
  setMode(mode: ViewMode): void;
}

export interface EnvironmentPanelResult {
  element: HTMLElement;
  /** Push the current controller state into the widgets (called when the UI changes elsewhere). */
  sync(): void;
  dispose(): void;
}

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

/** Format an hour as HH:MM. */
function formatClock(hour: number): string {
  const h = Math.floor(((hour % 24) + 24) % 24);
  const m = Math.floor((hour - Math.floor(hour)) * 60);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function buildEnvironmentPanel(opts: EnvironmentPanelOptions): EnvironmentPanelResult {
  const root = el("div", "env-panel");
  root.id = "env-panel";

  // ------------------------------------------------------------------ header
  const header = el("div", "env-header");
  const title = el("div", "env-title", "时间 · 天气");
  const collapse = el("button", "env-collapse", "—");
  collapse.title = "收起/展开";
  header.append(title, collapse);
  root.append(header);

  const body = el("div", "env-body");
  root.append(body);

  // ------------------------------------------------------------------- clock
  const clockRow = el("div", "env-row env-clock-row");
  const clockLabel = el("div", "env-clock", "09:00");
  const playBtn = el("button", "env-btn env-play", "播放");
  playBtn.title = "播放/暂停时间";
  clockRow.append(clockLabel, playBtn);
  body.append(clockRow);

  const slider = el("input", "env-slider");
  slider.type = "range";
  slider.min = "0";
  slider.max = "24";
  slider.step = "0.02";
  slider.value = String(opts.getHour());
  body.append(slider);

  // Speed control: seconds of wall clock per in-game hour.
  const speedRow = el("div", "env-row env-speed-row");
  const speedLabel = el("span", "env-small", "时间流速");
  const speedSlider = el("input", "env-slider env-slider-small");
  speedSlider.type = "range";
  speedSlider.min = "0.2";
  speedSlider.max = "12";
  speedSlider.step = "0.1";
  speedSlider.value = String(opts.getSpeed());
  const speedValue = el("span", "env-small env-value", `${opts.getSpeed().toFixed(1)}s/h`);
  speedRow.append(speedLabel, speedSlider, speedValue);
  body.append(speedRow);

  // ------------------------------------------------------- time presets
  const timeGrid = el("div", "env-grid env-time-grid");
  const timeButtons: HTMLButtonElement[] = [];
  for (const p of TIME_PRESETS) {
    const b = el("button", "env-chip", p.label);
    b.title = `${p.label} (${formatClock(p.hour)})`;
    b.addEventListener("click", () => {
      opts.setHour(p.hour);
      sync();
    });
    timeButtons.push(b);
    timeGrid.append(b);
  }
  body.append(timeGrid);

  // ----------------------------------------------------------------- weather
  const weatherLabel = el("div", "env-section-label", "天气");
  body.append(weatherLabel);
  const weatherGrid = el("div", "env-grid env-weather-grid");
  const weatherButtons = new Map<WeatherKind, HTMLButtonElement>();
  for (const kind of WEATHER_ORDER) {
    const spec = WEATHERS[kind];
    const b = el("button", "env-chip", spec.label);
    b.title = spec.label;
    b.addEventListener("click", () => {
      opts.setWeather(kind);
      sync();
    });
    weatherButtons.set(kind, b);
    weatherGrid.append(b);
  }
  body.append(weatherGrid);

  // intensity + auto
  const intRow = el("div", "env-row env-int-row");
  const intLabel = el("span", "env-small", "强度");
  const intSlider = el("input", "env-slider env-slider-small");
  intSlider.type = "range";
  intSlider.min = "0";
  intSlider.max = "1";
  intSlider.step = "0.02";
  intSlider.value = String(opts.getIntensity());
  const autoBtn = el("button", "env-btn", "自动天气");
  autoBtn.title = "自动轮换天气（60 秒切换一次，带过渡）";
  autoBtn.addEventListener("click", () => {
    opts.setAutoWeather(!opts.isAutoWeather());
    sync();
  });
  intRow.append(intLabel, intSlider, autoBtn);
  body.append(intRow);

  // --------------------------------------------------------------- view mode
  const modeLabel = el("div", "env-section-label", "镜头模式");
  body.append(modeLabel);
  const modeGrid = el("div", "env-grid env-mode-grid");
  const modeButtons = new Map<ViewMode, HTMLButtonElement>();
  const MODE_ORDER: ViewMode[] = ["eye", "viewpoint", "panorama"];
  for (const m of MODE_ORDER) {
    const b = el("button", "env-chip", VIEW_MODE_LABELS[m]);
    b.addEventListener("click", () => {
      opts.setMode(m);
      sync();
    });
    modeButtons.set(m, b);
    modeGrid.append(b);
  }
  body.append(modeGrid);

  // Walking hint. The WASD bindings are invisible without this — a user who never presses a
  // key would never discover that the eye-level mode can actually be walked.
  const walkHint = el("div", "env-hint", "WASD 行走 · 拖拽环顾 · 滚轮缩放");
  body.append(walkHint);

  // ------------------------------------------------------------------ wiring
  let dragging = false;
  slider.addEventListener("pointerdown", () => {
    dragging = true;
  });
  slider.addEventListener("input", () => {
    opts.setHour(Number(slider.value));
    clockLabel.textContent = formatClock(Number(slider.value));
    // Highlight nothing in particular; the preset chips are approximate anyway.
    for (const b of timeButtons) b.classList.remove("is-active");
  });
  slider.addEventListener("pointerup", () => {
    dragging = false;
  });
  // Guard: while dragging, the render loop must not fight the slider by writing the hour
  // back into it. `sync()` below respects this flag.

  speedSlider.addEventListener("input", () => {
    const v = Number(speedSlider.value);
    opts.setSpeed(v);
    speedValue.textContent = `${v.toFixed(1)}s/h`;
  });
  intSlider.addEventListener("input", () => {
    opts.setIntensity(Number(intSlider.value));
  });
  playBtn.addEventListener("click", () => {
    opts.setPlaying(!opts.isPlaying());
    sync();
  });

  collapse.addEventListener("click", () => {
    const collapsed = root.classList.toggle("is-collapsed");
    collapse.textContent = collapsed ? "+" : "—";
  });

  // Start collapsed on phones.
  //
  // The panel is a bottom sheet there, and left expanded it covered more than half the
  // screen before the user had even moved the camera. Desktop windows are wide enough that
  // the panel sits beside the scene instead of over it.
  // Touch device OR narrow window. A landscape phone is 852x393 — WIDE enough to pass a
  // max-width test (852 > 780) while being exactly the screen that most needs the collapsed
  // sheet, because it only has 393 px of height. Pointer type is the reliable signal.
  const isTouch = window.matchMedia("(pointer: coarse)").matches;
  const isNarrow = window.matchMedia("(max-width: 900px)").matches;
  if (isTouch || isNarrow) {
    root.classList.add("is-collapsed");
    collapse.textContent = "+";
  }

  const sync = (): void => {
    const hour = opts.getHour();
    if (!dragging) slider.value = String(hour);
    clockLabel.textContent = formatClock(hour);
    playBtn.textContent = opts.isPlaying() ? "暂停" : "播放";
    playBtn.classList.toggle("is-active", opts.isPlaying());

    const playing = opts.isPlaying();
    let nearest = -1;
    let bestDiff = Infinity;
    TIME_PRESETS.forEach((p, i) => {
      const d = Math.abs(p.hour - hour);
      if (d < bestDiff) {
        bestDiff = d;
        nearest = i;
      }
    });
    timeButtons.forEach((b, i) => b.classList.toggle("is-active", !playing && i === nearest));

    const w = opts.getWeather();
    weatherButtons.forEach((b, k) => b.classList.toggle("is-active", k === w));
    autoBtn.classList.toggle("is-active", opts.isAutoWeather());
    intSlider.value = String(opts.getIntensity());

    const m = opts.getMode();
    modeButtons.forEach((b, k) => b.classList.toggle("is-active", k === m));
  };

  sync();

  return {
    element: root,
    sync,
    dispose: () => root.remove(),
  };
}
