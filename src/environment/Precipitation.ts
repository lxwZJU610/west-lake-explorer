/**
 * Precipitation: rain and snow.
 *
 * Phase four, section 四.1 requires the particles to have quantity, speed and direction
 * driven by the weather state, and section 七 forbids creating geometry or materials per
 * frame. Both are satisfied by two fixed `Points` buffers that are allocated ONCE and then
 * animated by moving their vertex positions inside a wrapping volume that follows the
 * camera — the standard "recycling particle box" approach. The count is controlled by
 * drawing only the first N points (`geometry.setDrawRange`), so changing intensity never
 * allocates anything.
 *
 * The system is deliberately not a physics simulation. Rain and snow here are visual
 * volume cues; what makes them read correctly is that they move with the camera, fall with
 * a plausible speed and slant, and are lit by the environment so they do not glow at night.
 */
import * as THREE from "three";

export interface PrecipitationResult {
  group: THREE.Group;
  /** Update per frame. `camera` positions the recycling volume around the viewer. */
  update: (dtSeconds: number, camera: THREE.Camera, opts: { rain: number; snow: number; night: number }) => void;
  setIntensity: (rainAmount: number, snowAmount: number) => void;
  dispose: () => void;
}

/** Half-size of the recycling box around the camera, metres. */
// Recycling volume half-size. 90 m spread the rain so thin that only a handful of drops
// ever fell near the camera; 30 m keeps the whole volume inside the visible near field,
// so the rain reads as a curtain rather than as scattered specks.
const BOX = 30;
/** Total points allocated for each system (upper bound on visible particles). */
const MAX_RAIN = 2600;
const MAX_SNOW = 2200;

/**
 * Rain as short vertical streaks.
 *
 * `Points` cannot draw a streak, and a `LineSegments` for 6000 drops costs more than it is
 * worth at the scales involved. Instead each drop is a single point rendered with a small
 * square sprite whose alpha is elongated by the shader below — at the distances the rain
 * is seen from, that reads as motion blur rather than as dots.
 */
export function buildPrecipitation(): PrecipitationResult {
  const group = new THREE.Group();
  group.name = "precipitation";

  // --- rain -----------------------------------------------------------------
  //
  // RAIN IS LineSegments, NOT Points.
  //
  // Two attempts at point sprites failed for a reason that cannot be tuned away: a
  // raindrop visible at 10-40 m is only ~3-8 px across, and inside a 3 px point there is
  // no room to draw a "thin streak" — the fragment shader either fills the whole square or
  // discards it, so the rain rendered as white dots (or, when enlarged to show a streak,
  // as big soft squares).
  //
  // A line is the correct primitive: two vertices per drop, one at the head and one ~1.2 m
  // above it along the fall direction. The GPU guarantees at least a 1 px line, so the drop
  // stays visible at any distance, and its length is a real world-space quantity that
  // shortens correctly with perspective.
  const rainGeo = new THREE.BufferGeometry();
  const rainPos = new Float32Array(MAX_RAIN * 2 * 3);
  const rainSeed = new Float32Array(MAX_RAIN * 2);
  const rainHead = new Float32Array(MAX_RAIN * 3);
  for (let i = 0; i < MAX_RAIN; i++) {
    const x = (Math.random() - 0.5) * 2 * BOX;
    const y = Math.random() * BOX;
    const z = (Math.random() - 0.5) * 2 * BOX;
    rainHead[i * 3] = x;
    rainHead[i * 3 + 1] = y;
    rainHead[i * 3 + 2] = z;
    const seed = 0.6 + Math.random() * 0.8;
    rainSeed[i * 2] = seed;
    rainSeed[i * 2 + 1] = seed;
  }
  rainGeo.setAttribute("position", new THREE.BufferAttribute(rainPos, 3));
  rainGeo.setAttribute("aSeed", new THREE.BufferAttribute(rainSeed, 1));
  rainGeo.setDrawRange(0, 0);

  const rainMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
    uniforms: {
      uColor: { value: new THREE.Color(0xaebccb) },
      uOpacity: { value: 0.42 },
    },
    vertexShader: `
      attribute float aSeed;
      varying float vSeed;
      void main() {
        vSeed = aSeed;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      uniform float uOpacity;
      varying float vSeed;
      void main() {
        gl_FragColor = vec4(uColor, uOpacity * (0.5 + vSeed * 0.5));
      }
    `,
  });

  const rainLines = new THREE.LineSegments(rainGeo, rainMat);
  rainLines.frustumCulled = false; // the volume follows the camera
  rainLines.renderOrder = 5;
  group.add(rainLines);

  // --- snow -----------------------------------------------------------------
  const snowGeo = new THREE.BufferGeometry();
  const snowPos = new Float32Array(MAX_SNOW * 3);
  const snowSeed = new Float32Array(MAX_SNOW);
  for (let i = 0; i < MAX_SNOW; i++) {
    snowPos[i * 3] = (Math.random() - 0.5) * 2 * BOX;
    snowPos[i * 3 + 1] = Math.random() * BOX;
    snowPos[i * 3 + 2] = (Math.random() - 0.5) * 2 * BOX;
    snowSeed[i] = 0.5 + Math.random() * 1.0;
  }
  snowGeo.setAttribute("position", new THREE.BufferAttribute(snowPos, 3));
  snowGeo.setAttribute("aSeed", new THREE.BufferAttribute(snowSeed, 1));
  snowGeo.setDrawRange(0, 0);

  const snowMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uColor: { value: new THREE.Color(0xf2f6fa) },
      uOpacity: { value: 0.9 },
      uSize: { value: 3.4 },
    },
    vertexShader: `
      attribute float aSeed;
      uniform float uSize;
      varying float vSeed;
      void main() {
        vSeed = aSeed;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mv;
        // Snowflakes ARE larger than raindrops (a few cm), but still small on screen; the
        // variation is real and comes from aSeed. Clamped like the rain so a flake drifting
        // right past the lens cannot fill the frame.
        float dist = max(1.0, -mv.z);
        // Flakes are small and soft: 1.5-6 px through the working range. The previous
        // 2-13 px range made them read as white golf balls, quite unlike snow.
        gl_PointSize = clamp((1.2 + aSeed * 2.2) * (30.0 / dist), 1.5, 6.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      uniform float uOpacity;
      varying float vSeed;
      void main() {
        vec2 p = gl_PointCoord - vec2(0.5);
        float d = length(p);
        // Soft, slightly feathered disc: a hard-edged circle reads as a star/ball, a
        // feathered one reads as a snowflake catching light.
        float a = smoothstep(0.5, 0.0, d) * uOpacity * (0.5 + vSeed * 0.4);
        if (a < 0.01) discard;
        gl_FragColor = vec4(uColor, a);
      }
    `,
  });

  const snowPoints = new THREE.Points(snowGeo, snowMat);
  snowPoints.frustumCulled = false;
  snowPoints.renderOrder = 5;
  group.add(snowPoints);

  let rainCount = 0;
  let snowCount = 0;
  // Per-particle fall phase, so the wrapping does not make every drop move in lockstep.
  const rainY = new Float32Array(MAX_RAIN);
  const snowY = new Float32Array(MAX_SNOW);
  const snowPhase = new Float32Array(MAX_SNOW);
  for (let i = 0; i < MAX_RAIN; i++) rainY[i] = Math.random() * BOX;
  for (let i = 0; i < MAX_SNOW; i++) {
    snowY[i] = Math.random() * BOX;
    snowPhase[i] = Math.random() * Math.PI * 2;
  }

  const tmp = new THREE.Vector3();

  const setIntensity = (rainAmount: number, snowAmount: number): void => {
    // The weather spec gives a particle count; map it onto the allocated pool.
    rainCount = Math.min(MAX_RAIN, Math.round(rainAmount));
    snowCount = Math.min(MAX_SNOW, Math.round(snowAmount));
    // Rain is LineSegments: drawRange counts VERTICES, and each drop uses two of them.
    rainGeo.setDrawRange(0, rainCount * 2);
    snowGeo.setDrawRange(0, snowCount);
    rainLines.visible = rainCount > 0;
    snowPoints.visible = snowCount > 0;
  };

  const update = (
    dtSeconds: number,
    camera: THREE.Camera,
    opts: { rain: number; snow: number; night: number }
  ): void => {
    setIntensity(opts.rain, opts.snow);
    // Precipitation must not glow at night: the sprite colour follows the ambient level.
    const lum = 0.32 + opts.night * 0.0 + (1 - opts.night) * 0.5;
    rainMat.uniforms.uColor.value.setRGB(lum * 0.72, lum * 0.78, lum * 0.86);
    snowMat.uniforms.uColor.value.setRGB(0.55 + lum * 0.42, 0.58 + lum * 0.4, 0.62 + lum * 0.36);

    if (rainCount > 0) {
      camera.getWorldPosition(tmp);
      const pos = rainGeo.getAttribute("position") as THREE.BufferAttribute;
      const arr = pos.array as Float32Array;
      const fall = 26; // m/s, heavy rain
      // Streak length in world metres, before the perspective shortening. 1.4 m is about
      // what a 26 m/s drop smears over a 50 ms eye exposure.
      const STREAK = 1.4;
      for (let i = 0; i < rainCount; i++) {
        rainY[i] -= fall * dtSeconds * rainSeed[i];
        if (rainY[i] < 0) rainY[i] += BOX;
        const hx = rainHead[i * 3];
        const hz = rainHead[i * 3 + 2];
        // Head vertex (bottom of the streak).
        arr[i * 6] = hx;
        arr[i * 6 + 1] = rainY[i];
        arr[i * 6 + 2] = hz;
        // Tail vertex (STRIDE=3 later; offset by one vertex).
        arr[i * 6 + 3] = hx + 0.12; // slight lean so rain is not perfectly vertical
        arr[i * 6 + 4] = rainY[i] + STREAK;
        arr[i * 6 + 5] = hz;
      }
      // Same smooth-follow fix as the snow (see below): snapping to 60 m blocks made the
      // whole rain field jump sideways when the camera crossed a boundary.
      rainLines.position.set(tmp.x, tmp.y - BOX * 0.55, tmp.z);
      pos.needsUpdate = true;
    }

    if (snowCount > 0) {
      camera.getWorldPosition(tmp);
      const pos = snowGeo.getAttribute("position") as THREE.BufferAttribute;
      const arr = pos.array as Float32Array;
      const fall = 1.6; // m/s, slow
      const t = performance.now() * 0.001;
      for (let i = 0; i < snowCount; i++) {
        snowY[i] -= fall * dtSeconds * snowSeed[i];
        if (snowY[i] < 0) snowY[i] += BOX;
        arr[i * 3 + 1] = snowY[i];
        // Lateral drift so flakes do not fall in straight parallel lines.
        arr[i * 3] = snowPos[i * 3] + Math.sin(t * 0.7 + snowPhase[i]) * 1.8;
        arr[i * 3 + 2] = snowPos[i * 3 + 2] + Math.cos(t * 0.5 + snowPhase[i]) * 1.4;
      }
      // FOLLOW THE CAMERA SMOOTHLY, NOT IN 60 m BLOCKS.
      //
      // The previous version snapped the whole point cloud to multiples of 2*BOX (60 m):
      //     position = round(camX / 60) * 60
      // Every time the camera crossed a 60 m boundary the ENTIRE snow field teleported 60 m
      // sideways — the flakes visibly "rolled" across the screen. The user reported this as
      // "滚动白点" under light snow.
      //
      // Now the cloud simply centres on the camera each frame. Because the flakes wrap inside
      // the box independently, a smooth follow is invisible: the density is uniform, so you
      // cannot tell the volume moved.
      snowPoints.position.set(tmp.x, tmp.y - BOX * 0.5, tmp.z);
      pos.needsUpdate = true;
    }
  };

  return {
    group,
    update,
    setIntensity,
    dispose: () => {
      rainGeo.dispose();
      snowGeo.dispose();
      rainMat.dispose();
      snowMat.dispose();
      group.clear();
    },
  };
}
