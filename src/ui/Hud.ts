/**
 * Hud — focused helper for the two behaviours that are awkward to inline in
 * `UIController`: toast lifetime management and modal panel toggling.
 *
 * `UIController` owns the DOM wiring; this module owns the small state machines
 * so they stay testable and so the controller does not grow a second set of
 * ad-hoc timers. Nothing here touches three.js.
 */

/** A single toast queue entry. */
interface ToastEntry {
  message: string;
  ms: number;
}

/**
 * Serialises transient messages so two overlapping toasts never fight over the
 * same DOM node. Later messages replace the current one rather than queuing up
 * behind it — a status line, not a notification centre.
 */
export class ToastQueue {
  private timer: number | undefined;
  private visible = false;
  private disposed = false;
  private current: string | null = null;

  private readonly node: HTMLElement;
  private readonly onShow: (message: string) => void;
  private readonly onHide: () => void;

  constructor(
    node: HTMLElement,
    onShow: (message: string) => void,
    onHide: () => void
  ) {
    this.node = node;
    this.onShow = onShow;
    this.onHide = onHide;
  }

  /** Display `message` for `ms` milliseconds (0 = sticky until replaced). */
  show(message: string, ms = 2400): void {
    if (this.disposed) return;

    this.clearTimer();
    this.current = message;
    this.visible = true;
    this.onShow(message);

    if (ms > 0) {
      this.timer = window.setTimeout(() => {
        this.timer = undefined;
        this.hide();
      }, ms);
    }
  }

  /** Hide immediately, cancelling any pending timeout. */
  hide(): void {
    this.clearTimer();
    if (!this.visible || this.disposed) {
      this.visible = false;
      this.current = null;
      return;
    }
    this.visible = false;
    this.current = null;
    this.onHide();
  }

  /** True while a toast is on screen. */
  get isVisible(): boolean {
    return this.visible;
  }

  /** The message currently displayed, or null. */
  get message(): string | null {
    return this.current;
  }

  /** The DOM node this queue drives. */
  get element(): HTMLElement {
    return this.node;
  }

  private clearTimer(): void {
    if (this.timer !== undefined) {
      window.clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.clearTimer();
    this.visible = false;
    this.current = null;
  }
}

/**
 * Mutually-exclusive modal panels: opening one closes the others, and a click
 * on the backdrop dismisses. Escape handling stays with `UIController` so the
 * global key handler remains the single source of truth for key routing.
 */
export class ModalPanels {
  private readonly panels: HTMLElement[];
  private readonly teardown: Array<() => void> = [];

  constructor(panels: HTMLElement[]) {
    this.panels = panels;

    for (const panel of panels) {
      const listener = (ev: Event): void => {
        // Dismiss only when the backdrop itself was hit, not the panel body.
        if (ev.target === panel) this.closeAll();
      };
      panel.addEventListener("click", listener);
      this.teardown.push(() => panel.removeEventListener("click", listener));
    }
  }

  /** Show one panel, hiding every other. */
  open(panel: HTMLElement): void {
    for (const other of this.panels) {
      other.hidden = other !== panel;
    }
  }

  /** Hide every managed panel. */
  closeAll(): void {
    for (const panel of this.panels) panel.hidden = true;
  }

  /** True when every managed panel is hidden. */
  get allClosed(): boolean {
    return this.panels.every((panel) => isHidden(panel));
  }

  /** Toggle one panel; returns its new visibility. */
  toggle(panel: HTMLElement): boolean {
    const willOpen = isHidden(panel);
    if (willOpen) this.open(panel);
    else this.closeAll();
    return willOpen;
  }

  dispose(): void {
    for (const off of this.teardown) off();
    this.teardown.length = 0;
  }
}

/**
 * Read the `hidden` attribute as a real boolean.
 *
 * TS 7's DOM lib types `HTMLElement.hidden` as `string | boolean` because the
 * attribute also accepts `"until-found"`. Everything in this codebase only ever
 * uses the boolean form, so normalise at the boundary.
 */
export function isHidden(element: HTMLElement): boolean {
  return element.hidden !== false;
}

/** Clamp a 0..1 fraction, tolerating NaN from a bad progress report. */
export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

/** Scale a fraction into a whole-number percentage string, e.g. "42%". */
export function toPercentLabel(value: number): string {
  return `${Math.round(clamp01(value) * 100)}%`;
}

export type { ToastEntry };
