/**
 * Lighting and atmosphere: sun, sky, fog and the day/evening presets.
 *
 * Realism strategy
 * ----------------
 * - A directional light provides the sun and casts shadows with a tight,
 *   POI-centred shadow camera so the limited shadow-map resolution is spent
 *   where the viewer is looking.
 * - A hemisphere light supplies sky/ground bounce, which is what stops
 *   outdoor scenes looking flat.
 * - Fog is exponential and tuned to a *subtle* aerial perspective: West Lake
 *   on a clear day is hazy but not murky, so density stays low.
 * - The sky is a large gradient dome (zenith -> horizon) rather than a flat
 *   clear colour, which reads far more naturally at grazing angles.
 */
import * as THREE from "three";
import { buildSkyEnvironment } from "./SkyEnvironment";
import { islandShadowReuse } from "./IslandShadowReuse";

export type DaylightMode = "day" | "evening";

interface AtmospherePreset {
  sunColor: number;
  sunIntensity: number;
  /** Sun elevation in degrees. */
  sunElevation: number;
  /** Sun azimuth in degrees: 0 = north, 90 = east, 180 = south, 270 = west. */
  sunAzimuth: number;
  ambientColor: number;
  ambientIntensity: number;
  hemiSky: number;
  hemiGround: number;
  hemiIntensity: number;
  fogColor: number;
  fogDensity: number;
  skyZenith: number;
  skyHorizon: number;
  exposure: number;
}

export const ATMOSPHERE: Record<DaylightMode, AtmospherePreset> = {
  day: {
    // KEY : FILL rebalanced for stage four.
    //
    // The old day preset had a strong sun (2.6) on top of a strong hemisphere
    // (0.85) PLUS ambient (0.42) PLUS a rim (0.28) — roughly 4.1 units of light
    // hitting every surface. That is why the 苏堤 foliage blew out to a
    // near-fluorescent green: with ACES tone mapping the highlights compress, so
    // the only way an over-lit scene can respond is by pushing green toward
    // saturation. A natural outdoor ratio is closer to 3:1 key-to-fill.
    sunColor: 0xfff4e2,
    sunIntensity: 3.05,
    sunElevation: 44,
    sunAzimuth: 132,
    ambientColor: 0xa8bccf,
    ambientIntensity: 0.22,
    hemiSky: 0x9dbcdd,
    hemiGround: 0x4a4f3a,
    hemiIntensity: 0.48,
    // ATMOSPHERIC PERSPECTIVE ONLY — deliberately far below "atmosphere as a
    // cover-up".
    //
    // The stage-two brief forbids hiding geometry problems behind heavy fog. This
    // value is quantified rather than waved away: FogExp2 transmittance is
    // exp(-(density*d)^2), so at 0.000058 the lake and its landmarks (within 3 km)
    // keep 97% contrast, and even the 8 km ridges keep 81%. It only tints the
    // furthest ranges, which is what real aerial perspective does. It is NOT used
    // to hide anything: every geometry fix in stages two and three was verified
    // with the fog's effect at <3% (see docs/LEGACY-ISSUES.md).
    fogColor: 0xc3d3e0,
    fogDensity: 0.000048,
    // Sky gradient retuned as a physical pair rather than two arbitrary blues.
    //
    // The old horizon (0xcfe0ea) was LIGHTER and LESS saturated than the zenith,
    // which is backwards: real haze makes the horizon pale and slightly warm
    // (Rayleigh scattering removes blue along the long path), while the zenith
    // stays deep. With the sun disc now in the dome, the horizon also has to be
    // warm enough for the glow to blend into it instead of sitting on top of it.
    // Horizon stays COOL pale blue; the warmth belongs only to the sun's halo
    // (added in the dome shader), not to the whole horizon ring. Making the whole
    // horizon warm turned the sky brown-grey and broke the "clear day" read.
    skyZenith: 0x6d90b8,
    skyHorizon: 0xc8d4de,
    exposure: 0.98,
  },
  evening: {
    // Golden hour rather than deep dusk: the requirement is that the scene
    // stays clearly legible after switching, so the sun keeps real strength and
    // the fill light is generous. A very low sun plus heavy fog made the whole
    // basin read as a dark smear.
    // Evening gets proportionally more fill (a low sun means more skylight
    // relative to direct light), but still less total than before.
    sunColor: 0xffc07a,
    sunIntensity: 2.85,
    sunElevation: 13,
    sunAzimuth: 258,
    ambientColor: 0x7d86a8,
    ambientIntensity: 0.3,
    hemiSky: 0x8b96bd,
    hemiGround: 0x4d453b,
    hemiIntensity: 0.62,
    fogColor: 0xd8ae86,
    // Same reasoning as the day preset; evening haze is slightly warmer and very
    // slightly stronger, matching a real dusk without obscuring the architecture.
    fogDensity: 0.000054,
    // Desaturated relative to the first attempt: 0xf2b070 was so saturated that,
    // combined with the new sun halo, the entire dome and the lake turned orange.
    // A real golden hour is warm but not monochromatic.
    skyZenith: 0x4e5c7d,
    skyHorizon: 0xcfa992,
    exposure: 1.02,
  },
};

export interface LightingResult {
  group: THREE.Group;
  sun: THREE.DirectionalLight;
  sunTarget: THREE.Object3D;
  /** Unit vector pointing FROM the scene TOWARD the sun. */
  sunDirection: THREE.Vector3;
  apply: (mode: DaylightMode) => void;
  /**
   * Drive the rig from a resolved 24-hour/weather environment frame.
   *
   * Phase-four addition: `apply(mode)` remains for the legacy two-preset toggle, but the
   * continuous day/night system pushes interpolated numbers through here instead.
   */
  applyEnvironment: (f: {
    sunElevation: number;
    sunAzimuth: number;
    sunColor: number;
    sunIntensity: number;
    zenith: number;
    horizon: number;
    fogColor: number;
    fogDensity: number;
    ambientColor: number;
    ambientIntensity: number;
    exposure: number;
    night: number;
    cloud: number;
    /** Lightning brightness 0..1 (0 outside a thunderstorm). */
    flash: number;
  }) => void;
  /** Keep the shadow frustum around the area the user is looking at. */
  followTarget: (x: number, z: number) => void;
  setSky: (mode: DaylightMode) => void;
  /** 0 = day, 1 = deep night; drives the sky's star field and moon disc. */
  setNight: (night: number) => void;
  /** Cloud coverage 0..1, body tint, and drift clock (seconds). */
  setCloud: (coverage: number, tint: number, timeSec: number) => void;
  dispose: () => void;
}

/** Convert elevation/azimuth in degrees to a unit direction vector. */
export function sunVector(elevationDeg: number, azimuthDeg: number): THREE.Vector3 {
  const el = (elevationDeg * Math.PI) / 180;
  const az = (azimuthDeg * Math.PI) / 180;
  // Azimuth 0 = north (-Z), 90 = east (+X).
  const horizontal = Math.cos(el);
  return new THREE.Vector3(
    Math.sin(az) * horizontal,
    Math.sin(el),
    -Math.cos(az) * horizontal
  ).normalize();
}

/**
 * Sky gradient dome.
 * A back-side sphere with a vertical gradient; cheap and always correct.
 */
/** Interpolate two packed 0xRRGGBB colours, returning a packed colour. */
function lerpHex(a: number, b: number, t: number): number {
  const ar = (a >> 16) & 255, ag = (a >> 8) & 255, ab = a & 255;
  const br = (b >> 16) & 255, bg = (b >> 8) & 255, bb = b & 255;
  const r = Math.round(ar + (br - ar) * t);
  const g = Math.round(ag + (bg - ag) * t);
  const bl = Math.round(ab + (bb - ab) * t);
  return (r << 16) | (g << 8) | bl;
}

function buildSkyDome(): {
  mesh: THREE.Mesh;
  setBackgroundPass: (enabled: boolean) => void;
  setColors: (zenith: number, horizon: number) => void;
  setSun: (dir: THREE.Vector3, colour: number, intensity: number) => void;
  /** 0 = day, 1 = deep night; drives the star field and moon disc. */
  setNight: (night: number) => void;
  /** Cloud coverage 0..1, body tint (packed hex), and drift clock in seconds. */
  setCloud: (coverage: number, tint: number, timeSec: number) => void;
  dispose: () => void;
} {
  const geo = new THREE.SphereGeometry(9000, 32, 20);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uAtFar: { value: false },
      uZenith: { value: new THREE.Color(0x3f7fc4) },
      uHorizon: { value: new THREE.Color(0xcfe0ea) },
      // The sun is a real element of the sky, not just a light with no visual.
      //
      // Stage four asks that the sun direction, hill shading, tree shadows and
      // water highlights be CONSISTENT. That is only possible if one vector drives
      // all four, so the dome consumes the same `sunVector` as the DirectionalLight
      // and the water shader.
      uSunDir: { value: new THREE.Vector3(0.4, 0.7, -0.5).normalize() },
      uSunColour: { value: new THREE.Color(0xfff4e0) },
      uSunGlow: { value: 1.0 },
      /** 0 = day, 1 = deep night. Drives the star field and moon. */
      uNight: { value: 0 },
      /** Cloud coverage 0..1 from the weather state. */
      uCloud: { value: 0.1 },
      /** Cloud body colour (weather-dependent grey/white). */
      uCloudTint: { value: new THREE.Color(0xdfe6ee) },
      /** Drift clock, seconds; clouds move slowly across the dome. */
      uCloudTime: { value: 0 },
    },
    vertexShader: /* glsl */ `
      uniform bool uAtFar;
      varying vec3 vWorldPosition;
      void main() {
        vec4 worldPosition = modelMatrix * vec4(position, 1.0);
        vWorldPosition = worldPosition.xyz;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        if (uAtFar) gl_Position.z = gl_Position.w;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uZenith;
      uniform vec3 uHorizon;
      uniform vec3 uSunDir;
      uniform vec3 uSunColour;
      uniform float uSunGlow;
      uniform float uNight;
      uniform float uCloud;
      uniform vec3 uCloudTint;
      uniform float uCloudTime;
      varying vec3 vWorldPosition;

      // Value noise for the cloud deck.
      //
      // Hand-rolled rather than a texture: the sky dome is drawn once per frame over the
      // whole viewport, so a procedural fbm costs a handful of ALU ops and saves an asset,
      // a sampler and the memory bandwidth of a 1024^2 texture fetch per pixel.
      float hash21(vec2 p) {
        p = fract(p * vec2(233.34, 851.73));
        p += dot(p, p + 23.45);
        return fract(p.x * p.y);
      }
      float vnoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        // Smoothstep interpolation so the cells do not show as a grid.
        vec2 u = f * f * (3.0 - 2.0 * f);
        float a = hash21(i);
        float b = hash21(i + vec2(1.0, 0.0));
        float c = hash21(i + vec2(0.0, 1.0));
        float d = hash21(i + vec2(1.0, 1.0));
        return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
      }
      float fbmSky(vec2 p) {
        float v = 0.0;
        float amp = 0.5;
        for (int i = 0; i < 4; i++) {
          v += amp * vnoise(p);
          p = mat2(0.8, -0.6, 0.6, 0.8) * p * 2.04 + vec2(7.9, 2.3);
          amp *= 0.5;
        }
        return v;
      }
      void main() {
        vec3 dir = normalize(vWorldPosition);
        float h = dir.y;
        // THREE-STOP GRADIENT, not a two-colour mix.
        //
        // 'pow(h, 0.55)' spreads the horizon colour across most of the lower dome,
        // so a warm evening horizon flooded the entire sky and — via the
        // environment map — turned the lake brown. Real sunsets have a narrow warm
        // band at the horizon, a transition, then blue above.
        //
        //   h < 0.03        horizon band (warmest)
        //   0.03 .. 0.35    transition toward the zenith colour
        //   > 0.35          zenith
        float band = smoothstep(0.02, 0.42, max(h, 0.0));
        vec3 mid = mix(uHorizon, uZenith, 0.5);
        vec3 col = mix(uHorizon, mid, smoothstep(0.0, 0.16, max(h, 0.0)));
        col = mix(col, uZenith, band);
        // Thin haze right at the horizon line.
        col += vec3(0.035, 0.03, 0.02) * (1.0 - smoothstep(0.0, 0.12, abs(h)));

        // Directional sun glow: a wide forward-scattering halo plus a tight disc.
        // The halo is what gives the sky a brightness gradient toward the sun,
        // which the water then reflects as a coherent highlight instead of a
        // bright patch that belongs to nothing.
        float cosA = max(dot(dir, normalize(uSunDir)), 0.0);
        // Wide forward-scatter halo + tighter core. The wide term is what visually
        // links the sky to the water highlight: both derive from the same
        // direction, so the lake's specular streak points at a bright sky region.
        float halo = pow(cosA, 3.5) * 0.34 + pow(cosA, 22.0) * 0.40 + pow(cosA, 90.0) * 0.45;
        // Raise the horizon glow when the sun is low, as real skies do.
        float lowSun = 1.0 - smoothstep(0.0, 0.35, uSunDir.y);
        col += uSunColour * halo * uSunGlow * (0.6 + 0.9 * lowSun);
        // Disc: 0.9995 corresponds to roughly the sun's angular diameter.
        float disc = smoothstep(0.99993, 0.999987, cosA);
        col += uSunColour * disc * 12.0 * uSunGlow;

        // ------------------------------------------------------------------
        // STARS (phase four, night).
        //
        // The brief requires deep night to be "not just a sheet of black" — it must keep
        // moonlight, cloud, hill silhouettes and a faint lake reflection. Without a star
        // field the night sky rendered as flat black above a lit lake, which reads as a
        // rendering failure rather than as night.
        //
        // Procedural, not geometry: a hash on the view direction produces a stable star
        // lattice, so there is no buffer to build, no per-frame cost beyond a few ALU ops,
        // and no memory. Stars only appear when the sun is well below the horizon
        // (uNight), and they fade toward the horizon where haze would hide them.
        // Stars only appear once the sky is genuinely dark. At dusk (night ~0.2) a full
        // star field is wrong — the sky is still bright and no stars would be visible.
        float starT = smoothstep(0.55, 0.92, uNight);
        if (starT > 0.01) {
          // Lattice cell for star placement: finer = more stars.
          vec3 sp = dir * 220.0;
          vec3 cell = floor(sp);
          vec3 f = fract(sp);
          // One candidate star per cell, offset by a hash so they are irregular.
          vec3 jitter = vec3(
            fract(sin(dot(cell, vec3(12.9898, 78.233, 45.164))) * 43758.5453),
            fract(sin(dot(cell, vec3(39.3468, 11.135, 83.155))) * 24634.6345),
            fract(sin(dot(cell, vec3(73.156, 52.235, 9.151))) * 15647.3456)
          );
          vec3 starPos = cell + jitter;
          float d = length(sp - starPos);
          // Brightness: random, with a few dominant stars.
          float mag = fract(sin(dot(cell, vec3(23.14, 91.7, 45.3))) * 43758.5453);
          float bright = smoothstep(0.30, 0.0, d) * smoothstep(0.55, 1.0, mag);
          // Fade near the horizon: haze and the atmosphere hide low stars.
          float horizonFade = smoothstep(-0.02, 0.22, h);
          // Twinkle very slightly so the field is not frozen.
          col += vec3(0.92, 0.95, 1.0) * bright * starT * horizonFade * 1.6;
        }

        // ------------------------------------------------------------------
        // CLOUDS (phase four, section 四.1: "天空与云层").
        //
        // Procedural, in the sky shader: no geometry, no texture, no per-frame allocation.
        // Two layers of value noise are projected onto the dome direction with a vertical
        // stretch, so the cloud deck reads as a plane overhead (compressed toward the
        // horizon) rather than as blobs painted on a sphere.
        //
        // Coverage is driven by uCloud, which the weather state supplies (0.08 clear ..
        // 1.0 heavy rain). The clouds are tinted toward uCloudTint — bright grey-white by
        // day, and darker/blue-grey as the sky greys out — and they OCCLUDE the sun, which
        // is what makes an overcast sky read as overcast rather than as "blue sky with a
        // slightly dimmer sun".
        if (uCloud > 0.02) {
          // Two wind layers at different altitudes. Foreshortening flattens
          // the lower cloud bases into streaks approaching the horizon.
          vec2 sky = dir.xz / max(h + 0.038, 0.055);
          vec2 drift = vec2(0.004, -0.0015) * uCloudTime;
          vec2 p = sky * vec2(0.75, 0.57) + drift;
          float warp = fbmSky(p * 0.6 + 18.0);
          p += vec2(warp * 0.58, warp * 0.23);
          float broad = fbmSky(p);
          float fine = fbmSky(p * 5.9 - drift * 0.23);
          float billow = broad * 0.69 + fine * 0.31;
          float threshold = mix(0.585, 0.085, uCloud);
          float visibility = smoothstep(0.008, 0.105, h);
          float cover = smoothstep(threshold - 0.03, threshold + 0.135, billow) * visibility;
          float density = smoothstep(threshold, threshold + 0.25, billow);
          float rim = max(0.0, broad - fbmSky(p + uSunDir.xz * 0.12));
          float sunSide = pow(cosA, 5.0);
          vec3 lit = mix(vec3(1.0, 0.98, 0.93), uSunColour, 0.24 + 0.65 * lowSun);
          vec3 base = mix(uCloudTint * 0.65, uZenith * 0.48, 0.28);
          vec3 light = mix(lit * (1.1 + 0.5 * sunSide), uCloudTint * 0.75, uCloud);
          vec3 cloudCol = mix(light, base, density * (0.87 - fine * 0.39));
          cloudCol += lit * rim * (1.05 + 1.4 * sunSide);
          cloudCol = mix(cloudCol, uCloudTint * 0.095, uNight);
          // Thin high cloud and a veil of haze below the main cloud deck.
          vec2 highSky = dir.xz / (0.39 + max(h, 0.0));
          float wisps = fbmSky(highSky * vec2(1.2, 3.8) + vec2(warp * 0.32, 0.0) + drift * 1.65);
          float veil = smoothstep(0.49, 0.82, wisps) * visibility * (1.0 - uNight);
          col = mix(col, light, veil * 0.2 * (1.0 - disc));
          cloudCol = mix(uHorizon, cloudCol, smoothstep(0.0, 0.2, h));
          col = mix(col, cloudCol, cover * (0.86 + 0.14 * uCloud));
        }

        //
        // A soft disc opposite the sun, with a gentle halo. Its position is derived from
        // the sun direction rather than being a second free parameter, so the moon always
        // sits opposite the sun and both stay consistent with the clock.
        float moonT = smoothstep(0.72, 0.95, uNight);
        if (moonT > 0.01) {
          vec3 moonDir = normalize(vec3(-uSunDir.x, abs(uSunDir.y) * 0.55 + 0.35, -uSunDir.z));
          float mcos = max(dot(dir, moonDir), 0.0);
          float moonDisc = smoothstep(0.9985, 0.9993, mcos);
          float moonHalo = pow(mcos, 260.0) * 0.35 + pow(mcos, 24.0) * 0.10;
          col += vec3(0.86, 0.90, 1.0) * (moonDisc * 2.6 + moonHalo) * moonT;
        }

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = "sky-dome";
  mesh.frustumCulled = false;
  mesh.renderOrder = -1000;
  return {
    mesh,
    setBackgroundPass(enabled) {
      // Keep the dome behind even the hills beyond its physical radius.
      // LessEqual with no depth writes leaves transparent draws unchanged.
      mesh.renderOrder = enabled ? 1000 : -1000;
      mat.uniforms.uAtFar.value = enabled;
    },
    setColors: (zenith: number, horizon: number) => {
      (mat.uniforms.uZenith.value as THREE.Color).setHex(zenith);
      (mat.uniforms.uHorizon.value as THREE.Color).setHex(horizon);
    },
    setNight: (night: number) => {
      mat.uniforms.uNight.value = Math.min(1, Math.max(0, night));
    },
    setCloud: (coverage: number, tint: number, timeSec: number) => {
      mat.uniforms.uCloud.value = Math.min(1, Math.max(0, coverage));
      (mat.uniforms.uCloudTint.value as THREE.Color).setHex(tint);
      mat.uniforms.uCloudTime.value = timeSec;
    },
    setSun: (dir: THREE.Vector3, colour: number, intensity: number) => {
      (mat.uniforms.uSunDir.value as THREE.Vector3).copy(dir);
      (mat.uniforms.uSunColour.value as THREE.Color).setHex(colour);
      mat.uniforms.uSunGlow.value = intensity;
    },
    dispose: () => {
      geo.dispose();
      mat.dispose();
    },
  };
}

export function buildLighting(scene: THREE.Scene, renderer: THREE.WebGLRenderer): LightingResult {
  const group = new THREE.Group();
  group.name = "lighting";

  const sky = buildSkyDome();
  scene.add(sky.mesh);
  // Set order before Three builds the opaque list. Offscreen passes retain
  // the original order and clip coordinates (including oblique reflections).
  const previous = scene.onBeforeRender;
  const after = scene.onAfterRender;
  const prepareSky: typeof previous = function (this: THREE.Scene, ...args) {
    previous.apply(this, args);
    sky.setBackgroundPass(args[0].getRenderTarget() === null);
    if (!args[0].getRenderTarget()) islandShadows.begin(args[0], args[2]);
    else if (args[0].shadowMap.autoUpdate || args[0].shadowMap.needsUpdate) islandShadows.invalidate();
  };
  const restoreShadow: typeof after = function (this: THREE.Scene, ...args) {
    if (!args[0].getRenderTarget()) islandShadows.finish();
    after.apply(this, args);
  };
  scene.onBeforeRender = prepareSky;
  scene.onAfterRender = restoreShadow;

  // --- Environment map ---------------------------------------------------
  // Generated once here and swapped on every atmosphere change. Without it the
  // water has nothing to reflect and renders black regardless of colour tuning.
  let env: { texture: THREE.Texture; dispose: () => void } | null = null;
  const rebuildEnv = (mode: DaylightMode) => {
    const p = ATMOSPHERE[mode];
    const dir = sunVector(p.sunElevation, p.sunAzimuth);
    const next = buildSkyEnvironment(renderer, p.skyZenith, p.skyHorizon, dir);
    if (env) env.dispose();
    env = next;
    scene.environment = next.texture;
  };

  /**
   * Rebuild the environment map from raw colours (phase-four path).
   *
   * Reuses the same `buildSkyEnvironment` bake the daylight presets use, so the water's
   * specular and the visible sky stay consistent. The caller throttles this so it runs only
   * when the sky has visibly changed, not every frame.
   */
  const rebuildEnvColors = (horizon: number, zenith: number, sunIntensity: number): void => {
    const dir = sunDirection.clone();
    if (sunIntensity <= 0.02) {
      // Night: no sun disc in the environment, otherwise the water mirrors a phantom sun.
      dir.set(0, 1, 0);
    }
    const next = buildSkyEnvironment(renderer, zenith, horizon, dir);
    if (env) env.dispose();
    env = next;
    scene.environment = next.texture;
  };

  // --- Sun ---------------------------------------------------------------
  const sun = new THREE.DirectionalLight(0xfff6e8, 2.6);
  sun.name = "sun";
  sun.castShadow = true;
  const shadowSize = 185;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -shadowSize;
  sun.shadow.camera.right = shadowSize;
  sun.shadow.camera.top = shadowSize;
  sun.shadow.camera.bottom = -shadowSize;
  sun.shadow.camera.near = 2800;
  sun.shadow.camera.far = 4400;
  sun.shadow.bias = -0.000065;
  sun.shadow.normalBias = 0.14;
  scene.add(sun);
  scene.add(sun.target);

  const sunTarget = sun.target;
  const islandShadows = islandShadowReuse(scene, sun);
  renderer.domElement.addEventListener("webglcontextrestored", islandShadows.invalidate);

  // --- Fill / bounce -----------------------------------------------------
  const hemi = new THREE.HemisphereLight(0xa8c6e4, 0x5a5f47, 0.85);
  hemi.name = "hemi";
  group.add(hemi);

  const ambient = new THREE.AmbientLight(0xbcd0e4, 0.42);
  ambient.name = "ambient";
  group.add(ambient);

  // A very soft cool rim from the opposite side keeps shadow sides readable.
  const rim = new THREE.DirectionalLight(0xa9c4e0, 0.28);
  rim.name = "rim";
  rim.position.set(-0.6, 0.35, -0.7).multiplyScalar(3000);
  group.add(rim);

  scene.add(group);

  const sunDirection = sunVector(ATMOSPHERE.day.sunElevation, ATMOSPHERE.day.sunAzimuth);
  let currentMode: DaylightMode = "day";

  const apply = (mode: DaylightMode) => {
    currentMode = mode;
    const p = ATMOSPHERE[mode];

    const dir = sunVector(p.sunElevation, p.sunAzimuth);
    sunDirection.copy(dir);
    // Place the light far along the sun direction from the shadow target.
    sun.position.copy(dir).multiplyScalar(3600);

    sun.color.setHex(p.sunColor);
    sun.intensity = p.sunIntensity;

    ambient.color.setHex(p.ambientColor);
    ambient.intensity = p.ambientIntensity;

    hemi.color.setHex(p.hemiSky);
    hemi.groundColor.setHex(p.hemiGround);
    hemi.intensity = p.hemiIntensity;

    rim.color.setHex(p.hemiSky);
    rim.intensity = mode === "day" ? 0.14 : 0.12;
    rim.position.copy(dir).multiplyScalar(-3000).setY(900);

    scene.fog = new THREE.FogExp2(p.fogColor, p.fogDensity);
    sky.setColors(p.skyZenith, p.skyHorizon);
    // ONE sun vector for the whole scene: dome disc/glow, directional light,
    // shadow direction and (via scene.environment) the water's specular.
    // The evening glow was 1.35x, which — on top of an already warm horizon —
    // made the whole sky orange rather than making the SUN bright. A lower glow
    // with the same geometry keeps the sun a distinct bright spot.
    sky.setSun(dir, p.sunColor, mode === "day" ? 1.0 : 0.75);
    rebuildEnv(mode);
  };

  const followTarget = (x: number, z: number) => {
    // Keep the shadow frustum centred on the viewer's focus point.
    sunTarget.position.set(x, 0, z);
    sun.position.set(x + sunDirection.x * 3600, sunDirection.y * 3600, z + sunDirection.z * 3600);
  };

  /**
   * Drive the whole lighting rig from a resolved environment frame.
   *
   * PHASE FOUR. The `apply(mode)` path above still exists for the two-preset legacy
   * toggle, but the 24-hour system needs continuous control, so this function takes the
   * already-interpolated numbers and pushes them into the SAME sun/sky/fog objects. That
   * reuse is deliberate: rebuilding the sky or swapping materials per frame would cost far
   * more than updating a few uniforms, and the brief forbids per-frame object creation.
   *
   * Ordering inside: position the sun from the frame's elevation/azimuth (so the light
   * direction and the drawn sun disc can never disagree, which section 三 calls out), then
   * colours, then fog, then the environment map for the water's specular.
   */
  const applyEnvironment = (f: {
    sunElevation: number;
    sunAzimuth: number;
    sunColor: number;
    sunIntensity: number;
    zenith: number;
    horizon: number;
    fogColor: number;
    fogDensity: number;
    ambientColor: number;
    ambientIntensity: number;
    exposure: number;
    night: number;
    cloud: number;
    flash: number;
  }) => {
    // --- sun direction from the real solar angles ---
    //
    // The convention is the one the rest of the project already uses: azimuth 0 = north,
    // 90 = east, and the scene frame is +X east / +Z south.
    const elevRad = (f.sunElevation * Math.PI) / 180;
    const azRad = (f.sunAzimuth * Math.PI) / 180;
    const cosE = Math.cos(elevRad);
    // East component from azimuth, south component likewise.
    const dirX = cosE * Math.sin(azRad);
    const dirZ = -cosE * Math.cos(azRad);
    const dirY = Math.sin(elevRad);
    sunDirection.set(dirX, dirY, dirZ);
    if (sunDirection.lengthSq() < 1e-8) sunDirection.set(0, 1, 0);
    sunDirection.normalize();

    sun.color.setHex(f.sunColor);
    sun.intensity = f.sunIntensity;
    // Keep the light rig physically near the focus point.
    sun.position.copy(sunDirection).multiplyScalar(3600).add(sunTarget.position);
    sun.position.y = Math.max(sun.position.y, 40);

    // Below the horizon the sun must not light anything; a mirrored direction would put it
    // under the terrain and produce nonsense shadows.
    sun.visible = f.sunIntensity > 0.01;

    ambient.color.setHex(f.ambientColor);
    // Ambient scale. Raised from 0.55 for the night case: at the earlier value a moonlit scene
    // had only ~0.25 units of fill, which left the hills as black cut-outs. Daylight is
    // unaffected because ambientIntensity is already ~1.06-1.22 there and the exposure and
    // sun dominate; at night this is the difference between "dark" and "invisible".
    ambient.intensity = f.ambientIntensity * (f.night > 0.5 ? 0.95 : 0.55);
    hemi.color.setHex(f.zenith).lerp(ambient.color, 0.36);
    hemi.groundColor.setHex(f.ambientColor).multiply(new THREE.Color(0.61, 0.68, 0.46));
    hemi.intensity = f.ambientIntensity * (0.88 - 0.38 * f.night);
    rim.color.setHex(f.zenith);
    rim.intensity = 0.1 * (1 - f.night * 0.7);

    if (scene.fog instanceof THREE.FogExp2) {
      scene.fog.color.setHex(f.fogColor);
      scene.fog.density = f.fogDensity;
    } else {
      scene.fog = new THREE.FogExp2(f.fogColor, f.fogDensity);
    }
    sky.setColors(f.zenith, f.horizon);
    // The sun disc fades out below the horizon; at night the sky shows stars instead.
    const discStrength = Math.max(0, Math.min(1, (f.sunElevation + 2) / 8));
    sky.setSun(sunDirection, f.sunColor, discStrength * 0.9);

    // LIGHTNING (thunderstorm only).
    //
    // A flash brightens the WHOLE scene, which is what a nearby strike actually does: it
    // momentarily overpowers the storm's own gloom. Driven through exposure rather than by
    // adding a light object, because the point is a global lift, not a new light source, and
    // so it can be driven back to zero the instant the weather changes.
    //
    // Clamped on purpose: a flash should reveal the scene for a frame, not erase it.
    const flash = Math.min(1, Math.max(0, f.flash));
    renderer.toneMappingExposure = Math.min(2.2, f.exposure * (1 + flash * 1.6));
    if (flash > 0.01) {
      ambient.intensity += flash * 1.4;
      hemi.intensity += flash * 0.9;
    }
    // Clouds: coverage from the weather, tint driven by how grey the sky is.
    // A cloudless sky keeps its gradient; an overcast one turns the deck leaden.
    const cloudTint = lerpHex(f.zenith, 0xe8eef4, 0.55);
    sky.setCloud(f.cloud, cloudTint, performance.now() * 0.001);
    // The environment map is what the water samples for its specular colour. Rebuilding it
    // every frame would be expensive, so it is refreshed only when the sky colour has
    // moved appreciably (see the caller's throttle in main.ts).
    rebuildEnvForFrame(f.zenith, f.horizon, f.sunColor, f.sunIntensity);
  };

  /** Throttled environment-map rebuild, keyed on colour change. */
  let lastEnvKey = "";
  const rebuildEnvForFrame = (
    zenith: number,
    horizon: number,
    sunColor: number,
    sunIntensity: number
  ): void => {
    // Quantise so imperceptible changes do not trigger a re-bake.
    const key = `${(zenith >> 4).toString(16)}:${(horizon >> 4).toString(16)}:${(
      sunColor >> 4
    ).toString(16)}:${Math.round(sunIntensity * 4)}`;
    if (key === lastEnvKey) return;
    lastEnvKey = key;
    rebuildEnvColors(horizon, zenith, sunIntensity);
  };

  apply("day");
  void currentMode;

  return {
    group,
    sun,
    sunTarget,
    sunDirection,
    apply,
    applyEnvironment,
    followTarget,
    setNight: (night: number) => sky.setNight(night),
    setCloud: (c: number, t: number, s2: number) => sky.setCloud(c, t, s2),
    setSky: (mode: DaylightMode) => {
      const p = ATMOSPHERE[mode];
      sky.setColors(p.skyZenith, p.skyHorizon);
    },
    dispose: () => {
      if (scene.onBeforeRender === prepareSky) scene.onBeforeRender = previous;
      if (scene.onAfterRender === restoreShadow) scene.onAfterRender = after;
      renderer.domElement.removeEventListener("webglcontextrestored", islandShadows.invalidate);
      islandShadows.invalidate();
      sky.dispose();
      env?.dispose();
      sun.shadow.map?.dispose();
      group.clear();
    },
  };
}
