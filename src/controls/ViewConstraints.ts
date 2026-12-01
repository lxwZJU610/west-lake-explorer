/**
 * Camera view modes and the terrain-aware constraints that back them.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * Phase four, task 一. The old rig had exactly one mode — unbounded orbit — with two
 * fixed numbers as its only guard:
 *
 *     private readonly minHeight = 3.5;      // metres, GLOBAL
 *     private readonly maxDistance = 9000;
 *     controls.maxPolarAngle = Math.PI * 0.495;   // 89.1 deg, i.e. straight down
 *
 * That combination produced precisely the experience the brief describes as unacceptable:
 * the camera could sink into 夕照山's 46 m slope (a fixed 3.5 m floor knows nothing about
 * the terrain under it), climb without limit, and rotate to a top-down view of a square
 * terrain patch.
 *
 * What replaces it:
 *
 *   * three explicit modes with different bounds (eye-level walk, fixed viewpoint,
 *     bounded panorama);
 *   * a floor computed from the ACTUAL terrain height under the camera, not a constant;
 *   * collision against terrain, water and landmark volumes;
 *   * a pitch limit that differs per mode, so the panorama can look down but the
 *     eye-level mode cannot become a map view.
 *
 * The interface is deliberately small: the rig asks "where am I allowed to be?" and
 * applies the answer. Nothing here touches three.js state.
 */

/** How the user is allowed to move the camera. */
export type ViewMode = "eye" | "viewpoint" | "panorama";

export interface ViewModeSpec {
  /** Height of the camera above the local ground, metres. */
  eyeHeight: number;
  /** Hard ceiling, metres above the water plane. */
  maxAltitude: number;
  /** Lowest pitch permitted, radians from +Y (0 = straight down, PI/2 = horizon). */
  minPolar: number;
  /** Highest pitch permitted (i.e. closest to the horizon/zenith). */
  maxPolar: number;
  /** Closest the camera may approach its orbit target, metres. */
  minDistance: number;
  /** Furthest the camera may sit from its orbit target, metres. */
  maxDistance: number;
  /**
   * Horizontal radius the camera may roam from the lake centre, metres.
   * `Infinity` for modes that may travel the whole modelled area.
   */
  roamRadius: number;
  /** Whether orbit target movement (panning) is allowed at all. */
  allowPan: boolean;
}

/**
 * Mode specifications.
 *
 * The numbers are chosen from the scene's own scale, not invented:
 *
 *   * `eyeHeight` 1.65 m is standing eye height for an adult.
 *   * `maxAltitude` 60 m for the eye mode keeps the user at "a hill above the lake"
 *     rather than in the air; it is above 保俶塔's 53 m summit so the walk mode still
 *     permits standing on the highest accessible shore.
 *   * The pitch limits are the important part. Eye level: 100..172 deg from +Y, i.e.
 *     between 8 deg below the horizon and 80 deg up. That allows looking down at the
 *     water at one's feet and up at a pagoda, and makes a vertical map view impossible.
 *   * Panorama: 25..92 deg, so it can look steeply down but still never perfectly
 *     vertical (matching the brief's "bounded panorama", not a satellite view).
 */
export const VIEW_MODES: Record<ViewMode, ViewModeSpec> = {
  eye: {
    eyeHeight: 1.65,
    maxAltitude: 60,
    // POLAR ANGLES ARE MEASURED FROM +Y: 0 deg = camera directly ABOVE the target (looking
    // straight down), 90 deg = level, 180 deg = camera BELOW the target (looking up).
    //
    // The previous numbers (minPolar 100 -> then 130) were BACKWARDS: raising minPolar
    // forces the camera BELOW its target, i.e. permanently looking at the SKY. That is why
    // every preset ended up staring upward. The correct eye-level range is
    //   55 deg (tip down 35 deg, so the ground a few metres ahead is in frame)
    //   to 100 deg (slightly up; a true vertical top-down view at 0 deg stays impossible,
    //   which is the constraint the brief actually asks for).
    minPolar: (55 * Math.PI) / 180,
    maxPolar: (100 * Math.PI) / 180,
    // At eye level the camera keeps a real standoff from what it is looking at. A value of
    // 1 m let OrbitControls damp the camera right onto its target during a preset flight,
    // leaving no view direction at all (the 苏堤长桌 preset stared at the sky). 25 m is a
    // normal standing viewing distance and keeps the spring well conditioned.
    // 12 m keeps the orbit spring well-conditioned (no damping collapse onto the target)
    // while still allowing the gentle downward tilt that puts the ground in frame.
    minDistance: 12,
    // Generous: at eye level the LOOK-AT point is often a landmark hundreds of metres
    // away (the pagoda across the lake). A tight orbit radius dragged the camera toward
    // that point whenever the user stopped moving, which pulled it off the causeway in
    // testing. The real containment here is roamRadius + the terrain floor.
    maxDistance: 2600,
    roamRadius: 2600,
    allowPan: true,
  },
  viewpoint: {
    // Fixed viewpoints are standing positions too, but the orbit is allowed a little
    // more room so the user can look around the scene from the spot.
    eyeHeight: 1.65,
    maxAltitude: 60,
    minPolar: (58 * Math.PI) / 180,
    maxPolar: (102 * Math.PI) / 180,
    minDistance: 0.5,
    maxDistance: 2600,
    roamRadius: 2600,
    allowPan: false,
  },
  panorama: {
    // The bounded overview: high enough to read the lake's shape, never a plan view.
    eyeHeight: 0,
    maxAltitude: 520,
    minPolar: (25 * Math.PI) / 180,
    maxPolar: (92 * Math.PI) / 180,
    minDistance: 60,
    maxDistance: 4200,
    roamRadius: 3800,
    allowPan: true,
  },
};

/** Result of asking the collision system about a candidate position. */
export interface CorrectionResult {
  /** Corrected position. */
  x: number;
  y: number;
  z: number;
  /** True when the input had to be moved (used to detect "the user pushed into a hill"). */
  corrected: boolean;
}

/**
 * Terrain/obstacle sampler the rig needs.
 *
 * Supplied by the app so this module stays free of scene-graph dependencies.
 */
export interface CollisionSampler {
  /** Ground height at a scene position, metres above the lake plane. */
  heightAt(x: number, z: number): number;
  /** True when the position is over water. */
  isWaterAt(x: number, z: number): boolean;
  /**
   * Extra clearance required at this position, metres.
   *
   * Used for landmark volumes: standing 1.65 m above the ground is not enough inside the
   * footprint of a pagoda, so the sampler reports the building's height there and the
   * rig lifts the camera above it.
   */
  obstacleHeightAt(x: number, z: number): number;
}

/**
 * Compute the minimum permitted camera height at (x, z).
 *
 * This is the function that replaces the fixed `minHeight = 3.5`. Because the terrain
 * around West Lake rises 46 m at 夕照山 and 269 m on the far ridges, a single global
 * value is necessarily wrong somewhere: too low on the hills (camera underground) or too
 * high at the shore (camera floating).
 */
export function minimumHeight(
  sampler: CollisionSampler,
  x: number,
  z: number,
  spec: ViewModeSpec
): number {
  const ground = sampler.heightAt(x, z);
  const obstacle = sampler.obstacleHeightAt(x, z);
  // Over water the ground sample is the lake bed (negative); the camera should stay
  // above the surface plus its eye height, not above the bed.
  const base = sampler.isWaterAt(x, z) ? 0 : Math.max(0, ground);
  const solid = Math.max(base, obstacle);
  return solid + spec.eyeHeight;
}

/**
 * Push a candidate camera position back inside every constraint.
 *
 * Order matters: horizontal roam clamp first (so the vertical check samples the terrain
 * at the position the camera will actually occupy), then altitude ceiling, then the
 * ground/obstacle floor, then the orbit-distance band.
 */
export function correctPosition(
  sampler: CollisionSampler,
  spec: ViewModeSpec,
  x: number,
  y: number,
  z: number,
  target: { x: number; y: number; z: number },
  centre: { x: number; z: number }
): CorrectionResult {
  let cx = x;
  let cy = y;
  let cz = z;
  let corrected = false;

  // --- horizontal roam clamp -------------------------------------------------
  if (Number.isFinite(spec.roamRadius)) {
    const dx = cx - centre.x;
    const dz = cz - centre.z;
    const d = Math.hypot(dx, dz);
    if (d > spec.roamRadius) {
      const k = spec.roamRadius / d;
      cx = centre.x + dx * k;
      cz = centre.z + dz * k;
      corrected = true;
    }
  }

  // --- ground / obstacle floor, then the altitude ceiling -------------------
  //
  // ORDER MATTERS AND THIS WAS WRONG ONCE.
  //
  // The first version applied the altitude ceiling BEFORE the floor. Standing at 雷峰塔
  // (terrain 34.7 m) the floor there is 34.7 + 71.7 + 1.65 = 108 m, while the eye-mode
  // ceiling is 60 m: the two constraints are jointly unsatisfiable, so each frame clamped
  // down to 60 and then back up to the floor, and the camera settled at the water plane —
  // deep inside the hill.
  //
  // The floor is PHYSICAL (you cannot be inside solid matter); the ceiling is a UX
  // preference (you should not be flying). Physics wins: apply the floor first, then let
  // the ceiling lower the camera only as far as the floor allows.
  const floor = minimumHeight(sampler, cx, cz, spec);
  if (cy < floor) {
    cy = floor;
    corrected = true;
  }
  if (cy > spec.maxAltitude) {
    // Never clamp below the floor — at a landmark footprint the floor legitimately
    // exceeds the ceiling, and being inside the pagoda is worse than being above it.
    const ceiling = Math.max(spec.maxAltitude, floor);
    if (cy > ceiling) {
      cy = ceiling;
      corrected = true;
    }
  }

  // --- orbit distance band --------------------------------------------------
  const tx = target.x;
  const ty = target.y;
  const tz = target.z;
  let vx = cx - tx;
  let vy = cy - ty;
  let vz = cz - tz;
  const dist = Math.hypot(vx, vy, vz);
  if (dist > 1e-6) {
    if (dist > spec.maxDistance) {
      const k = spec.maxDistance / dist;
      cx = tx + vx * k;
      cy = ty + vy * k;
      cz = tz + vz * k;
      corrected = true;
      // Re-apply the floor: shrinking toward the target can drag the camera down.
      const f2 = minimumHeight(sampler, cx, cz, spec);
      if (cy < f2) {
        cy = f2;
        corrected = true;
      }
    } else if (dist < spec.minDistance) {
      const k = spec.minDistance / Math.max(1e-6, dist);
      cx = tx + vx * k;
      cy = ty + vy * k;
      cz = tz + vz * k;
      corrected = true;
    }
  }
  return { x: cx, y: cy, z: cz, corrected };
}

/**
 * Clamp the orbit's polar angle for a mode.
 *
 * OrbitControls stores the camera position in spherical coordinates around the target,
 * so the pitch limit has to be expressed as min/max polar angle. These are the values to
 * assign onto the controls each time the mode changes.
 */
export function polarBounds(spec: ViewModeSpec): { min: number; max: number } {
  return { min: spec.minPolar, max: spec.maxPolar };
}

/** Human-readable labels for the UI. */
export const VIEW_MODE_LABELS: Record<ViewMode, string> = {
  eye: "人眼漫游",
  viewpoint: "固定观景点",
  panorama: "全景俯瞰",
};
