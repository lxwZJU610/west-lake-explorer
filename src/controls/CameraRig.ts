/**
 * Camera rig: orbit controls, view modes, terrain collision and smooth transitions.
 *
 * PHASE-FOUR REWRITE
 * ------------------
 * The previous rig was an unbounded orbit camera with two fixed guards:
 *
 *     private readonly minHeight = 3.5;        // global, ignores terrain
 *     controls.maxPolarAngle = PI * 0.495;     // 89 deg, i.e. straight down
 *
 * On a lake whose shore is at 0 m and whose hills reach 269 m, a global 3.5 m floor is
 * wrong everywhere: it lets the camera sink into 夕照山 (46 m) and simultaneously holds it
 * 3.5 m above the water at the shore. And 89 degrees of pitch is a map view, which the
 * brief explicitly rules out.
 *
 * The rig now:
 *   * owns a `ViewMode` (eye / viewpoint / panorama) with per-mode bounds;
 *   * asks a `CollisionSampler` for the real terrain height under the camera;
 *   * applies `correctPosition` every frame, so the constraints hold everywhere rather
 *     than only near the default position;
 *   * smooths the correction so pushing into a hill eases rather than snaps.
 */
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { Vec3Like } from "../core/types";
import {
  VIEW_MODES,
  correctPosition,
  minimumHeight,
  type CollisionSampler,
  type ViewMode,
} from "./ViewConstraints";

interface Flight {
  fromPos: THREE.Vector3;
  toPos: THREE.Vector3;
  fromTarget: THREE.Vector3;
  toTarget: THREE.Vector3;
  fromFov: number;
  toFov: number;
  lift: number;
  duration: number;
  elapsed: number;
}

/** Ease in/out, gentle at both ends — right feel for a heavy camera. */
function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

export class CameraRig {
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;

  private flight: Flight | null = null;

  /**
   * WASD ground movement.
   *
   * The brief's eye-level mode is a walking viewpoint, and orbiting around a fixed look-at
   * point is an awkward way to walk: the camera swings on a sphere instead of stepping
   * forward. WASD moves the CAMERA AND ITS TARGET together along the ground, which is what
   * walking actually is. It is additive to orbit — the user can still drag to look around.
   */
  private readonly heldKeys = new Set<string>();

  /**
   * True while the user is actively dragging the view.
   *
   * Exposed because the label-occlusion pass is several hundred milliseconds of raycasting
   * and must not run mid-drag: the camera is moving continuously then, so every throttle
   * window expires and the work lands in exactly the frames the user is judging smoothness
   * by. Deferring it until the drag ends is imperceptible (labels flip when a landmark goes
   * behind a ridge, which the user is not looking at while spinning the camera).
   */
  private dragging = false;
  private readonly onDragStart = (): void => {
    this.dragging = true;
  };
  private readonly onDragEnd = (): void => {
    this.dragging = false;
  };

  /** True while a pointer drag is in progress. */
  isDragging(): boolean {
    return this.dragging;
  }

  /** Attach the drag listeners. Returns a detach function. */
  attachDragState(target: HTMLElement): () => void {
    target.addEventListener("pointerdown", this.onDragStart);
    window.addEventListener("pointerup", this.onDragEnd);
    window.addEventListener("pointercancel", this.onDragEnd);
    return () => {
      target.removeEventListener("pointerdown", this.onDragStart);
      window.removeEventListener("pointerup", this.onDragEnd);
      window.removeEventListener("pointercancel", this.onDragEnd);
    };
  }
  /** Metres per second while a movement key is held. */
  private walkSpeed = 9;
  private wasdEnabled = true;
  // Default to the eye-level walking mode: the brief requires the first frame to look
  // like standing at West Lake, not a sand-table view.
  private mode: ViewMode = "eye";
  private sampler: CollisionSampler | null = null;
  private readonly centre = { x: 0, z: 0 };

  /**
   * Smoothed correction offset.
   *
   * Applying the raw correction every frame makes the camera judder when it slides along
   * a slope (the floor moves under it by centimetres per frame). Easing toward the
   * correction keeps the motion continuous, which is what the brief asks for when it says
   * "靠近地面时应进行平滑的高度修正，避免突然跳动".
   */
  private appliedY = Number.NaN;

  constructor(canvas: HTMLCanvasElement, aspect: number) {
    // 60 deg vertical FOV. The brief asks for something close to natural human viewing
    // and specifically warns against an over-wide lens deforming the terrain; 52 deg was
    // used before, which is slightly narrow for a first-person feel, and anything past
    // ~70 deg starts to show noticeable perspective stretch at the frame edges.
    this.camera = new THREE.PerspectiveCamera(60, aspect, 0.5, 26000);
    // Placeholder until the app supplies the home viewpoint; see `setHomeView`.
    this.camera.position.set(585, 470, 1480);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.055;
    this.controls.rotateSpeed = 0.62;
    this.controls.zoomSpeed = 0.95;
    this.controls.panSpeed = 0.72;
    this.controls.screenSpacePanning = false;
    this.controls.target.set(0, 0, 0);
    this.applyModeBounds();
    this.controls.update();
  }

  /** Supply the terrain/obstacle queries the constraints need. */
  setCollisionSampler(sampler: CollisionSampler): void {
    this.sampler = sampler;
  }

  /** Lake centre used by the horizontal roam clamp. */
  setRoamCentre(x: number, z: number): void {
    this.centre.x = x;
    this.centre.z = z;
  }

  currentMode(): ViewMode {
    return this.mode;
  }

  /**
   * Switch view mode.
   *
   * Also resets the polar-angle limits on the controls — those are stored per-mode and
   * silently ignored if only the field is changed, because OrbitControls caches the
   * spherical state and will happily keep an out-of-range angle until the next input.
   */
  setMode(mode: ViewMode): void {
    const previous = this.mode;
    this.mode = mode;
    this.applyModeBounds();

    // SWITCHING MODES MUST MOVE THE CAMERA, NOT JUST RELAX ITS LIMITS.
    //
    // The first implementation only swapped constraints, so going from 人眼漫游 (standing
    // at 4 m on the 苏堤) to 全景俯瞰 left the camera exactly where it was and merely
    // ALLOWED it to rise. The user saw an identical frame and concluded the button did
    // nothing — verified in testing: the 全景俯瞰 shot was indistinguishable from eye level.
    //
    // Each transition now flies to a representative position for the target mode, using the
    // existing flight easing so it reads as a smooth sweep rather than a jump.
    if (mode === "panorama" && previous !== "panorama") {
      this.flyTo({ x: 520, y: 330, z: 1180 }, { x: -140, y: 10, z: -220 }, 1500);
      return;
    }
    if (mode !== "panorama" && previous === "panorama") {
      // Returning to a standing mode: descend to that mode's ground floor near the current
      // horizontal position rather than teleporting home, so the user keeps their bearings.
      const spec = VIEW_MODES[mode];
      const p = this.camera.position;
      const floor = this.sampler ? minimumHeight(this.sampler, p.x, p.z, spec) : 4;
      this.flyTo({ x: p.x, y: floor, z: p.z }, { x: p.x + 60, y: floor, z: p.z - 60 }, 1200);
      return;
    }

    this.enforceBounds(0, true);
  }

  /** Attach keyboard listeners for WASD walking. Returns a detach function. */
  attachWalkControls(target: Window): () => void {
    const down = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      const k = e.key.toLowerCase();
      if (k === "w" || k === "a" || k === "s" || k === "d") {
        this.heldKeys.add(k);
      }
    };
    const up = (e: KeyboardEvent) => {
      this.heldKeys.delete(e.key.toLowerCase());
    };
    // Losing focus mid-hold would otherwise leave a key stuck down.
    const blur = () => this.heldKeys.clear();
    target.addEventListener("keydown", down);
    target.addEventListener("keyup", up);
    target.addEventListener("blur", blur);
    return () => {
      target.removeEventListener("keydown", down);
      target.removeEventListener("keyup", up);
      target.removeEventListener("blur", blur);
      this.heldKeys.clear();
    };
  }

  setWalkSpeed(mps: number): void {
    this.walkSpeed = Math.max(0.5, mps);
  }

  isWalking(): boolean {
    return this.heldKeys.size > 0;
  }

  /**
   * Move camera + target together along the ground for this frame.
   *
   * Only in the eye-level and viewpoint modes: a panorama camera should stay put. The move
   * is applied to BOTH camera and target so the view direction does not rotate as the user
   * walks — dragging still aims.
   */
  private applyWalk(deltaMs: number): void {
    if (!this.wasdEnabled || this.heldKeys.size === 0) return;
    if (this.mode === "panorama" || this.flight) return;

    // Forward = the camera's horizontal heading (where it is looking, flattened).
    const dir = new THREE.Vector3();
    this.camera.getWorldDirection(dir);
    dir.y = 0;
    if (dir.lengthSq() < 1e-6) dir.set(0, 0, -1);
    dir.normalize();
    const right = new THREE.Vector3(-dir.z, 0, dir.x); // 90 deg right of forward

    const move = new THREE.Vector3();
    if (this.heldKeys.has("w")) move.add(dir);
    if (this.heldKeys.has("s")) move.sub(dir);
    if (this.heldKeys.has("d")) move.add(right);
    if (this.heldKeys.has("a")) move.sub(right);
    if (move.lengthSq() < 1e-6) return;
    move.normalize().multiplyScalar((this.walkSpeed * deltaMs) / 1000);

    // A minimum-height clamp can lift a walker uphill but cannot lower them
    // again. Follow the deck only if this step began at standing height.
    const pos = this.camera.position;
    const from = this.sampler?.walkableSurfaceAt(pos.x, pos.z);
    if (from?.kind === "bridge" && this.sampler) {
      const eye = VIEW_MODES[this.mode].eyeHeight;
      if (Math.abs(pos.y - from.height - eye) < 0.05) {
        const to = this.sampler.walkableSurfaceAt(pos.x + move.x, pos.z + move.z);
        if (to && to.kind !== "terrain" && to.height < from.height) {
          pos.y = to.height + eye;
        }
      }
    }
    pos.add(move);
    this.controls.target.add(move);
    // The floor / roam clamp runs afterwards in enforceBounds.
  }

  private applyModeBounds(): void {
    const spec = VIEW_MODES[this.mode];
    this.controls.minDistance = spec.minDistance;
    this.controls.maxDistance = spec.maxDistance;
    this.controls.minPolarAngle = spec.minPolar;
    this.controls.maxPolarAngle = spec.maxPolar;
    this.controls.enablePan = spec.allowPan;
  }

  /** Select bounds for an authored view without triggering a second mode flight. */
  flyToView(position: Vec3Like, target: Vec3Like, durationMs: number, fov = 60): void {
    this.mode = position.y > VIEW_MODES.eye.maxAltitude ? "panorama" : "eye";
    this.applyModeBounds();
    this.flyTo(position, target, durationMs, fov);
  }

  /**
   * Fly to a viewpoint over `durationMs`.
   *
   * The destination is pre-corrected against the mode's constraints so a preset can never
   * deliver the camera inside a hill; the per-frame correction then keeps it legal during
   * the flight.
   */
  flyTo(position: Vec3Like, target: Vec3Like, durationMs = 1400, fov?: number): void {
    const fromPos = this.camera.position.clone();
    const fromTarget = this.controls.target.clone();

    const toTarget = new THREE.Vector3(target.x, target.y, target.z);
    const toPos = new THREE.Vector3(position.x, position.y, position.z);

    const distance = fromPos.distanceTo(toPos);

    // KEEP THE CAMERA WHERE THE PRESET PUT IT; PUSH THE TARGET FURTHER OUT INSTEAD.
    //
    // OrbitControls keeps a spring between camera and target, so a very short separation
    // makes the damping collapse the camera onto its target and lose all view direction.
    //
    // The first attempt at fixing that MOVED THE CAMERA to 25 m from the target — which threw
    // away the preset coordinates and dropped the camera 16 m off the causeway into the trees.
    // The camera position is the thing the preset is telling us; the look-at point is only a
    // direction. So the standoff is applied by extending the TARGET along the existing view
    // ray, which preserves both the camera position and the intended aim.
    {
      const away = new THREE.Vector3().subVectors(toTarget, toPos);
      const d = away.length();
      const MIN_STANDOFF = 25;
      if (d < MIN_STANDOFF) {
        // Degenerate aim (target on top of camera): fall back to the mode's default heading.
        if (d < 1e-3) away.set(0, -0.08, 1);
        away.normalize().multiplyScalar(MIN_STANDOFF);
        toTarget.copy(toPos).add(away);
      }
    }

    if (this.sampler) {
      const c = correctPosition(
        this.sampler,
        VIEW_MODES[this.mode],
        toPos.x,
        toPos.y,
        toPos.z,
        { x: toTarget.x, y: toTarget.y, z: toTarget.z },
        this.centre
      );
      toPos.set(c.x, c.y, c.z);
    }

    this.flight = {
      fromPos,
      toPos,
      fromTarget,
      toTarget,
      fromFov: this.camera.fov,
      lift: distance > 900 ? Math.min(distance * 0.12, 300) : 0,
      toFov: fov ?? this.camera.fov,
      duration: Math.max(1, durationMs),
      elapsed: 0,
    };
  }

  /** True while a scripted move is running. */
  get isFlying(): boolean {
    return this.flight !== null;
  }

  /** Cancel any scripted move (e.g. the user grabbed the mouse). */
  cancelFlight(): void {
    this.flight = null;
  }

  /** Call once per frame. */
  update(deltaMs: number): void {
    if (this.flight) {
      const f = this.flight;
      f.elapsed += deltaMs;
      const raw = Math.min(1, f.elapsed / f.duration);
      const t = easeInOutCubic(raw);

      this.camera.position.lerpVectors(f.fromPos, f.toPos, t);
      this.camera.position.y += 4 * t * (1 - t) * f.lift;
      this.controls.target.lerpVectors(f.fromTarget, f.toTarget, t);
      this.camera.fov = f.fromFov + (f.toFov - f.fromFov) * t;
      this.camera.updateProjectionMatrix();

      if (raw >= 1) this.flight = null;
    }

    this.applyWalk(deltaMs);
    this.controls.update();
    this.enforceBounds(deltaMs, false);
  }

  /**
   * Apply the mode constraints.
   *
   * @param deltaMs frame time, used to ease the vertical correction
   * @param immediate skip smoothing (used when switching modes, where a visible glide from
   *                  an illegal position would look like the camera falling)
   */
  private enforceBounds(deltaMs: number, immediate: boolean): void {
    if (!this.sampler) {
      // Without terrain data the best that can be done is the old water-plane floor.
      if (this.camera.position.y < 3.5) this.camera.position.y = 3.5;
      return;
    }
    const spec = VIEW_MODES[this.mode];
    const pos = this.camera.position;
    const target = this.controls.target;

    // HARD FLOOR, APPLIED BEFORE ANYTHING ELSE.
    //
    // Diagnostic trace showed the camera sinking from 54 m to 18 m on a hilltop whose
    // terrain is 34 m with a 112 m floor —  was reporting "no correction
    // needed" every frame while OrbitControls dragged the camera down its target sphere.
    // Rather than trust that path, the physical floor is now enforced unconditionally here,
    // first, so no later step can put the camera inside the ground.
    {
      const hardFloor = minimumHeight(this.sampler, pos.x, pos.z, spec);
      if (pos.y < hardFloor) {
        pos.y = hardFloor;
        this.appliedY = hardFloor;
      }
    }

    // KEEP THE ORBIT TARGET AT EYE LEVEL, NOT AT y = 0.
    //
    // This is the root cause of the camera cutting through the mountain. When the camera
    // stood on 夕照山 the floor lifted it to y = 112, but the orbit target stayed at y = 0, so
    // the camera was directly ABOVE its target: polar angle 0 deg. The eye-mode limit is
    // minPolar = 100 deg, so OrbitControls dutifully swung the camera down to 100 deg — which
    // put it at y = -19, i.e. buried in the hillside. Every frame it was lifted by the floor
    // and pushed back down by the polar clamp.
    //
    // The fix is that the target must travel with the camera vertically: a person looking at
    // a view from a hill aims at something roughly at their own height, not at sea level.
    // The target is pinned to the GROUND under it — never lifted by the camera eye height.
    //
    // The earlier version used heightAt + eyeHeight, which on the causeway (where the
    // collision sampler returns the 2.4 m DECK surface) put the target at 4.05 m — exactly
    // the camera height. The view then had zero downward tilt and faced the sky. Pinning the
    // target to the ground keeps a real downward angle on flat ground and still prevents the
    // "camera above its target on a hill" polar-clamp problem, because the floor under the
    // TARGET rises with the hill too.
    const targetGroundY = Math.max(0, this.sampler.walkableSurfaceAt(target.x, target.z)?.height ?? 0);
    if (target.y < targetGroundY) target.y = targetGroundY;

    const result = correctPosition(
      this.sampler,
      spec,
      pos.x,
      pos.y,
      pos.z,
      { x: target.x, y: target.y, z: target.z },
      this.centre
    );

    if (!result.corrected) {
      // Keep the smoothing state aligned with reality so a later correction eases from
      // the right value rather than from a stale one.
      this.appliedY = pos.y;
      return;
    }

    if (immediate || !Number.isFinite(this.appliedY)) {
      pos.set(result.x, result.y, result.z);
      this.appliedY = result.y;
      return;
    }

    pos.x = result.x;
    pos.z = result.z;

    // THE HARD FLOOR IS APPLIED IMMEDIATELY — NEVER EASED.
    //
    // The previous version eased  toward the corrected height at ~10% per frame
    // and then clamped with the floor. When the terrain under the camera was MUCH higher
    // than its current height (walking into a hillside: ground 34 m, camera 24 m and
    // falling) the eased value could never catch up: the horizontal position was snapped a
    // little further into the slope every frame, the ground rose faster than the eased Y,
    // and the camera sank deeper — the user-visible result was the camera going straight
    // through the mountain.
    //
    // Being inside solid ground is a hard constraint, not a comfort tweak, so it snaps. The
    // easing is kept only for the case where the correction is a SMALL, upward nudge (the
    // camera brushing a slope while walking), where a snap would jitter.
    const floor = minimumHeight(this.sampler, pos.x, pos.z, spec);
    if (pos.y < floor) {
      pos.y = floor;
      this.appliedY = floor;
      return;
    }
    const k = 1 - Math.pow(0.001, Math.min(0.05, deltaMs / 1000));
    this.appliedY += (result.y - this.appliedY) * k;
    // Ease toward the corrected Y but never below the hard floor.
    pos.y = Math.max(this.appliedY, floor);
  }

  /** Minimum permitted height at the camera's current position (diagnostics/UI). */
  floorAt(x: number, z: number): number {
    if (!this.sampler) return 3.5;
    return minimumHeight(this.sampler, x, z, VIEW_MODES[this.mode]);
  }

  setAspect(aspect: number): void {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  dispose(): void {
    this.controls.dispose();
  }
}
