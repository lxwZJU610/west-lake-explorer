/**
 * Tessendorf FFT water simulation, adapted for a shallow inland lake.
 *
 * ORIGIN
 * ------
 * Ported from Ultra-Water (MIT, https://github.com/Humpalumps/Ultra-Water) by Humpalumps.
 * The FFT pipeline, the JONSWAP spectrum, the Stockham IFFT stages and the foaml-from-Jacobian
 * logic are that project's work. What changed here is the SCALE and the sea state: the
 * original targets open ocean (600 m primary cascade, 9 m/s wind, 120 km fetch), while West
 * Lake is 6.4 km² of water averaging 2.27 m deep.
 *
 * WHY THE SCALE MATTERS
 * ---------------------
 * Deep-water wave growth is governed by fetch. West Lake's longest uninterrupted fetch is
 * about 3 km east-west, versus 120 km in the open sea — a factor of 40. Using the SMB
 * (Sverdrup–Munk–Bretschneider) relations for a fully developed sea at that fetch:
 *
 *     wind  3.0 m/s -> H 0.09 m, T 4.0 s, L 24 m
 *     wind  6.5 m/s -> H 0.24 m, T 2.8 s, L 12.6 m
 *     wind  8.0 m/s -> H 0.30 m, T 2.6 s, L 10.4 m
 *
 * So a windy day on West Lake produces ripples of a few centimetres to about 30 cm with
 * wavelengths of 8-25 m — nothing like the multi-metre swell the original targets. Feeding
 * the ocean cascade lengths into this lake would give waves that are physically impossible
 * there and would look absurd against the 2.8 km shoreline.
 *
 * CASCADES
 * --------
 * The original uses [600, 85, 12, 2.1] m. Scaling by 30/600 = 0.05 gives
 * [30, 4.25, 0.6, 0.105] m, which brackets the measured lake wavelengths, and the cascade
 * boundaries stay at the same ratios so each band hands its short-wave tail to the next.
 *
 * Output per cascade (RGBA16F, mipmapped, repeat), identical to the original:
 *   displacement = (λDx, Dy, λDz, turbulence)
 *   slope        = (sx, sz, sx², sz²)
 */

import * as THREE from "three";
import { FullscreenQuad, rawPass } from "./fullscreen";

export const N = 256;
const LOG_N = 8;

/**
 * Cascade wavelengths in metres, tuned for West Lake rather than the open ocean.
 * The last entry is the gravity-capillary detail layer.
 */
export const CASCADE_LENGTHS = [30, 4.25, 0.6, 0.105];

const G = 9.81;
/** Surface tension / density (m³/s²): ω² = g·k + (σ/ρ)·k³ */
const SIGMA_RHO = 7.4e-5;
/** ω is quantised to multiples of 2π/LOOP and wraps at LOOP, so fp32 phase never drifts. */
const LOOP = 300;

const COMMON = /* glsl */ `
precision highp float;
precision highp int;
#define N ${N}
#define PI 3.14159265359
#define G ${G.toFixed(2)}
#define ST ${SIGMA_RHO.toExponential()}
vec2 cmul(vec2 a, vec2 b) { return vec2(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x); }
float omega(float k) { return sqrt(G * k + ST * k * k * k); }
`;

const INIT_FRAG = COMMON + /* glsl */ `
uniform vec4 uSpecA[2]; // scale, angle, spreadBlend, swell
uniform vec4 uSpecB[2]; // alpha, peakOmega, gamma, shortWavesFade
uniform vec4 uLength;
uniform vec4 uCut;      // c0 hi, c1 hi, c2 hi, -
uniform float uCapFade; // short-wave fade for the capillary cascade
uniform uint uSeed;
out vec4 outColor;

uvec2 pcg2d(uvec2 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * 1664525u; v.y += v.x * 1664525u;
  v ^= v >> 16u;
  v.x += v.y * 1664525u; v.y += v.x * 1664525u;
  v ^= v >> 16u;
  return v;
}

vec2 gauss(ivec2 id, int c) {
  uvec2 h = pcg2d(uvec2(id) + uvec2(uint(c) * 7919u, uint(c) * 104729u) + uSeed);
  float u1 = (float(h.x) + 1.0) / 4294967296.0;
  float u2 = float(h.y) / 4294967296.0;
  float r = sqrt(-2.0 * log(u1));
  return r * vec2(cos(2.0 * PI * u2), sin(2.0 * PI * u2));
}

float jonswap(float w, vec4 a, vec4 b) {
  float wp = b.y;
  float sigma = w <= wp ? 0.07 : 0.09;
  float r = exp(-(w - wp) * (w - wp) / (2.0 * sigma * sigma * wp * wp));
  float iw = 1.0 / w;
  float q = wp * iw;
  return a.x * b.x * G * G * iw * iw * iw * iw * iw * exp(-1.25 * q * q * q * q) * pow(b.z, r);
}

float normalisation(float s) {
  float s2 = s * s, s3 = s2 * s, s4 = s3 * s;
  if (s < 5.0) return -0.000564 * s4 + 0.00776 * s3 - 0.044 * s2 + 0.192 * s + 0.163;
  return -4.80e-08 * s4 + 1.07e-05 * s3 - 9.53e-04 * s2 + 5.90e-02 * s + 3.93e-01;
}

float directional(float theta, float w, vec4 a, vec4 b) {
  float x = w / b.y;
  float s = x > 1.0 ? 9.77 * pow(x, -2.5) : 6.97 * pow(x, 5.0);
  s += 16.0 * tanh(min(x, 20.0)) * a.w * a.w;
  float t = theta - a.y;
  float cosine2s = normalisation(s) * pow(abs(cos(0.5 * t)), 2.0 * s);
  return mix(2.0 / PI * cos(t) * cos(t), cosine2s, a.z);
}

vec2 h0(ivec2 id, int c) {
  float L = uLength[c];
  float dk = 2.0 * PI / L;
  vec2 k = vec2(id - N / 2) * dk;
  float kl = length(k);
  float lo = c == 0 ? 1e-4 : uCut[c - 1];
  float hi = c == 3 ? 1e4 : uCut[c];
  if (kl < lo || kl > hi) return vec2(0.0);
  float w = omega(kl);
  float dwdk = (G + 3.0 * ST * kl * kl) / (2.0 * w);
  float theta = atan(k.y, k.x);
  float S = 0.0;
  for (int i = 0; i < 2; i++) {
    if (uSpecA[i].x <= 0.0) continue;
    float fade = c == 3 ? uCapFade : uSpecB[i].w;
    S += jonswap(w, uSpecA[i], uSpecB[i]) * directional(theta, w, uSpecA[i], uSpecB[i])
       * exp(-fade * fade * kl * kl);
  }
  return gauss(id, c) * sqrt(2.0 * S * dwdk / kl * dk * dk);
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  int c = p.y / N;
  ivec2 id = ivec2(p.x, p.y - c * N);
  vec2 a = h0(id, c);
  vec2 b = h0((N - id) % N, c);
  outColor = vec4(a, b.x, -b.y);
}`;

const EVOLVE_FRAG = COMMON + /* glsl */ `
uniform highp sampler2D uH0;
uniform vec4 uLength;
uniform float uTime;
layout(location = 0) out vec4 out0;
layout(location = 1) out vec4 out1;

vec2 pack2(vec2 a, vec2 b) { return vec2(a.x - b.y, a.y + b.x); }

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  int c = p.y / N;
  vec2 k = vec2(ivec2(p.x, p.y - c * N) - N / 2) * (2.0 * PI / uLength[c]);
  float kl = length(k);
  float ik = kl > 1e-6 ? 1.0 / kl : 0.0;
  const float W0 = 2.0 * PI / ${LOOP.toFixed(1)};
  float ph = 2.0 * PI * fract(floor(omega(kl) / W0) * (uTime / ${LOOP.toFixed(1)}));
  vec2 e = vec2(cos(ph), sin(ph));
  vec4 h0 = texelFetch(uH0, p, 0);
  vec2 h = cmul(h0.xy, e) + cmul(h0.zw, vec2(e.x, -e.y));
  vec2 ih = vec2(-h.y, h.x);

  vec2 dx = ih * k.x * ik, dz = ih * k.y * ik;
  vec2 dxdx = -h * k.x * k.x * ik, dzdz = -h * k.y * k.y * ik, dxdz = -h * k.x * k.y * ik;
  vec2 dydx = ih * k.x, dydz = ih * k.y;

  out0 = vec4(pack2(dx, dz), pack2(h, dxdz));
  out1 = vec4(pack2(dydx, dydz), pack2(dxdx, dzdz));
}`;

const FFT_FRAG = COMMON + /* glsl */ `
uniform highp sampler2D uIn0;
uniform highp sampler2D uIn1;
uniform int uSub;
uniform int uVertical;
layout(location = 0) out vec4 out0;
layout(location = 1) out vec4 out1;

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  int i = uVertical == 1 ? p.y % N : p.x;
  int hs = uSub >> 1;
  int e = (i / uSub) * hs + (i & (hs - 1));
  ivec2 pe, po;
  if (uVertical == 1) { int base = p.y - i; pe = ivec2(p.x, base + e); po = ivec2(p.x, base + e + N / 2); }
  else { pe = ivec2(e, p.y); po = ivec2(e + N / 2, p.y); }
  float a = 2.0 * PI * float(i & (uSub - 1)) / float(uSub);
  vec2 tw = vec2(cos(a), sin(a));
  vec4 e0 = texelFetch(uIn0, pe, 0), o0 = texelFetch(uIn0, po, 0);
  vec4 e1 = texelFetch(uIn1, pe, 0), o1 = texelFetch(uIn1, po, 0);
  out0 = vec4(e0.xy + cmul(tw, o0.xy), e0.zw + cmul(tw, o0.zw));
  out1 = vec4(e1.xy + cmul(tw, o1.xy), e1.zw + cmul(tw, o1.zw));
}`;

const ASSEMBLE_FRAG = COMMON + /* glsl */ `
uniform highp sampler2D uIn0;
uniform highp sampler2D uIn1;
uniform sampler2D uPrev;
uniform int uCascade;
uniform float uLambda;
uniform float uDt;
uniform float uFoamRecovery;
layout(location = 0) out vec4 outDisp;
layout(location = 1) out vec4 outSlope;

void main() {
  ivec2 id = ivec2(gl_FragCoord.xy);
  ivec2 p = id + ivec2(0, uCascade * N);
  float s = ((id.x + id.y) & 1) == 0 ? 1.0 : -1.0;
  vec4 a = texelFetch(uIn0, p, 0) * s;
  vec4 b = texelFetch(uIn1, p, 0) * s;
  float dxx = uLambda * b.z, dzz = uLambda * b.w, dxz = uLambda * a.w;
  float jac = (1.0 + dxx) * (1.0 + dzz) - dxz * dxz;
  vec2 slope = b.xy / max(vec2(1.0 + dxx, 1.0 + dzz), vec2(0.2));
  float prev = texelFetch(uPrev, id, 0).w;
  float turb = min(jac, prev + uDt * uFoamRecovery / max(jac, 0.5));
  outDisp = vec4(uLambda * a.x, a.z, uLambda * a.y, turb);
  outSlope = vec4(slope, slope * slope);
}`;

function jonswapParams(windSpeed: number, fetchKm: number) {
  const fetch = fetchKm * 1000;
  return {
    alpha: 0.076 * Math.pow((G * fetch) / (windSpeed * windSpeed), -0.22),
    peakOmega: 22 * Math.pow((windSpeed * fetch) / (G * G), -0.33),
  };
}

export interface LakeWaveParams {
  /** Wind speed in m/s. West Lake is typically 0-8; 6.5 is a brisk day. */
  windSpeed: number;
  /** Wind direction in degrees. */
  windDirection: number;
  /**
   * Fetch in km. West Lake's longest open-water run is about 3 km, which is what caps the
   * achievable wave height regardless of wind speed.
   */
  fetchKm: number;
  spreadBlend: number;
  windSwell: number;
  gamma: number;
  shortWavesFade: number;
  capillaryFade: number;
  waveScale: number;
  swellScale: number;
  swellWindSpeed: number;
  swellDirection: number;
  swellFetchKm: number;
  swellSwell: number;
  choppiness: number;
  foamRecovery: number;
  timeScale: number;
}

/**
 * Defaults sized for a breezy day on West Lake.
 *
 * windSpeed 6.5 m/s with a 3 km fetch gives roughly 0.24 m waves at 12.6 m wavelength, which
 * is what the lake actually looks like when the wind gets up. `waveScale` below 1 tames the
 * FFT a little further because a closed basin never develops a fully-developed sea.
 */
export const defaultLakeWaveParams = (): LakeWaveParams => ({
  // 6.5 m/s over a 3 km fetch -> ~0.24 m waves, which is a brisk day on West Lake.
  windSpeed: 6.5,
  windDirection: 20,
  fetchKm: 3,
  // Directional spread matters more here than in the ocean.
  //
  // At 0.85 the spectrum is nearly unidirectional, and a closed basin does not build a
  // single travelling train — the first render showed regular parallel bands, which reads
  // as striped fabric rather than water. A lake is crossed by short, confused chop from two
  // or three directions because the wind bends around the hills. Lowering the blend and
  // giving the swell a different heading produces that interference.
  spreadBlend: 0.55,
  windSwell: 0.35,
  gamma: 3.3,
  shortWavesFade: 0.04,
  capillaryFade: 0.08,
  // 0.75 -> 0.55: the physical wave height for this wind is ~0.24 m, but at 0.75 the
  // rendered crests read as ocean swell against a 3 km lake. 0.55 keeps them in the
  // centimetre range where lake chop actually lives.
  waveScale: 0.55,
  // Two trains at different angles is what breaks the banding.
  swellScale: 0.6,
  swellWindSpeed: 4.5,
  swellDirection: 68,
  swellFetchKm: 2.2,
  swellSwell: 1,
  choppiness: 0.5,
  foamRecovery: 0.7,
  timeScale: 1,
});

export class LakeSim {
  readonly params: LakeWaveParams;
  time = 0;
  private dirty = true;
  private parity = 0;

  private readonly h0RT: THREE.WebGLRenderTarget;
  private readonly ping: THREE.WebGLRenderTarget;
  private readonly pong: THREE.WebGLRenderTarget;
  private readonly out: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget][];

  private readonly initMat: THREE.RawShaderMaterial;
  private readonly evolveMat: THREE.RawShaderMaterial;
  private readonly fftMat: THREE.RawShaderMaterial;
  private readonly assembleMat: THREE.RawShaderMaterial;
  private readonly quad: FullscreenQuad;

  readonly lengths = CASCADE_LENGTHS;
  readonly displacement: THREE.Texture[] = [];
  readonly slope: THREE.Texture[] = [];

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    params: LakeWaveParams = defaultLakeWaveParams()
  ) {
    this.params = params;

    const fft = {
      type: THREE.FloatType,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthBuffer: false,
      generateMipmaps: false,
    } as const;
    const H = N * CASCADE_LENGTHS.length;
    this.h0RT = new THREE.WebGLRenderTarget(N, H, fft);
    const half = { ...fft, type: THREE.HalfFloatType, count: 2 } as const;
    this.ping = new THREE.WebGLRenderTarget(N, H, half);
    this.pong = new THREE.WebGLRenderTarget(N, H, half);

    const outOpts = {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearMipmapLinearFilter,
      magFilter: THREE.LinearFilter,
      wrapS: THREE.RepeatWrapping,
      wrapT: THREE.RepeatWrapping,
      generateMipmaps: true,
      anisotropy: renderer.capabilities.getMaxAnisotropy(),
      depthBuffer: false,
      count: 2,
    } as const;
    this.out = CASCADE_LENGTHS.map(() => [
      new THREE.WebGLRenderTarget(N, N, outOpts),
      new THREE.WebGLRenderTarget(N, N, outOpts),
    ]);

    // Turbulence starts at 1 = "no foam".
    const prevClear = renderer.getClearColor(new THREE.Color());
    const prevAlpha = renderer.getClearAlpha();
    renderer.setClearColor(0x000000, 1);
    for (const pair of this.out) {
      for (const rt of pair) {
        renderer.setRenderTarget(rt);
        renderer.clear(true, false, false);
      }
    }
    renderer.setClearColor(prevClear, prevAlpha);
    renderer.setRenderTarget(null);

    const lengths = new THREE.Vector4(...CASCADE_LENGTHS);
    this.initMat = rawPass(INIT_FRAG, {
      uSpecA: { value: [new THREE.Vector4(), new THREE.Vector4()] },
      uSpecB: { value: [new THREE.Vector4(), new THREE.Vector4()] },
      uLength: { value: lengths },
      // Each cascade owns [cut[c-1], cut[c]); the cut sits at 6 fundamentals of the next.
      uCut: {
        value: new THREE.Vector4(
          ...CASCADE_LENGTHS.slice(1).map((L) => (2 * Math.PI / L) * 6),
          0
        ),
      },
      uCapFade: { value: 0 },
      uSeed: { value: 1337 },
    });
    this.evolveMat = rawPass(EVOLVE_FRAG, {
      uH0: { value: this.h0RT.texture },
      uLength: { value: lengths },
      uTime: { value: 0 },
    });
    this.fftMat = rawPass(FFT_FRAG, {
      uIn0: { value: null },
      uIn1: { value: null },
      uSub: { value: 2 },
      uVertical: { value: 0 },
    });
    this.assembleMat = rawPass(ASSEMBLE_FRAG, {
      uIn0: { value: null },
      uIn1: { value: null },
      uPrev: { value: null },
      uCascade: { value: 0 },
      uLambda: { value: 1 },
      uDt: { value: 0 },
      uFoamRecovery: { value: 0.45 },
    });
    this.quad = new FullscreenQuad(this.initMat);

    this.displacement = this.out.map((p) => p[0].textures[0]);
    this.slope = this.out.map((p) => p[0].textures[1]);
  }

  /** Mark the spectrum as needing a rebuild (after a wind change). */
  markDirty(): void {
    this.dirty = true;
  }

  private updateSpectrum(): void {
    const p = this.params;
    const u = this.initMat.uniforms;
    const wind = jonswapParams(p.windSpeed, p.fetchKm);
    const swell = jonswapParams(p.swellWindSpeed, p.swellFetchKm);
    const rad = THREE.MathUtils.degToRad;
    u.uSpecA.value[0].set(p.waveScale, rad(p.windDirection), p.spreadBlend, p.windSwell);
    u.uSpecB.value[0].set(wind.alpha, wind.peakOmega, p.gamma, p.shortWavesFade);
    u.uSpecA.value[1].set(p.swellScale * p.waveScale, rad(p.swellDirection), 1, p.swellSwell);
    u.uSpecB.value[1].set(swell.alpha, swell.peakOmega, p.gamma, p.shortWavesFade);
    u.uCapFade.value = p.capillaryFade;
    this.quad.material = this.initMat;
    this.quad.render(this.renderer, this.h0RT);
    this.dirty = false;
  }

  update(dt: number): void {
    const p = this.params;
    if (this.dirty) this.updateSpectrum();
    dt *= p.timeScale;
    this.time = (this.time + dt) % LOOP;
    const r = this.renderer;
    const q = this.quad;

    this.evolveMat.uniforms.uTime.value = this.time;
    q.material = this.evolveMat;
    q.render(r, this.ping);

    let src = this.ping;
    let dst = this.pong;
    const fu = this.fftMat.uniforms;
    q.material = this.fftMat;
    for (let dir = 0; dir < 2; dir++) {
      fu.uVertical.value = dir;
      for (let s = 1; s <= LOG_N; s++) {
        fu.uSub.value = 1 << s;
        fu.uIn0.value = src.textures[0];
        fu.uIn1.value = src.textures[1];
        q.render(r, dst);
        const t = src;
        src = dst;
        dst = t;
      }
    }

    const au = this.assembleMat.uniforms;
    au.uIn0.value = src.textures[0];
    au.uIn1.value = src.textures[1];
    au.uLambda.value = p.choppiness;
    au.uDt.value = dt;
    au.uFoamRecovery.value = p.foamRecovery;
    q.material = this.assembleMat;
    const next = this.parity ^ 1;
    for (let c = 0; c < this.out.length; c++) {
      au.uCascade.value = c;
      au.uPrev.value = this.out[c][this.parity].textures[0];
      q.render(r, this.out[c][next]);
      this.displacement[c] = this.out[c][next].textures[0];
      this.slope[c] = this.out[c][next].textures[1];
    }
    this.parity = next;

    // RESTORE THE DEFAULT RENDER TARGET.
    //
    // All the passes above leave the last MRT target bound. Those targets have `count: 2`,
    // i.e. two draw buffers. If the next draw (the scene) happens while that framebuffer is
    // still bound, every shader that writes only one output fails the draw-buffer check and
    // the whole frame is discarded:
    //
    //   GL_INVALID_OPERATION: glDrawArraysInstanced:
    //   Active draw buffers with missing fragment shader outputs.
    //
    // That is exactly what blacked the screen out on the first integration attempt. Setting
    // the target back to null (the canvas) restores a single draw buffer.
    r.setRenderTarget(null);
  }

  dispose(): void {
    this.h0RT.dispose();
    this.ping.dispose();
    this.pong.dispose();
    for (const pair of this.out) {
      pair[0].dispose();
      pair[1].dispose();
    }
    this.initMat.dispose();
    this.evolveMat.dispose();
    this.fftMat.dispose();
    this.assembleMat.dispose();
  }
}
