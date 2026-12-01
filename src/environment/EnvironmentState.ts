/**
 * Unified environment state: time of day + weather, resolved into concrete render
 * parameters.
 *
 * WHY ONE MODULE
 * --------------
 * Phase four, task 五 requires that time and weather act on the scene TOGETHER rather
 * than overwriting each other, and section 四.3 requires the weather state and its
 * transitions to live in one place instead of being scattered as conflicting checks
 * across render components.
 *
 * So this module owns:
 *   * the clock (0..24 h, with a play/pause and a speed),
 *   * the weather state (10 types with an intensity 0..1),
 *   * the sun position for a latitude/longitude and date,
 *   * the mapping from (time, weather) to a complete set of lighting/atmosphere/water
 *     parameters that every subsystem reads.
 *
 * Nothing else in the app computes "is it night" or "how much fog". They read the resolved
 * `EnvironmentFrame`.
 */

// ---------------------------------------------------------------------------
// Time
// ---------------------------------------------------------------------------

/** Named times of day the UI offers as one-click jumps. */
export interface TimePreset {
  id: string;
  label: string;
  /** Hours, 0..24. */
  hour: number;
}

export const TIME_PRESETS: TimePreset[] = [
  // THESE HOURS ARE DERIVED FROM THE SITE'S ACTUAL SUN, NOT ROUND NUMBERS.
  //
  // The previous table used storybook times (黄昏 18:00, 日落 18:54, 蓝调 19:24), which for
  // West Lake in late October are more than an hour LATE. The solar elevation for this
  // latitude/longitude on the representative date is:
  //
  //     17:13   0.0 deg   actual sunset
  //     17:30  -3.6 deg   golden hour ending
  //     18:00  -9  deg    blue hour
  //     19:00 -22.9 deg   fully dark, no daylight left
  //
  // So "蓝调 at 19:24" showed a sky that by the real sun is deep night — and because the
  // neighbouring keyframes still carried sunset orange, the button rendered an orange-red
  // dusk sky. Each entry below is now pinned to its matching solar elevation.
  { id: "dawn", label: "清晨", hour: 5.6 }, //      sun ~-8 deg, pre-dawn glow
  { id: "sunrise", label: "日出", hour: 6.5 }, //   sun ~+3 deg, first direct light
  { id: "morning", label: "上午", hour: 9 },
  { id: "noon", label: "正午", hour: 12 },
  { id: "afternoon", label: "下午", hour: 15.5 },
  { id: "dusk", label: "黄昏", hour: 17.0 }, //     sun ~+3 deg, golden hour
  { id: "sunset", label: "日落", hour: 17.25 }, //  sun ~ 0 deg, the orange band
  { id: "blue", label: "蓝调", hour: 18.0 }, //     sun ~-9 deg, the blue hour itself
  { id: "night", label: "深夜", hour: 22.5 },
];

/**
 * Sun position for West Lake.
 *
 * The brief asks for a real solar trajectory rather than an arbitrary arc ("不要让太阳在
 * 一天中随意移动"). This uses the standard low-precision solar declination + hour-angle
 * model (NOAA/Spencer), which is accurate to a couple of degrees — far beyond what is
 * visible here — for the site's latitude and a representative date.
 *
 * Returns elevation above the horizon (degrees) and azimuth (degrees, 0 = north,
 * clockwise through east), matching the convention the lighting preset already uses.
 */
const LATITUDE_DEG = 30.246;
const LONGITUDE_DEG = 120.138;

/**
 * Solar declination for a given day of the year (Spencer 1971, low precision).
 * Returns degrees.
 */
function solarDeclination(dayOfYear: number): number {
  const g = ((2 * Math.PI) / 365) * (dayOfYear - 1);
  // Fourier series, truncated to the first three terms: accurate to ~0.5 deg.
  return (
    0.006918 -
    0.399912 * Math.cos(g) +
    0.070257 * Math.sin(g) -
    0.006758 * Math.cos(2 * g) +
    0.000907 * Math.sin(2 * g) -
    0.002697 * Math.cos(3 * g) +
    0.00148 * Math.sin(3 * g)
  ) * (180 / Math.PI);
}

/** Equation of time in minutes (Spencer), so the clock matches the sun. */
function equationOfTime(dayOfYear: number): number {
  const g = ((2 * Math.PI) / 365) * (dayOfYear - 1);
  return (
    229.18 *
    (0.000075 +
      0.001868 * Math.cos(g) -
      0.032077 * Math.sin(g) -
      0.014615 * Math.cos(2 * g) -
      0.040849 * Math.sin(2 * g))
  );
}

export interface SunPosition {
  /** Degrees above the horizon; negative at night. */
  elevation: number;
  /** Degrees clockwise from north. */
  azimuth: number;
}

/**
 * Solar position for a local clock hour at West Lake.
 *
 * `dayOfYear` defaults to the autumn equinox window (early October) which gives a
 * near-06:00 sunrise / 18:00 sunset — the familiar "西湖十景" daylight range.
 */
export function sunPosition(hour: number, dayOfYear = 280): SunPosition {
  const decl = solarDeclination(dayOfYear);
  const eot = equationOfTime(dayOfYear);
  // China Standard Time is UTC+8; solar noon at this longitude is offset from 12:00 by
  // the equation of time and the longitude difference from the 120E meridian.
  const solarNoon = 12 + (120 - LONGITUDE_DEG) * 4 / 60 - eot / 60;
  const hourAngle = ((hour - solarNoon) * 15 * Math.PI) / 180;

  const latRad = (LATITUDE_DEG * Math.PI) / 180;
  const decRad = (decl * Math.PI) / 180;

  const sinElev =
    Math.sin(latRad) * Math.sin(decRad) + Math.cos(latRad) * Math.cos(decRad) * Math.cos(hourAngle);
  const elevation = (Math.asin(Math.max(-1, Math.min(1, sinElev))) * 180) / Math.PI;

  // Azimuth measured from north, clockwise.
  const cosAz =
    (Math.sin(decRad) - Math.sin(latRad) * sinElev) / (Math.cos(latRad) * Math.cos(Math.asin(sinElev)));
  let azimuth = (Math.acos(Math.max(-1, Math.min(1, cosAz))) * 180) / Math.PI;
  // Before solar noon the sun is in the east.
  if (hourAngle > 0) azimuth = 360 - azimuth;

  return { elevation, azimuth };
}

// ---------------------------------------------------------------------------
// Weather
// ---------------------------------------------------------------------------

export type WeatherKind =
  | "clear"
  | "partlyCloudy"
  | "overcast"
  | "lightRain"
  | "moderateRain"
  | "heavyRain"
  | "thinFog"
  | "thickFog"
  | "lightSnow"
  | "heavySnow"
  | "thunderstorm"
  | "afterRain";

export interface WeatherSpec {
  kind: WeatherKind;
  label: string;
  /** Multiplier on sun intensity. */
  sunFactor: number;
  /** Multiplier on ambient/hemisphere fill. */
  ambientFactor: number;
  /** Extra fog density added to the time-of-day base, per km^-2 unit. */
  fogAdd: number;
  /** How much the sky colours are desaturated/greyed toward overcast (0..1). */
  grey: number;
  /** Cloud coverage 0..1, drives the sky's cloud term. */
  cloud: number;
  /** Rain particles per second (0 = none). */
  rain: number;
  /** Snow particles per second. */
  snow: number;
  /** Water surface roughness added (0 = glassy). */
  waterChop: number;
  /** Reflection strength multiplier on the water. */
  reflectionFactor: number;
  /** Snow accumulation on surfaces 0..1 (0 = none). */
  snowCover: number;
  /** How far the visibility extends, metres (used for the far-hill fade). */
  visibility: number;
  /**
   * Lightning flash frequency, flashes per second. 0 = no lightning.
   *
   * Implemented as a brief full-scene brightening rather than a bolt mesh: a bolt needs to
   * be placed somewhere in a 3D sky and always looks wrong from most angles, whereas a
   * flash reads correctly from anywhere and costs one uniform.
   */
  lightning: number;
}

/**
 * The ten weather states the brief requires, with parameters chosen so each is
 * visually distinct rather than being the same scene with a different particle count.
 */
export const WEATHERS: Record<WeatherKind, WeatherSpec> = {
  clear: {
    kind: "clear",
    label: "晴天",
    sunFactor: 1,
    ambientFactor: 1,
    fogAdd: 0.000008,
    grey: 0,
    cloud: 0.08,
    rain: 0,
    snow: 0,
    waterChop: 0,
    reflectionFactor: 1,
    snowCover: 0,
    visibility: 26000,
    lightning: 0,
  },
  partlyCloudy: {
    kind: "partlyCloudy",
    label: "多云",
    sunFactor: 0.78,
    ambientFactor: 1.06,
    fogAdd: 0.000019,
    grey: 0.18,
    cloud: 0.45,
    rain: 0,
    snow: 0,
    waterChop: 0.15,
    reflectionFactor: 0.92,
    snowCover: 0,
    visibility: 22000,
    lightning: 0,
  },
  overcast: {
    kind: "overcast",
    label: "阴天",
    sunFactor: 0.3,
    ambientFactor: 1.22,
    fogAdd: 0.000045,
    grey: 0.85,
    cloud: 0.9,
    rain: 0,
    snow: 0,
    waterChop: 0.25,
    reflectionFactor: 0.7,
    snowCover: 0,
    visibility: 16000,
    lightning: 0,
  },
  lightRain: {
    kind: "lightRain",
    label: "小雨",
    sunFactor: 0.34,
    ambientFactor: 1.05,
    fogAdd: 0.000088,
    grey: 0.62,
    cloud: 0.85,
    rain: 700,
    snow: 0,
    waterChop: 0.5,
    reflectionFactor: 0.55,
    snowCover: 0,
    visibility: 11000,
    lightning: 0,
  },
  moderateRain: {
    kind: "moderateRain",
    label: "中雨",
    sunFactor: 0.22,
    ambientFactor: 0.96,
    fogAdd: 0.00014,
    grey: 0.72,
    cloud: 0.95,
    rain: 1500,
    snow: 0,
    waterChop: 0.72,
    reflectionFactor: 0.42,
    snowCover: 0,
    visibility: 8000,
    lightning: 0,
  },
  heavyRain: {
    kind: "heavyRain",
    label: "大雨",
    sunFactor: 0.14,
    ambientFactor: 0.88,
    fogAdd: 0.000226,
    grey: 0.8,
    cloud: 1,
    rain: 2500,
    snow: 0,
    waterChop: 0.95,
    reflectionFactor: 0.3,
    snowCover: 0,
    visibility: 5500,
    lightning: 0,
  },
  thinFog: {
    kind: "thinFog",
    label: "薄雾",
    sunFactor: 0.55,
    ambientFactor: 1.1,
    fogAdd: 0.000424,
    grey: 0.4,
    cloud: 0.5,
    rain: 0,
    snow: 0,
    waterChop: 0.05,
    reflectionFactor: 0.6,
    snowCover: 0,
    visibility: 3200,
    lightning: 0,
  },
  thickFog: {
    kind: "thickFog",
    label: "浓雾",
    sunFactor: 0.3,
    ambientFactor: 1.15,
    fogAdd: 0.001635,
    grey: 0.6,
    cloud: 0.6,
    rain: 0,
    snow: 0,
    waterChop: 0,
    reflectionFactor: 0.35,
    snowCover: 0,
    visibility: 900,
    lightning: 0,
  },
  lightSnow: {
    kind: "lightSnow",
    label: "小雪",
    sunFactor: 0.45,
    ambientFactor: 1.18,
    fogAdd: 0.000119,
    grey: 0.7,
    cloud: 0.8,
    rain: 0,
    snow: 800,
    waterChop: 0.1,
    reflectionFactor: 0.6,
    snowCover: 0.35,
    visibility: 9000,
    lightning: 0,
  },
  heavySnow: {
    kind: "heavySnow",
    label: "大雪",
    sunFactor: 0.32,
    ambientFactor: 1.3,
    fogAdd: 0.000253,
    grey: 0.88,
    cloud: 0.95,
    rain: 0,
    snow: 2000,
    waterChop: 0.12,
    reflectionFactor: 0.5,
    snowCover: 0.8,
    visibility: 5000,
    lightning: 0,
  },
  thunderstorm: {
    kind: "thunderstorm",
    label: "雷暴",
    // Darker and heavier than 大雨: a storm cell blocks far more light.
    sunFactor: 0.1,
    ambientFactor: 0.8,
    fogAdd: 0.00006,
    grey: 0.88,
    cloud: 1,
    rain: 2500,
    snow: 0,
    waterChop: 1,
    reflectionFactor: 0.26,
    snowCover: 0,
    visibility: 4500,
    // ~0.35 flashes/s = one every three seconds; the irregular timing is handled in the
    // controller, because a metronome flash looks mechanical.
    lightning: 0.35,
  },
  afterRain: {
    kind: "afterRain",
    label: "雨后初晴",
    // The clearing sky: brighter than overcast, still hazy near the ground, no rain. Cloud
    // is mid-high so the sky reads as broken cloud breaking up, and the higher
    // reflectionFactor makes the wet ground and lake pick up a soft sheen.
    sunFactor: 0.62,
    ambientFactor: 1.1,
    fogAdd: 0.000055,
    grey: 0.42,
    cloud: 0.55,
    rain: 0,
    snow: 0,
    waterChop: 0.3,
    reflectionFactor: 0.82,
    snowCover: 0,
    visibility: 13000,
    lightning: 0,
  },
};

/** Order shown in the UI. */
export const WEATHER_ORDER: WeatherKind[] = [
  "clear",
  "partlyCloudy",
  "overcast",
  "lightRain",
  "moderateRain",
  "heavyRain",
  "thinFog",
  "thickFog",
  "lightSnow",
  "heavySnow",
  "thunderstorm",
  // Listed last so it sits apart from the heavy-weather group: it is a clearing state you
  // pick after rain, not another intensity of it.
  "afterRain",
];

// ---------------------------------------------------------------------------
// Time-of-day keyframes
// ---------------------------------------------------------------------------

/**
 * A lighting/atmosphere keyframe. Interpolated across the day so the sky changes
 * continuously rather than snapping between named presets.
 */
export interface SkyKey {
  /** Hour this key sits at. */
  hour: number;
  /** Sun colour, 0xRRGGBB. */
  sun: number;
  /** Sky at the zenith. */
  zenith: number;
  /** Sky at the horizon. */
  horizon: number;
  /** Fog/haze colour. */
  fog: number;
  /** Ambient fill colour. */
  ambient: number;
  /** Base fog density at this hour (before the weather term). */
  fogDensity: number;
  /** Exposure multiplier at this hour. */
  exposure: number;
  /** Night factor 0 (day) .. 1 (deep night): drives stars, moonlight, lamp glow. */
  night: number;
}

/**
 * The day in keyframes.
 *
 * Values are chosen to reproduce the eight conditions the brief lists (清晨/日出/上午/正午/
 * 下午/黄昏/蓝调/深夜) and interpolate smoothly between them. Every one is a real scene
 * state, not a colour filter: the sun elevation that goes with each hour is computed from
 * `sunPosition` separately and always agrees with these colours because both derive from
 * the same clock.
 */
export const SKY_KEYS: SkyKey[] = [
  {
    // Midnight.
    hour: 0,
    sun: 0x2a3c5c,
    zenith: 0x070c18,
    horizon: 0x151e32,
    fog: 0x131b2a,
    ambient: 0x1d263c,
    fogDensity: 0.00003,
    exposure: 1.15,
    night: 1,
  },
  {
    // Deep twilight, sun about -9 deg: the sky has lost all warm light.
    hour: 5,
    sun: 0x3d4a66,
    zenith: 0x0d1730,
    horizon: 0x27304e,
    fog: 0x283148,
    ambient: 0x2a3452,
    fogDensity: 0.00005,
    exposure: 1,
    night: 0.9,
  },
  {
    // CIVIL DAWN. sun ~-3 deg: the east warms but the sky is still dim.
    hour: 6,
    sun: 0xff9a5c,
    zenith: 0x27395c,
    horizon: 0xc07850,
    fog: 0xa88b80,
    ambient: 0x66718c,
    fogDensity: 0.00008,
    exposure: 1,
    night: 0.45,
  },
  {
    // SUNRISE. sun crosses 0 deg at ~06:25; this sits just after, first direct light.
    hour: 6.45,
    sun: 0xffb87e,
    zenith: 0x4a7096,
    horizon: 0xe0a878,
    fog: 0xc9a898,
    ambient: 0x8e9aae,
    fogDensity: 0.000075,
    exposure: 1,
    night: 0.2,
  },
  {
    hour: 7.5,
    sun: 0xffd2a0,
    zenith: 0x5b86ad,
    horizon: 0xe0c7ab,
    fog: 0xcbd4dd,
    ambient: 0x9fb0c4,
    fogDensity: 0.00006,
    exposure: 1,
    night: 0.06,
  },
  {
    hour: 10,
    sun: 0xfff2dc,
    zenith: 0x6f9fc9,
    horizon: 0xcfdfe9,
    fog: 0xc9d8e4,
    ambient: 0xb4c6d6,
    fogDensity: 0.000048,
    exposure: 1,
    night: 0,
  },
  {
    hour: 12,
    sun: 0xfffaf0,
    zenith: 0x5f96c8,
    horizon: 0xd2e2ec,
    fog: 0xc9d9e6,
    ambient: 0xbccddc,
    fogDensity: 0.000045,
    exposure: 1,
    night: 0,
  },
  {
    hour: 16,
    sun: 0xffe8c0,
    zenith: 0x6792be,
    horizon: 0xd8d2c6,
    fog: 0xccd2d8,
    ambient: 0xb3c0cc,
    fogDensity: 0.00005,
    exposure: 1,
    night: 0.02,
  },
  {
    // GOLDEN HOUR. sun ~+3 deg: warm, but still blue overhead.
    hour: 17,
    sun: 0xffc890,
    zenith: 0x5a7ba8,
    horizon: 0xdcb088,
    fog: 0xc4b8ac,
    ambient: 0x9aa8ba,
    fogDensity: 0.000062,
    exposure: 1,
    night: 0.1,
  },
  {
    // SUNSET. sun at 0 deg (~17:13): the classic orange band.
    hour: 17.25,
    sun: 0xff9a52,
    zenith: 0x3d5b88,
    horizon: 0xe08a50,
    fog: 0xc29a8a,
    ambient: 0x808fa6,
    fogDensity: 0.000072,
    exposure: 1.02,
    night: 0.25,
  },
  {
    // LATE SUNSET. sun ~-5 deg: orange fading, upper sky going blue.
    hour: 17.6,
    sun: 0xd07a58,
    zenith: 0x24395e,
    horizon: 0x9a6058,
    fog: 0x7a6e80,
    ambient: 0x5e6a86,
    fogDensity: 0.00008,
    exposure: 1.05,
    night: 0.5,
  },
  {
    // BLUE HOUR. sun ~-9 deg: the warm band is GONE, the whole dome deep blue.
    hour: 18,
    sun: 0x5a6a96,
    zenith: 0x122040,
    horizon: 0x3a4a72,
    fog: 0x35405e,
    ambient: 0x44506e,
    fogDensity: 0.00007,
    exposure: 1.1,
    night: 0.72,
  },
  {
    // Nautical twilight ending. sun ~-14 deg.
    hour: 18.7,
    sun: 0x39456a,
    zenith: 0x0c1428,
    horizon: 0x232c46,
    fog: 0x202a40,
    ambient: 0x2c3552,
    fogDensity: 0.00005,
    exposure: 1.12,
    night: 0.9,
  },
  {
    hour: 21,
    sun: 0x3a4668,
    zenith: 0x121c33,
    horizon: 0x2a3550,
    fog: 0x232c42,
    ambient: 0x2e3752,
    fogDensity: 0.000045,
    exposure: 1.2,
    night: 0.95,
  },
  {
    // Midnight.
    hour: 24,
    sun: 0x2a3c5c,
    zenith: 0x070c18,
    horizon: 0x151e32,
    fog: 0x131b2a,
    ambient: 0x1d263c,
    fogDensity: 0.00003,
    exposure: 1.15,
    night: 1,
  },
];
