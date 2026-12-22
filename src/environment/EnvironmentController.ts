/**
 * Environment controller: the single source of truth for "what time is it, what is the
 * weather, and what should every subsystem look like right now".
 *
 * Phase four sections 三/四/五. The brief is explicit that weather must not be "a particle
 * animation played over an unchanged scene", and that time and weather must compose rather
 * than overwrite each other. Both requirements are met by resolving ONE `EnvironmentFrame`
 * from (hour, weather) and handing that to the lighting, water and precipitation systems.
 *
 * Everything here is cheap: a handful of lerps per frame, no allocations in the hot path,
 * and no geometry creation. Weather transitions ease over `TRANSITION_MS` so switching
 * states never snaps.
 */
import {
  SKY_KEYS,
  WEATHERS,
  WEATHER_ORDER,
  sunPosition,
  type SkyKey,
  type WeatherKind,
  type WeatherSpec,
} from "./EnvironmentState";

/** Fully resolved environment for one frame. */
export interface EnvironmentFrame {
  /** Clock hour 0..24. */
  hour: number;
  /** Sun elevation in degrees (negative at night). */
  sunElevation: number;
  /** Sun azimuth in degrees. */
  sunAzimuth: number;
  /** Sun light colour. */
  sunColor: number;
  /** Sun intensity multiplier (0 at night). */
  sunIntensity: number;
  /** Sky zenith colour. */
  zenith: number;
  /** Sky horizon colour. */
  horizon: number;
  /** Fog colour. */
  fogColor: number;
  /** Fog density. */
  fogDensity: number;
  /** Ambient/hemisphere colour. */
  ambientColor: number;
  /** Ambient intensity multiplier. */
  ambientIntensity: number;
  /** Tone-mapping exposure multiplier. */
  exposure: number;
  /** 0 = full day, 1 = deep night. */
  night: number;
  /** Cloud coverage 0..1. */
  cloud: number;
  /** Rain particles per second. */
  rain: number;
  /** Snow particles per second. */
  snow: number;
  /** Water surface chop (roughness add). */
  waterChop: number;
  /** Water reflection multiplier. */
  reflectionFactor: number;
  /** Snow cover on surfaces 0..1. */
  snowCover: number;
  /** Weather visibility, metres. */
  visibility: number;
  /** Current weather kind (for UI). */
  weather: WeatherKind;
  /** Effective weather intensity after easing, 0..1. */
  intensity: number;
  /**
   * Current lightning brightness 0..1, already time-decayed.
   *
   * This is a SCREEN-SPACE brightening rather than a bolt mesh. A bolt would have to be
   * placed somewhere in a 3D sky and looks wrong from every other angle; a flash reads
   * correctly from anywhere, costs one number, and is what a storm actually looks like from
   * inside it.
   */
  flash: number;
}

/** Transition duration for weather changes, ms. */
const TRANSITION_MS = 2600;

/** Interpolate two packed 0xRRGGBB colours in sRGB space. */
function lerpColor(a: number, b: number, t: number): number {
  const ar = (a >> 16) & 255;
  const ag = (a >> 8) & 255;
  const ab = a & 255;
  const br = (b >> 16) & 255;
  const bg = (b >> 8) & 255;
  const bb = b & 255;
  const r = Math.round(ar + (br - ar) * t);
  const g = Math.round(ag + (bg - ag) * t);
  const bl = Math.round(ab + (bb - ab) * t);
  return (r << 16) | (g << 8) | bl;
}

/** Interpolate the sky keyframe table for an arbitrary hour. */
function sampleSky(hour: number): SkyKey {
  const h = ((hour % 24) + 24) % 24;
  let i = 0;
  while (i < SKY_KEYS.length - 1 && SKY_KEYS[i + 1].hour <= h) i++;
  const a = SKY_KEYS[i];
  const b = SKY_KEYS[Math.min(SKY_KEYS.length - 1, i + 1)];
  const span = b.hour - a.hour;
  const t = span <= 1e-6 ? 0 : Math.min(1, Math.max(0, (h - a.hour) / span));
  return {
    hour: h,
    sun: lerpColor(a.sun, b.sun, t),
    zenith: lerpColor(a.zenith, b.zenith, t),
    horizon: lerpColor(a.horizon, b.horizon, t),
    fog: lerpColor(a.fog, b.fog, t),
    ambient: lerpColor(a.ambient, b.ambient, t),
    fogDensity: a.fogDensity + (b.fogDensity - a.fogDensity) * t,
    exposure: a.exposure + (b.exposure - a.exposure) * t,
    night: a.night + (b.night - a.night) * t,
  };
}

export class EnvironmentController {
  private hour = 9;
  private playing = false;
  /** Wall-clock seconds per in-game hour. 3 s/h means a day passes in ~72 s. */
  private secondsPerHour = 3;

  private weatherFrom: WeatherKind = "clear";
  private weatherTo: WeatherKind = "clear";
  private transitionElapsed = TRANSITION_MS;
  private intensity = 1;

  private autoWeather = false;
  private autoWeatherTimer = 0;

  private readonly frame: EnvironmentFrame = {
    hour: 9,
    sunElevation: 40,
    sunAzimuth: 120,
    sunColor: 0xffffff,
    sunIntensity: 1,
    zenith: 0x5f96c8,
    horizon: 0xd2e2ec,
    fogColor: 0xc9d9e6,
    fogDensity: 0.00005,
    ambientColor: 0xbccddc,
    ambientIntensity: 1,
    exposure: 1,
    night: 0,
    cloud: 0.1,
    rain: 0,
    snow: 0,
    waterChop: 0,
    reflectionFactor: 1,
    snowCover: 0,
    visibility: 26000,
    weather: "clear",
    intensity: 1,
    flash: 0,
  };

  setHour(hour: number): void {
    this.hour = ((hour % 24) + 24) % 24;
    this.recompute();
  }

  getHour(): number {
    return this.hour;
  }

  setPlaying(playing: boolean): void {
    this.playing = playing;
  }

  isPlaying(): boolean {
    return this.playing;
  }

  setSecondsPerHour(s: number): void {
    this.secondsPerHour = Math.max(0.05, s);
  }

  getSecondsPerHour(): number {
    return this.secondsPerHour;
  }

  /**
   * Request a weather state. The change eases over `TRANSITION_MS`, so the scene does not
   * flash between states (section 四.3: "不同天气之间的切换应当有合理的过渡").
   */
  setWeather(kind: WeatherKind): void {
    if (kind === this.weatherTo) return;
    // Start the transition from whatever the scene currently LOOKS like, which during an
    // unfinished transition is a blend, not the previous nominal state.
    this.weatherFrom = this.frame.weather;
    this.weatherTo = kind;
    this.transitionElapsed = 0;
    this.autoWeatherTimer = 0;
    // Arm the first strike a few seconds into a storm so it does not fire on the instant
    // the weather changes (which would look like a UI glitch rather than weather).
    if (WEATHERS[kind].lightning > 0) {
      this.nextFlashAt = 1.5 + Math.random() * 2.5;
      this.flashLevel = 0;
      this.flashAge = 0;
    }
  }

  getWeather(): WeatherKind {
    return this.weatherTo;
  }

  setWeatherIntensity(v: number): void {
    this.intensity = Math.min(1, Math.max(0, v));
  }

  getWeatherIntensity(): number {
    return this.intensity;
  }

  setAutoWeather(on: boolean): void {
    this.autoWeather = on;
    this.autoWeatherTimer = 0;
  }

  isAutoWeather(): boolean {
    return this.autoWeather;
  }

  /** Advance the clock and any running transition. */
  update(deltaMs: number): EnvironmentFrame {
    const dt = deltaMs / 1000;

    if (this.playing) {
      this.hour += dt / this.secondsPerHour;
      this.hour = ((this.hour % 24) + 24) % 24;
    }

    if (this.transitionElapsed < TRANSITION_MS) {
      this.transitionElapsed = Math.min(TRANSITION_MS, this.transitionElapsed + deltaMs);
    }

    if (this.autoWeather) {
      this.autoWeatherTimer += dt;
      // Change state every 45-90 s of wall clock, never "every few seconds" (the brief
      // explicitly calls random flicking worse than nothing).
      if (this.autoWeatherTimer > 60) {
        this.autoWeatherTimer = 0;
        const options = WEATHER_ORDER.filter((w) => w !== this.weatherTo);
        const next = options[Math.floor(Math.random() * options.length)];
        this.setWeather(next);
      }
    }

    this.updateLightning(dt);
    this.recompute();
    return this.frame;
  }

  /** Time of the next lightning strike, seconds of accumulated clock. */
  private nextFlashAt = 2 + Math.random() * 4;
  /** Decaying brightness of the current flash. */
  private flashLevel = 0;
  /** How long the current flash has been decaying. */
  private flashAge = 0;

  /**
   * Lightning.
   *
   * Two requirements from the brief: it must be part of the weather state rather than a
   * bolted-on effect, and it must not be a metronome. So the interval is randomised around
   * `1 / lightning` (plus jitter) and each strike is a fast attack with a slower tail — the
   * characteristic double-pulse of a real flash.
   */
  private updateLightning(dt: number): void {
    const spec = WEATHERS[this.weatherTo];
    const rate = spec.lightning;

    if (rate <= 0) {
      // No storm: just decay any flash still on screen.
      //
      // IMPORTANT: do NOT park `nextFlashAt` at a large number here. An earlier version
      // set it to 95 s whenever the weather was calm, so switching INTO a thunderstorm
      // started a 95-second countdown and no flash appeared for over a minute — the
      // feature looked broken. The countdown is re-armed when a storm begins (see
      // `setWeather`); while calm it is simply left alone.
      if (this.flashLevel > 0) {
        this.flashAge += dt;
        this.flashLevel = Math.max(0, this.flashLevel - dt * 3.5);
      }
      return;
    }

    // Countdown to the next strike. Jitter keeps the rhythm irregular.
    this.nextFlashAt -= dt;
    if (this.nextFlashAt <= 0) {
      // Two quick pulses (a bright one, a dimmer echo) rather than a single blink.
      this.flashLevel = 0.75 + Math.random() * 0.25;
      this.flashAge = 0;
      this.nextFlashAt = (1 / rate) * (0.45 + Math.random() * 1.3);
    }

    // Decay: fast at first, then a slightly slower tail.
    if (this.flashLevel > 0) {
      this.flashAge += dt;
      const a = this.flashAge;
      // A second, weaker pulse ~120 ms in gives the flash its characteristic stutter.
      if (a > 0.12 && a < 0.2 && this.flashLevel < 0.45) {
        this.flashLevel = Math.min(0.8, this.flashLevel + dt * 5.5);
      } else {
        this.flashLevel = Math.max(0, this.flashLevel - dt * (a < 0.1 ? 2.2 : 4.0));
      }
    }
  }

  /** Resolve the frame for the current (hour, weather transition) state. */
  private recompute(): void {
    const sky = sampleSky(this.hour);
    const t = Math.min(1, this.transitionElapsed / TRANSITION_MS);
    // Smoothstep so the transition has no visible start/end velocity.
    const e = t * t * (3 - 2 * t);

    const a = WEATHERS[this.weatherFrom];
    const b = WEATHERS[this.weatherTo];
    const mix = (key: keyof WeatherSpec): number => {
      const av = a[key] as number;
      const bv = b[key] as number;
      return av + (bv - av) * e;
    };

    const w: WeatherSpec = {
      ...b,
      sunFactor: mix("sunFactor"),
      ambientFactor: mix("ambientFactor"),
      fogAdd: mix("fogAdd"),
      grey: mix("grey"),
      cloud: mix("cloud"),
      rain: mix("rain"),
      snow: mix("snow"),
      waterChop: mix("waterChop"),
      reflectionFactor: mix("reflectionFactor"),
      snowCover: mix("snowCover"),
      visibility: mix("visibility"),
    };

    const sun = sunPosition(this.hour);

    // Sun intensity falls off with elevation and is zeroed below the horizon so night is
    // genuinely unlit by the sun rather than "dim daylight".
    const elevFactor = Math.max(0, Math.sin((Math.max(-6, sun.elevation) * Math.PI) / 180));
    // Weather greys the sky toward a flat overcast.
    const grey = w.grey;
    const sunColor = lerpColor(sky.sun, 0xffffff, grey * 0.5);

    this.frame.hour = this.hour;
    this.frame.sunElevation = sun.elevation;
    this.frame.sunAzimuth = sun.azimuth;
    this.frame.sunColor = sunColor;
    this.frame.sunIntensity = elevFactor * w.sunFactor * 3.1;
    // Night lifts the ambient a little so the scene is not a black hole: the brief requires
    // "不能只是一片黑色" and asks for moonlight.
    // Night fill: moonlight plus city glow. 0.18+0.12*n proved too dark from the elevated
    // panorama camera — the lake and hillsides vanished into a black field. Lifted to
    // 0.26+0.20*n, which keeps the scene legible while still reading as night.
    const nightAmbient = 0.34 + sky.night * 0.26;
    // Overcast/rain/snow must ACTUALLY grey the sky. At grey*0.55 the darkest weather
    // only reached a 34% blend toward grey, which left heavy snow under a saturated blue
    // sky — the single most obviously wrong combination in testing. 0.92 reaches a proper
    // leaden overcast while clear weather (grey = 0) is untouched.
    this.frame.zenith = lerpColor(sky.zenith, 0x9aa0a6, grey);
    this.frame.horizon = lerpColor(sky.horizon, 0xb2b6ba, grey);
    this.frame.fogColor = lerpColor(sky.fog, 0xa8b0b8, grey * 0.85);
    // Tighter visibility under weather: fog density rises with the weather term.
    // Aerial perspective between the lakeshore and the distant ridgelines.
    this.frame.fogDensity = sky.fogDensity * 2.7 + w.fogAdd;
    this.frame.ambientColor = lerpColor(sky.ambient, 0xa8b2bd, grey * 0.5);
    this.frame.ambientIntensity = w.ambientFactor * (sky.night > 0.5 ? nightAmbient : 1);
    this.frame.exposure = sky.exposure;
    this.frame.night = sky.night;
    this.frame.cloud = w.cloud;
    this.frame.rain = w.rain * this.intensity;
    this.frame.snow = w.snow * this.intensity;
    this.frame.waterChop = w.waterChop;
    this.frame.reflectionFactor = w.reflectionFactor;
    this.frame.snowCover = w.snowCover * this.intensity;
    this.frame.visibility = w.visibility;
    this.frame.weather = e < 0.5 ? this.weatherFrom : this.weatherTo;
    this.frame.intensity = this.intensity;
    // Lightning only reads at night or under a dark storm sky, so scale it by how dark the
    // scene already is — a flash on a bright afternoon would look like a rendering bug.
    this.frame.flash = this.flashLevel * (0.35 + sky.night * 0.65);
  }

  /** Read the latest frame without advancing. */
  current(): EnvironmentFrame {
    return this.frame;
  }
}
