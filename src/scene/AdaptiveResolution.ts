/**
 * Adaptive resolution controller.
 *
 * WHY THIS EXISTS
 * ---------------
 * Frame time was measured on this project's software-rendering fallback
 * (Microsoft Basic Render Driver). The result was counter-intuitive:
 *
 *     bare renderer.render()      : ~2 ms
 *     full frame (rAF interval)   : ~445 ms
 *
 * So the cost is NOT in the scene's JavaScript and NOT in the shader work — it is
 * in getting the finished frame to the screen. On a CPU rasteriser the compositor
 * copies and presents every pixel in software, and that dominates everything else.
 *
 * This was confirmed by dropping the pixel ratio: shrinking the canvas by 8.2x in
 * area (1600x1000 -> 560x350) moved the frame rate only 2.11 -> 3.27 fps.
 *
 * IMPLICATION FOR QUALITY SETTINGS
 * --------------------------------
 * Turning geometry down buys almost nothing on such a device, while turning the
 * RESOLUTION down buys a lot. A fixed low tier is the wrong shape of answer: it
 * strips detail from a machine that is not limited by detail.
 *
 * This controller measures the real frame interval and picks the pixel ratio that
 * fits a target frame budget, so the same build stays interactive on a software
 * renderer AND sharp on a real GPU — without the user having to know the difference.
 */

export interface AdaptiveResolutionOptions {
  /** Frame time to aim for, milliseconds. 16.7 = 60 fps, 11.1 = 90 fps. */
  targetFrameMs?: number;
  /** Lowest pixel ratio allowed (0.2 = one fifth of CSS pixels). */
  minPixelRatio?: number;
  /** Highest pixel ratio allowed; also capped by the device pixel ratio. */
  maxPixelRatio?: number;
  /** Frames to ignore before making the first decision (warm-up). */
  warmupFrames?: number;
}

export interface AdaptiveResolution {
  /** Call once per frame with the measured frame time in milliseconds. */
  update(frameMs: number): void;
  /** Current pixel ratio actually in use. */
  current(): number;
  /** Force a ratio (used by diagnostics and the quality tier). */
  set(ratio: number): void;
  /** True once the controller has made at least one adjustment. */
  hasAdapted(): boolean;
}

/**
 * Build the controller.
 *
 * @param apply Called with the new pixel ratio; must resize the renderer.
 */
export function createAdaptiveResolution(
  apply: (ratio: number) => void,
  opts: AdaptiveResolutionOptions = {}
): AdaptiveResolution {
  const targetFrameMs = opts.targetFrameMs ?? 16.7;
  const minRatio = opts.minPixelRatio ?? 0.2;
  const maxRatio = Math.min(opts.maxPixelRatio ?? 1.5, window.devicePixelRatio || 1);
  const warmup = opts.warmupFrames ?? 30;

  let ratio = maxRatio;
  let frames = 0;
  let adapted = false;
  // Smoothed frame time: a single slow frame (shader compile, GC) must not trigger
  // a resolution change. 0.12 is responsive enough to settle in ~20 frames but slow
  // enough to ignore outliers.
  let smoothed = 0;
  // Frames to wait after a change before considering another, so the controller
  // cannot oscillate between two ratios.
  let cooldown = 0;

  return {
    update(frameMs: number): void {
      if (!Number.isFinite(frameMs) || frameMs <= 0 || frameMs > 4000) return;
      frames++;
      if (frames < warmup) return;

      smoothed = smoothed === 0 ? frameMs : smoothed * 0.88 + frameMs * 0.12;
      if (cooldown > 0) {
        cooldown--;
        return;
      }

      // Aim for the target with 15% headroom: running exactly at the budget makes
      // any variance show up as visible judder.
      const budget = targetFrameMs * 1.15;
      let next = ratio;

      // UNDER-BUDGET RECOVERY MUST NOT DEPEND ON BEATING VSYNC.
      //
      // The first version recovered sharpness only when the frame time fell below
      // `targetFrameMs * 0.6` (10 ms at a 16.7 ms target). That is unreachable when
      // rAF is locked to the display: at 60 fps every frame reports ~16.7-18.9 ms no
      // matter how cheap the render is. Measured on this scene: the render call itself
      // takes 1.06 ms (theoretical 939 fps), yet the ratio was pinned at 0.24 because
      // the controller could never satisfy its own recovery condition.
      //
      // The recovery test is now "we are AT or BETTER than the target frame rate",
      // which a vsync-locked 60 fps satisfies — so the controller can climb back
      // toward full resolution while the machine holds its frame rate. If raising the
      // ratio makes the frame time exceed the budget, the down-steps take it back.
      if (smoothed > budget * 1.35) {
        // Well over budget: cut resolution hard, this is the expensive case.
        next = Math.max(minRatio, ratio * 0.7);
      } else if (smoothed > budget) {
        // Slightly over: step down gently.
        next = Math.max(minRatio, ratio * 0.88);
      } else if (smoothed <= targetFrameMs * 1.06) {
        // Holding the target frame rate: recover sharpness.
        next = Math.min(maxRatio, ratio * 1.12);
      }

      // Only act on changes worth the resize cost, and quantise so the ratio does
      // not drift by invisible amounts every frame.
      if (Math.abs(next - ratio) > 0.02) {
        ratio = Math.round(next * 100) / 100;
        apply(ratio);
        cooldown = 8;
        adapted = true;
      }
    },
    current: () => ratio,
    set(r: number): void {
      ratio = Math.max(minRatio, Math.min(maxRatio, r));
      apply(ratio);
      smoothed = 0;
      cooldown = 12;
    },
    hasAdapted: () => adapted,
  };
}
