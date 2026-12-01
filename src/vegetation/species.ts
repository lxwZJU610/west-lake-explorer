/**
 * Procedural species geometry.
 *
 * Hard rule for this file: every function must produce a SILHOUETTE that is
 * identifiable at 200–600 m, and that still holds up at 5–15 m in the hero
 * close-ups. Each species is built from a handful of primitives with
 * deliberately asymmetric proportions taken from the real tree:
 *
 *   柳树   leaning trunk, a spreading crown, and long drooping ribbon strands
 *          that hang most of the way to the ground — the single most
 *          recognisable shape on 苏堤 / 白堤.
 *   桃树   short trunk, wide flat crown, a pale blossom haze over spring green.
 *   松树   straight bare trunk for the lower third, then stacked horizontal
 *          foliage tiers (马尾松 umbrellas), topped by a young leader.
 *   阔叶   short bole, broad lumpy dome, roughly as wide as it is tall.
 *   灌木   low flattened clump of lobes with a few dark twigs, no trunk.
 *   芦苇   thin bent lash of three tapered faces — the 断桥荷塘 / bank accent.
 *   荷叶   cupped disc with a radial slit, so it lies flat on the water.
 *   荷花   teardrop bud on a short stalk, with a pale pink tip.
 *
 * TWO CHANNELS, NOT ONE
 * ---------------------
 * A tree is returned as a BARK channel and a CANOPY channel:
 *
 *   * canopy — alpha-tested leaf material (the leaf atlas cuts the gaps)
 *   * trunk  — opaque bark material, no alpha at all
 *
 * The earlier single-geometry design painted bark colour into the leaf
 * material's vertices, which meant the leaf atlas alpha-tested the trunk too.
 * Because the atlas only has leaves in the middle of the tile, most trunk
 * triangles sampled a transparent texel and were discarded — the "trunk is a
 * thin black line / the crown floats with no trunk" defect. Splitting the
 * channels makes the trunk unconditionally solid, and it is what makes the
 * crown visibly carry on a wooden structure.
 *
 * A third, merged `far` geometry (bark + canopy in one buffer, leaf material)
 * serves the mid/far LOD, where a separate trunk draw call is not worth it.
 *
 * Everything is expressed in local metres with the instance origin at the base
 * of the plant (y = 0) and +Y up, so one geometry serves every instance.
 */
import * as THREE from "three";
import {
  createMeshData,
  addBlob,
  addBranch,
  addLeafCards,
  addTrunk,
  addDisc,
  addLotusLeaf,
  addReed,
  addStrand,
  addGrassTuft,
  toGeometry,
  setTintHex,
  type MeshData,
} from "./geoBuilder";
import { makeRng } from "./placement";

// ---------------------------------------------------------------------------
// Palette
// ---------------------------------------------------------------------------

/** Leaf colours (sRGB hex). Baked into vertex colours; materials stay white. */
export const LEAF_COLOUR = {
  willow: 0x8fae5c,
  peach: 0x86a652,
  blossom: 0xe9c2c9,
  pine: 0x516d3d,
  broadleaf: 0x6b9250,
  shrub: 0x71905a,
  reed: 0x9aa55f,
  grass: 0x7f9c55,
} as const;

/** Bark colours (sRGB hex). */
const BARK = {
  willow: 0x756551,
  peach: 0x6d5a49,
  pine: 0x7a6047,
  broadleaf: 0x665340,
  twig: 0x4a3f33,
} as const;

/** Foliage geometry handed to the renderer, split by channel and LOD. */
export interface SpeciesGeometry {
  /** Leaf canopy, detailed LOD0 (alpha-tested foliage material). */
  canopy: THREE.BufferGeometry;
  /** Leaf canopy, cheap LOD1. */
  canopySimple: THREE.BufferGeometry;
  /** Bark, detailed LOD0 (opaque material, no alpha). */
  trunk: THREE.BufferGeometry;
  /** Bark, cheap LOD1. */
  trunkSimple: THREE.BufferGeometry;
  /** Bark + canopy merged, drawn with the leaf material as the mid LOD. */
  far: THREE.BufferGeometry;
  /**
   * Ultra-cheap billboard woodland card (2-6 quads) used ONLY by the skyline
   * forest tier. At 1.3 km+ a tree is a handful of pixels, where a crossed
   * leaf-cluster card of the right size reads exactly like a tree and costs
   * 6-10 triangles instead of 50 — which is what makes dense woodland
   * affordable.
   */
  woodland?: THREE.BufferGeometry;
  /** Metres, used for the sway weight and LOD bookkeeping. */
  height: number;
  /** Crown horizontal extent in metres, used for spacing checks. */
  radius: number;
}

/** Stable material-cache key so the library returns one shared material. */
export const foliageKey = (name: string, hex: number): string => `${name}-${hex.toString(16)}`;

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

/** Append one MeshData into another (arrays, not spreads: these get large). */
function append(target: MeshData, src: MeshData): void {
  for (let i = 0; i < src.positions.length; i++) target.positions.push(src.positions[i]);
  for (let i = 0; i < src.normals.length; i++) target.normals.push(src.normals[i]);
  for (let i = 0; i < src.colors.length; i++) target.colors.push(src.colors[i]);
  for (let i = 0; i < src.uvs.length; i++) target.uvs.push(src.uvs[i]);
  for (let i = 0; i < src.uvFlags.length; i++) target.uvFlags.push(src.uvFlags[i]);
}

function copyOf(src: MeshData): MeshData {
  const out = createMeshData();
  append(out, src);
  return out;
}

const finalise = (m: MeshData): THREE.BufferGeometry => toGeometry(m, true);

/** Start emitting bark-coloured triangles. */
function barkOn(species: keyof typeof BARK, brightness = 1): void {
  setTintHex(BARK[species], brightness);
}

/** Start emitting canopy-coloured triangles. */
function leafOn(hex: number, brightness = 1): void {
  setTintHex(hex, brightness);
}

/**
 * Crossed-card woodland geometry — the SKYLINE tier.
 *
 * At 1.3 km and beyond a tree is 5-15 pixels tall. A 50-triangle merged tree and
 * a crossed pair of leaf-cluster cards are indistinguishable at that size, but
 * the card costs 6-10 triangles, so the same budget buys 5-8x more trees. That
 * is the only way a wooded hillside stops reading as a scatter of black specks:
 * what the eye needs at this range is CANOPY COVERAGE, not per-tree detail.
 *
 * The cards use the leaf atlas across its full tile (including the ragged,
 * semi-transparent border), because that irregular alpha edge is exactly what
 * gives a billboard a leafy silhouette.
 */
function buildWoodlandCards(
  seed: number,
  cfg: {
    leafHex: number;
    crownRadius: number;
    crownHeight: number;
    trunkHeight: number;
    /** 2 = stacked cards for a conifer silhouette, 1 = a single broad crown. */
    tiers: 1 | 2;
  }
): THREE.BufferGeometry {
  const rng = makeRng(seed);
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const uvs: number[] = [];
  const leaf = new THREE.Color(cfg.leafHex);
  const bark = new THREE.Color(BARK.pine);

  const pushQuad = (
    c: [number, number, number][],
    n: [number, number, number],
    base: THREE.Color,
    uvC: [number, number][],
    shadeLo: number,
    shadeHi: number
  ): void => {
    const order = [0, 1, 2, 0, 2, 3];
    for (const k of order) {
      const p = c[k];
      positions.push(p[0], p[1], p[2]);
      normals.push(n[0], n[1], n[2]);
      const t = k === 2 || k === 3 ? 1 : 0;
      const shade = shadeLo + (shadeHi - shadeLo) * t;
      const h = Math.sin(p[0] * 12.989 + p[1] * 78.233 + p[2] * 37.719) * 43758.5453;
      const jitter = 0.9 + (h - Math.floor(h)) * 0.2;
      colors.push(base.r * shade * jitter, base.g * shade * jitter, base.b * shade * jitter);
      uvs.push(uvC[k][0], uvC[k][1]);
    }
  };

  /** Two vertical cards crossing at 90 degrees. */
  const crossedCards = (
    y0: number,
    y1: number,
    width: number,
    colour: THREE.Color,
    shadeLo: number,
    shadeHi: number,
    uvSpan: [number, number, number, number]
  ): void => {
    for (let plane = 0; plane < 2; plane++) {
      const a = plane * (Math.PI / 2) + rng() * 0.15;
      const dx = Math.cos(a);
      const dz = Math.sin(a);
      const hw = width / 2;
      const n: [number, number, number] = [-dz, 0, dx];
      pushQuad(
        [
          [-dx * hw, y0, -dz * hw],
          [dx * hw, y0, dz * hw],
          [dx * hw, y1, dz * hw],
          [-dx * hw, y1, -dz * hw],
        ],
        n,
        colour,
        [
          [uvSpan[0], uvSpan[2]],
          [uvSpan[1], uvSpan[2]],
          [uvSpan[1], uvSpan[3]],
          [uvSpan[0], uvSpan[3]],
        ],
        shadeLo,
        shadeHi
      );
    }
  };

  // --- trunk: one thin card, mapped to the dense part of the atlas ---------
  const trunkW = Math.max(0.32, cfg.crownRadius * 0.1);
  const trunkTop = cfg.trunkHeight * 0.95;
  pushQuad(
    [
      [-trunkW, -0.35, 0],
      [trunkW, -0.35, 0],
      [trunkW, trunkTop, 0],
      [-trunkW, trunkTop, 0],
    ],
    [0, 0, 1],
    bark,
    [
      [0.4, 0.35],
      [0.6, 0.35],
      [0.6, 0.65],
      [0.4, 0.65],
    ],
    0.85,
    1.05
  );

  // --- crown ---------------------------------------------------------------
  const R = cfg.crownRadius;
  const H = cfg.crownHeight;
  if (cfg.tiers === 2) {
    const base = cfg.trunkHeight * 0.7;
    crossedCards(base, base + H * 0.6, R * 2, leaf, 0.86, 1.02, [0, 1, 0.15, 0.85]);
    crossedCards(base + H * 0.34, base + H * 1.06, R * 1.2, leaf, 0.92, 1.08, [0, 1, 0.1, 0.9]);
  } else {
    const base = cfg.trunkHeight * 0.66;
    crossedCards(base, base + H, R * 2, leaf, 0.84, 1.05, [0, 1, 0.08, 0.92]);
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  g.computeBoundingSphere();
  g.computeBoundingBox();
  return g;
}


// ---------------------------------------------------------------------------
// 柳树 — weeping willow
// ---------------------------------------------------------------------------

export interface WillowParams {
  seed: number;
  /** 0 = tall lakeside willow, 1 = broad low causeway willow. */
  variant: 0 | 1;
  height: number;
}

/**
 * The willow is the only species whose trunk is baked *leaning*: trees along the
 * causeway banks grow out over the water, and the lean is what makes the row read
 * as 桃柳夹岸 rather than as a hedge.
 */
export function buildWillow(seed = 101, variant: 0 | 1 = 0): SpeciesGeometry {
  const rng = makeRng(seed);
  const broad = variant === 1;
  // Trunk lengthened: 3.3-5.3 m against a 2.2-3.1 m crown radius read as a mushroom on a
  // stub. A mature weeping willow carries its crown on a bole roughly twice its crown
  // radius, so 5.2-7.0 m here.
  const trunkH = (broad ? 5.2 : 6.0) + rng() * 1.0;
  // Crown radius reduced: at 3.6-4.2 m the canopies of the two causeway rows met over the
  // walkway and closed it completely (30 m causeway, rows at 8.25 and 12.6 m off centre,
  // crown diameter 7.2-10.5 m after instance scaling). A real weeping willow crowns at
  // roughly 2.5-3.5 m, which still closes over the bank but leaves the path open.
  const crownR = (broad ? 2.6 : 2.2) + rng() * 0.5;
  // Willow lean retuned: 0.9/0.55 rad (52/31 deg) was baked into the TRUNK geometry
  // for every instance identically, so a row of lakeside willows rendered as identical
  // slanted trunks (the V-shaped dead-branch look). Real willows lean gently; the
  // silhouette comes from the drooping foliage curtain.
  const lean = (broad ? 0.2 : 0.13) * (rng() < 0.5 ? -1 : 1);
  const crownX = Math.sin(lean) * trunkH;
  const barkShade = 0.92 + rng() * 0.16;

  // --- trunk channel ------------------------------------------------------
  const trunk = createMeshData();
  barkOn("willow", barkShade);
  // Root flare, then a trunk that tapers and follows the lean.
  addTrunk(trunk, {
    y0: -0.45,
    y1: trunkH,
    r0: 0.42,
    r1: 0.18,
    sides: 9,
    segments: 3,
    leanX: crownX,
    shade: 0.95,
  });
  // LIMB FRAME: A RADIATING SET OF BRANCHES, NOT ONE.
  //
  // A single limb left the trunk reading as a utility pole with a green ball on top: no
  // wooden transition between the bole and the crown, and from underneath you saw bare bark
  // all the way to the leaves. A real broadleaf forks into several main limbs that fan out
  // into the crown, and those limbs are most of what you see when standing under the tree.
  //
  // Five limbs at differing heights and azimuths, each stopping INSIDE the crown volume so
  // the leaf masses sit on them rather than floating above the bark.
  const limbCount = 5;
  for (let i = 0; i < limbCount; i++) {
    const a = (i / limbCount) * Math.PI * 2 + rng() * 0.7;
    const upFrac = 0.62 + rng() * 0.22;           // where on the bole it forks
    const reach = crownR * (0.52 + rng() * 0.26); // how far it spreads
    const rise = trunkH * (0.55 + rng() * 0.3);   // how far it climbs
    addBranch(trunk, {
      from: [crownX * upFrac, trunkH * upFrac, 0],
      to: [
        crownX + Math.cos(a) * reach,
        trunkH * upFrac + rise,
        Math.sin(a) * reach,
      ],
      r0: 0.13,
      r1: 0.045,
      sides: 5,
      shade: 0.90 + rng() * 0.08,
    });
    // One secondary twig off each limb, so the frame is not a clean star.
    if (i % 2 === 0) {
      addBranch(trunk, {
        from: [crownX + Math.cos(a) * reach * 0.55, trunkH * upFrac + rise * 0.6, Math.sin(a) * reach * 0.55],
        to: [
          crownX + Math.cos(a + 0.6) * reach * 0.95,
          trunkH * upFrac + rise * 1.05,
          Math.sin(a + 0.6) * reach * 0.95,
        ],
        r0: 0.06,
        r1: 0.022,
        sides: 4,
        shade: 0.88,
      });
    }
  }
  // --- canopy channel: crown + hanging curtain ---------------------------
  const canopy = createMeshData();
  // A dark interior mass so the gaps between leaf cards read as shade inside the
  // crown rather than as holes to the sky behind it.
  //
  // THIS IS WHAT READ AS "A FIELD OF IDENTICAL MUSHROOMS".
  //
  // It was radius = crownR * 0.5, segments 6, lumpiness 0.12 — a low-poly ellipsoid
  // occupying only the middle of the crown. Two consequences, both visible in the
  // 雷峰塔 mid view:
  //
  //   * at 6 segments the silhouette IS a faceted dome, so every tree of a species
  //     shared one recognisable "mushroom" shape;
  //   * at half the crown radius it filled too little of the crown, so the outline was
  //     carried almost entirely by leaf cards — and cards thin out badly at distance,
  //     which is why the hillside looked sparse and ragged instead of wooded.
  //
  // More segments give a rounder silhouette; more radius lets the solid mass carry the
  // outline so the cards only add edge detail. Cost is modest: 10 segments x 5 rings is
  // ~150 triangles against the ~700 a detailed tree already uses.
  // ---- CROWN MASS: SEVERAL CLUSTERS INSTEAD OF ONE BALL ----
  //
  // The crown used to be a SINGLE 10x5 smooth ellipsoid at 72% of the crown radius,
  // painted one flat green. From the 苏堤 deck that read as a plastic ball: there was one
  // silhouette, one shade, no interior structure, and the leaf cards were just a thin
  // shell over it.
  //
  // A real broadleaf crown is a cluster of foliage masses with sky and shadow between them.
  // So the single blob is replaced by 6 overlapping lobes at different offsets and sizes,
  // each with its own lumpiness and a shade that darkens toward the crown centre. The gaps
  // between lobes are what produce the dappled light and depth; the leaf cards then soften
  // the lobe edges so they do not read as spheres.
  leafOn(LEAF_COLOUR.willow, 0.78);
  {
    const lobes = 6;
    for (let li = 0; li < lobes; li++) {
      // Deterministic scatter around the crown centre.
      const ang = (li / lobes) * Math.PI * 2 + rng() * 0.7;
      const rad = crownR * (li === 0 ? 0 : 0.30 + rng() * 0.26);
      const lift = li === 0 ? 0 : (rng() - 0.42) * crownR * 0.42;
      const lobeR = crownR * (li === 0 ? 0.56 : 0.34 + rng() * 0.16);
      // Inner lobes sit deeper in the canopy and shade darker — that vertical shade
      // gradient is most of what reads as "depth" in a tree.
      const depth = 1 - Math.min(1, rad / Math.max(0.01, crownR));
      addBlob(canopy, {
        radius: lobeR,
        height: lobeR * (0.78 + rng() * 0.25),
        segments: 9,
        rings: 5,
        lumpiness: 0.34 + rng() * 0.18,
        seed: seed + 3 + li * 17,
        shade: 0.68 + depth * 0.34,
        x: crownX + Math.cos(ang) * rad,
        y: trunkH + 1.55 + lift,
        z: Math.sin(ang) * rad,
      });
    }
  }
  // The crown itself: a shell of leaf cards.
  //
  // CARD SIZE IS WHAT MADE THE CROWNS READ AS GEOMETRIC BLOCKS.
  //
  // `cardSize: 1.3` makes each leaf card a 1.3 m SQUARE. From the 苏堤 deck — the default
  // low viewpoint, 6.5 m up and a few metres from the canopy — one card covers a large
  // part of the screen, and because it is a flat quad carrying a leaf atlas, the
  // silhouette is literally square. 78 cards on a 3 m crown is also far too sparse to
  // hide the card boundaries, so the crown reads as a heap of overlapping slabs.
  //
  // Halving the card to 0.62 m and tripling the count keeps the leaf-on-screen density
  // roughly the same (0.62^2 x 230 ~= 1.3^2 x 78) while making each element
  // sub-visible, so no single quad edge can be made out.
  leafOn(LEAF_COLOUR.willow, 1.18);
  addLeafCards(canopy, {
    count: 230,
    radius: crownR,
    height: crownR * 0.5,
    cardSize: 0.62,
    centre: [crownX, trunkH + 1.85, 0],
    seed: seed + 21,
    depth: 0.5,
  });
  addLeafCards(canopy, {
    count: 96,
    radius: crownR * 1.02,
    height: crownR * 0.24,
    cardSize: 0.58,
    centre: [crownX, trunkH + 1.0, 0],
    seed: seed + 23,
    depth: 0.35,
  });

  // Strand curtain. Strand length is what reads as "willow" from 300 m, so
  // there are many of them and they hang 3.5-5.5 m.
  //
  // STRAND GEOMETRY. These used to be bare ribbons: two quads wide, with the
  // leaf atlas mapped across the whole width. Up close (< 8 m) that reads as a
  // hanging strip of plastic, not a willow: the atlas leaves were stretched to
  // the ribbon width so a single "leaf" became ~0.2 m long.
  //
  // The strands are now segmented TWIGS (a thin brown ribbon at the spine,
  // which reads as the hanging branch) with LEAF CARDS hung along them at their
  // authored physical size. Cost: ~10 extra triangles per strand, and the
  // close-up reads as leaves on a hanging branch instead of a ribbon.
  const strands = broad ? 20 : 18;
  for (let i = 0; i < strands; i++) {
    const a = (i / strands) * Math.PI * 2 + rng() * 0.4;
    const rimR = crownR * (0.5 + rng() * 0.55);
    const sx = crownX + Math.cos(a) * rimR;
    const sz = Math.sin(a) * rimR;
    const sy = trunkH + 1.8 - rng() * 0.7;
    const dirX = Math.cos(a);
    const dirZ = Math.sin(a);
    const reach = 0.25 + rng() * 0.9;
    const drop = 3.6 + rng() * 2.4;

    // Thin twig down the spine of the strand (bark colour, no atlas leaves).
    addStrand(canopy, {
      x0: sx,
      y0: sy,
      z0: sz,
      dirX,
      dirZ,
      reach,
      drop,
      width0: 0.035,
      width1: 0.018,
      segments: 3,
      shade: 0.72,
      shadeTip: 0.6,
      fold: 0.15,
    });

    // Leaf cards hung along the same hanging curve.
    const cardCount = 4;
    for (let k = 0; k < cardCount; k++) {
      const t = (k + 0.5) / cardCount;
      const hx = reach * (1 - Math.pow(1 - t, 2.2));
      const y = sy - drop * Math.pow(t, 1.55);
      const px = sx + dirX * hx;
      const pz = sz + dirZ * hx;
      addLeafCards(canopy, {
        count: 1,
        radius: 0.34 + rng() * 0.2,
        height: 0.3 + rng() * 0.16,
        cardSize: 0.42 + rng() * 0.2,
        centre: [px, y, pz],
        seed: seed + i * 131 + k * 17,
        shade: 0.92 + rng() * 0.18,
        depth: 0.9,
      });
    }
  }

  // --- cheap LODs --------------------------------------------------------
  const canopySimple = makeWillowCanopy(seed + 977, crownX, trunkH, crownR, 12, 4);
  const trunkSimple = makeTrunkSimple(seed + 331, trunkH, crownX, 0.42, 5);
  const farTree = createMeshData();
  barkOn("willow", 0.95);
  addTrunk(farTree, { y0: -0.4, y1: trunkH, r0: 0.3, r1: 0.14, sides: 4 });
  leafOn(LEAF_COLOUR.willow, 1.08);
  addBlob(farTree, {
    radius: crownR * 1.02,
    height: crownR * 0.66,
    segments: 5,
    rings: 3,
    lumpiness: 0.36,
    seed: seed + 3,
    x: crownX,
    y: trunkH + 1.55,
  });

  return {
    canopy: finalise(canopy),
    canopySimple: finalise(canopySimple),
    trunk: finalise(trunk),
    trunkSimple: finalise(trunkSimple),
    far: finalise(farTree),
    height: trunkH + 3.0,
    radius: crownR + 1.2,
  };
}

/** LOD1 willow canopy: the same silhouette from one blob and fewer strands. */
function makeWillowCanopy(
  seed: number,
  crownX: number,
  trunkH: number,
  crownR: number,
  strands: number,
  segs: number
): MeshData {
  const rng = makeRng(seed);
  const m = createMeshData();
  leafOn(LEAF_COLOUR.willow, 1.0);
  // LOD1 CROWN — AND THE REASON THE 苏堤 VIEW LOOKED LIKE GEOMETRIC BLOCKS.
  //
  // This mesh is what the `-mid` tier draws, and `-mid` is what is actually on screen
  // for the whole causeway walk: measuring the visible InstancedMeshes at that viewpoint
  // showed only `柳树-mid`, `松树-mid`, `阔叶乔木-mid` etc. — NO `-canopy-near` at all.
  // I had spent several attempts tuning the detailed crown's leaf cards, which that
  // view never draws.
  //
  // And this replacement crown is a bare 6x4 lumpy ellipsoid: `segments: 6` with
  // `rings: segs` (=4 from the call site), no leaf cards, no strand detail. At 6
  // segments around the circumference the silhouette is literally a hexagonal prism of
  // a ball, and it carries the entire crown outline because there is nothing else.
  //
  // Raising the segment count is the single highest-value change available here: this
  // mesh draws ~1400 willow instances at 26 triangles each; 12x6 costs about 2x that,
  // which is affordable precisely BECAUSE the per-instance culling added in this stage
  // keeps the live count bounded.
  addBlob(m, {
    radius: crownR * 0.98,
    height: crownR * 0.64,
    segments: 12,
    rings: Math.max(segs, 6),
    lumpiness: 0.44,
    seed: seed + 5,
    shade: 1.0,
    x: crownX,
    y: trunkH + 1.7,
  });
  // A second, offset lobe so the crown is not a single ellipsoid: real willow crowns are
  // asymmetric, and two overlapping masses read as a canopy rather than as a ball.
  addBlob(m, {
    radius: crownR * 0.62,
    height: crownR * 0.44,
    segments: 10,
    rings: 5,
    lumpiness: 0.5,
    seed: seed + 157,
    shade: 0.92,
    x: crownX + crownR * 0.34,
    y: trunkH + 1.95,
    z: crownR * 0.22,
  });
  for (let i = 0; i < strands; i++) {
    const a = (i / strands) * Math.PI * 2 + rng() * 0.6;
    const rimR = crownR * (0.6 + rng() * 0.45);
    addStrand(m, {
      x0: crownX + Math.cos(a) * rimR,
      y0: trunkH + 1.55,
      z0: Math.sin(a) * rimR,
      dirX: Math.cos(a),
      dirZ: Math.sin(a),
      reach: 0.3 + rng() * 0.6,
      drop: 4.2 + rng() * 1.6,
      width0: 0.26,
      width1: 0.11,
      segments: 2,
      shade: 1.0,
      shadeTip: 0.84,
      fold: 0.35,
    });
  }
  return m;
}

function makeTrunkSimple(
  seed: number,
  trunkH: number,
  crownX: number,
  r0: number,
  sides: number
): MeshData {
  const rng = makeRng(seed);
  const m = createMeshData();
  barkOn("willow", 0.96);
  addTrunk(m, {
    y0: -0.35,
    y1: trunkH,
    r0,
    r1: r0 * 0.42,
    sides,
    segments: 1,
    leanX: crownX,
  });
  void rng;
  return m;
}

// ---------------------------------------------------------------------------
// 桃树 — peach / blossom (the willow's partner along the causeways)
// ---------------------------------------------------------------------------

export function buildPeach(seed = 211): SpeciesGeometry {
  const rng = makeRng(seed);
  const trunkH = 1.9 + rng() * 0.6;
  const crownR = 2.0 + rng() * 0.7;
  const barkShade = 0.94 + rng() * 0.12;

  const trunk = createMeshData();
  barkOn("peach", barkShade);
  addTrunk(trunk, { y0: -0.3, y1: trunkH, r0: 0.26, r1: 0.13, sides: 5, segments: 2, shade: 0.96 });
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 + rng() * 0.6;
    addBranch(trunk, {
      from: [0, trunkH * 0.85, 0],
      to: [Math.cos(a) * crownR * 0.5, trunkH + 0.9 + rng() * 0.4, Math.sin(a) * crownR * 0.5],
      r0: 0.1,
      r1: 0.035,
      sides: 4,
      shade: 0.94,
    });
  }

  const canopy = createMeshData();
  // Dark interior so gaps between cards read as canopy shade.
  leafOn(LEAF_COLOUR.peach, 0.78);
  // PEACH CROWN AS LOBES. Peach is pruned, so its crown is broader and flatter than the
  // willow — but it still reads as a cluster of masses, not one dome. Four low, wide lobes.
  {
    const lobeDefs = [
      { ang: 0.0, rad: 0.0, lift: 0.02, rMul: 0.66, hMul: 0.30 },
      { ang: 1.5, rad: 0.42, lift: 0.05, rMul: 0.46, hMul: 0.24 },
      { ang: 3.3, rad: 0.46, lift: -0.01, rMul: 0.44, hMul: 0.22 },
      { ang: 5.0, rad: 0.40, lift: 0.08, rMul: 0.42, hMul: 0.22 },
    ];
    for (let li = 0; li < lobeDefs.length; li++) {
      const L = lobeDefs[li];
      const depth = 1 - Math.min(1, L.rad);
      addBlob(canopy, {
        radius: crownR * L.rMul,
        height: crownR * L.hMul,
        segments: 9,
        rings: 4,
        lumpiness: 0.28 + rng() * 0.12,
        seed: seed + 17 + li * 11,
        shade: 0.72 + depth * 0.28,
        x: Math.cos(L.ang) * crownR * L.rad,
        y: trunkH + 1.05 + L.lift * crownR,
        z: Math.sin(L.ang) * crownR * L.rad,
      });
    }
  }
  // Flat, wide crown of leaf cards: peach is pruned and reads wider than tall.
  leafOn(LEAF_COLOUR.peach, 1.16);
  // CARD SIZE FIX: 54 cards at 1.15 m made the peach crown read as a pile of large flat
  // quads when close (the same fault fixed on the willow earlier). 170 cards at 0.6 m puts
  // the leaf atlas at a scale where no single card edge is identifiable.
  addLeafCards(canopy, {
    count: 170,
    radius: crownR,
    height: crownR * 0.26,
    cardSize: 0.6,
    centre: [0, trunkH + 1.15, 0],
    seed: seed + 21,
    depth: 0.5,
    flatten: 1.0,
  });
  // Blossom haze: pale pink cards layered through the outer crown.
  leafOn(LEAF_COLOUR.blossom, 1.05);
  addLeafCards(canopy, {
    count: 70,
    radius: crownR * 1.02,
    height: crownR * 0.3,
    cardSize: 0.55,
    centre: [0, trunkH + 1.25, 0],
    seed: seed + 91,
    depth: 0.25,
  });

  const canopySimple = createMeshData();
  leafOn(LEAF_COLOUR.peach, 1.0);
  // LOD1 carries the crown outline at causeway distance, so 12x6 rather than a 6x3 ball
  // (see the note in makeWillowCanopy: the -mid tier is what the deck view actually draws).
  addBlob(canopySimple, {
    radius: crownR,
    height: crownR * 0.42,
    segments: 12,
    rings: 6,
    lumpiness: 0.44,
    seed: seed + 13,
    y: trunkH + 1.0,
  });
  leafOn(LEAF_COLOUR.blossom, 1.06);
  addBlob(canopySimple, {
    radius: crownR * 0.9,
    height: crownR * 0.22,
    segments: 10,
    rings: 4,
    lumpiness: 0.5,
    seed: seed + 29,
    y: trunkH + 1.3,
  });
  const trunkSimple = makeSimpleTrunk(seed + 71, trunkH, 0.2, 0.11, 4, "peach");

  const farTree = createMeshData();
  barkOn("peach", 0.96);
  addTrunk(farTree, { y0: -0.25, y1: trunkH, r0: 0.19, r1: 0.1, sides: 3 });
  leafOn(LEAF_COLOUR.blossom, 1.1);
  addBlob(farTree, {
    radius: crownR * 1.12,
    height: crownR * 0.55,
    segments: 5,
    rings: 3,
    lumpiness: 0.5,
    seed: seed + 13,
    y: trunkH + 1.1,
  });

  return {
    canopy: finalise(canopy),
    canopySimple: finalise(canopySimple),
    trunk: finalise(trunk),
    trunkSimple: finalise(trunkSimple),
    far: finalise(farTree),
    height: trunkH + crownR,
    radius: crownR + 0.4,
  };
}

// ---------------------------------------------------------------------------
// 松树 — pine in stacked horizontal foliage tiers
// ---------------------------------------------------------------------------

export function buildPine(seed = 307, variant: 0 | 1 = 0): SpeciesGeometry {
  const rng = makeRng(seed);
  const trunkH = (variant === 1 ? 7.5 : 8.5) + rng() * 2.6;
  const bareFrac = 0.34 + rng() * 0.1;
  const barkShade = 0.94 + rng() * 0.12;
  const baseY = trunkH * bareFrac;
  const spanY = trunkH - baseY;

  // --- trunk --------------------------------------------------------------
  const trunk = createMeshData();
  barkOn("pine", barkShade);
  addTrunk(trunk, {
    y0: -0.4,
    y1: trunkH,
    r0: 0.5,
    r1: 0.14,
    sides: 6,
    segments: 3,
    shade: 0.94,
  });
  // A few upward-curving branch stubs under the tiers.
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + rng() * 0.7;
    const y = baseY + spanY * (0.15 + rng() * 0.6);
    addBranch(trunk, {
      from: [0, y, 0],
      to: [Math.cos(a) * 1.5, y + 0.55, Math.sin(a) * 1.5],
      r0: 0.12,
      r1: 0.04,
      sides: 4,
      shade: 0.92,
    });
  }

  // --- canopy: stacked umbrellas -----------------------------------------
  const canopy = createMeshData();
  const tiers = 3;
  for (let t = 0; t < tiers; t++) {
    const f = t / (tiers - 1);
    const y = baseY + spanY * f;
    const tierR = (3.3 - 1.9 * f) * (0.88 + rng() * 0.24);
    // Dark interior pad + a flat shell of leaf cards: a 马尾松 tier is a
    // horizontal plate of needle clumps, not a solid disc.
    leafOn(LEAF_COLOUR.pine, 0.8);
    addBlob(canopy, {
      radius: tierR * 0.62,
      height: tierR * 0.12,
      segments: 6,
      rings: 2,
      lumpiness: 0.12,
      seed: seed + t * 23,
      shade: 0.9,
      y,
    });
    leafOn(LEAF_COLOUR.pine, 1.22);
    addLeafCards(canopy, {
      count: 60,
      radius: tierR,
      height: tierR * 0.14,
      cardSize: 0.62,
      centre: [0, y, 0],
      seed: seed + 41 + t * 13,
      depth: 0.4,
      flatten: 2.2,
    });
  }
  // Young leader at the top — pointed, unlike the flat tiers below it.
  leafOn(LEAF_COLOUR.pine, 0.62);
  addBlob(canopy, {
    radius: 0.7,
    height: 1.5,
    segments: 5,
    rings: 3,
    lumpiness: 0.25,
    seed: seed + 97,
    shade: 0.9,
    y: trunkH + 0.5,
  });
  leafOn(LEAF_COLOUR.pine, 1.02);
  addLeafCards(canopy, {
    count: 32,
    radius: 1.0,
    height: 1.5,
    cardSize: 0.55,
    centre: [0, trunkH + 0.7, 0],
    seed: seed + 99,
    depth: 0.3,
  });

  // --- cheap LODs --------------------------------------------------------
  //
  // LOD1 and the far mesh MUST still receive some leaf cards.
  //
  // Without them these tiers are pure `addBlob` solids: smooth dark-green lumps
  // with no texture at all. At mid range (where LOD1 takes over, ~380-1000 m) that
  // read as a field of near-black blocks sitting on bright grass — a hard, wrong
  // silhouette that no amount of ground colouring can hide. A handful of cards per
  // tier restores the ragged canopy edge for a few triangles each.
  const canopySimple = createMeshData();
  leafOn(LEAF_COLOUR.pine, 1.0);
  for (let t = 0; t < 2; t++) {
    const f = t;
    addBlob(canopySimple, {
      radius: 3.0 - 1.5 * f,
      height: (3.0 - 1.5 * f) * 0.24,
      segments: 12,
      rings: 4,
      lumpiness: 0.34,
      seed: seed + t * 31,
      y: baseY + spanY * (0.25 + 0.5 * f),
    });
  }
  addBlob(canopySimple, {
    radius: 1.0,
    height: 2.0,
    segments: 5,
    rings: 2,
    lumpiness: 0.22,
    seed: seed + 17,
    y: trunkH + 0.5,
  });
  // Relief cards for LOD1: cheap, but they break the solid-silhouette look.
  leafOn(LEAF_COLOUR.pine, 1.26);
  for (let t = 0; t < 2; t++) {
    addLeafCards(canopySimple, {
      // Smaller cards on LOD1: 7 cards at 1.9 m read as flat green slabs (the "穿模" report).
      count: 22,
      radius: 3.0 - 1.5 * t,
      height: (3.0 - 1.5 * t) * 0.3,
      cardSize: 0.85,
      centre: [0, baseY + spanY * (0.25 + 0.5 * t), 0],
      seed: seed + 61 + t * 7,
      depth: 0.35,
      flatten: 2.0,
    });
  }
  const trunkSimple = makeSimpleTrunk(seed + 53, trunkH, 0.4, 0.14, 5, "pine");

  const farTree = createMeshData();
  barkOn("pine", 0.96);
  addTrunk(farTree, { y0: -0.35, y1: trunkH, r0: 0.3, r1: 0.1, sides: 3 });
  leafOn(LEAF_COLOUR.pine, 1.12);
  for (let t = 0; t < 2; t++) {
    addBlob(farTree, {
      radius: 3.4 - 1.5 * t,
      height: (3.4 - 1.5 * t) * 0.34,
      segments: 5,
      rings: 2,
      lumpiness: 0.36,
      seed: seed + t * 31,
      y: baseY + spanY * (0.18 + 0.56 * t),
    });
  }
  addBlob(farTree, {
    radius: 0.9,
    height: 1.8,
    segments: 4,
    rings: 2,
    lumpiness: 0.2,
    seed: seed + 19,
    y: trunkH + 0.4,
  });
  // Far mesh: LARGER, FEWER cards. At this distance the cards are what make the
  // silhouette ragged; the blobs underneath only provide the fill.
  leafOn(LEAF_COLOUR.pine, 1.34);
  for (let t = 0; t < 2; t++) {
    addLeafCards(farTree, {
      count: 18,
      radius: 3.4 - 1.5 * t,
      height: (3.4 - 1.5 * t) * 0.4,
      cardSize: 1.0,
      centre: [0, baseY + spanY * (0.18 + 0.56 * t), 0],
      seed: seed + 71 + t * 9,
      depth: 0.3,
      flatten: 1.8,
    });
  }

  return {
    canopy: finalise(canopy),
    canopySimple: finalise(canopySimple),
    trunk: finalise(trunk),
    trunkSimple: finalise(trunkSimple),
    far: finalise(farTree),
    woodland: buildWoodlandCards(seed + 401, {
      leafHex: LEAF_COLOUR.pine,
      crownRadius: 3.1,
      crownHeight: 4.4,
      trunkHeight: trunkH * 0.9,
      tiers: 2,
    }),
    height: trunkH + 2.2,
    radius: 3.4,
  };
}

// ---------------------------------------------------------------------------
// 阔叶乔木 — broadleaf
// ---------------------------------------------------------------------------

export function buildBroadleaf(seed = 419, variant: 0 | 1 = 0): SpeciesGeometry {
  const rng = makeRng(seed + variant * 501);
  const trunkH = 3.6 + rng() * 1.6;
  const crownR = 2.6 + rng() * 1.1;
  const barkShade = 0.94 + rng() * 0.12;

  const trunk = createMeshData();
  barkOn("broadleaf", barkShade);
  addTrunk(trunk, {
    y0: -0.4,
    y1: trunkH * 0.72,
    r0: 0.42,
    r1: 0.26,
    sides: 6,
    segments: 2,
    shade: 0.95,
  });
  // Bole splits into three visible limbs that carry the crown.
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 + rng() * 0.7;
    addBranch(trunk, {
      from: [0, trunkH * 0.66, 0],
      to: [Math.cos(a) * crownR * 0.52, trunkH + 0.55, Math.sin(a) * crownR * 0.52],
      r0: 0.19,
      r1: 0.06,
      sides: 4,
      shade: 0.94,
    });
  }

  const canopy = createMeshData();
  // Dark interior mass; the leafy shell is built from cards on top of it.
  leafOn(LEAF_COLOUR.broadleaf, 0.78);
  // CROWN AS A CLUSTER OF LOBES, not one ball — same change as the willow.
  // One smooth ellipsoid gives one silhouette and one shade, which is what reads as
  // a plastic tree. Five overlapping lobes at different offsets, darkening toward the
  // centre, give the crown internal depth that survives at any distance.
  {
    const lobeDefs = [
      { ang: 0.0, rad: 0.0, lift: 0.10, rMul: 0.62, hMul: 0.50 },
      { ang: 1.1, rad: 0.44, lift: 0.16, rMul: 0.44, hMul: 0.38 },
      { ang: 2.6, rad: 0.48, lift: -0.06, rMul: 0.42, hMul: 0.36 },
      { ang: 4.1, rad: 0.40, lift: 0.24, rMul: 0.40, hMul: 0.34 },
      { ang: 5.3, rad: 0.46, lift: -0.12, rMul: 0.38, hMul: 0.32 },
    ];
    for (let li = 0; li < lobeDefs.length; li++) {
      const L = lobeDefs[li];
      const depth = 1 - Math.min(1, L.rad);
      addBlob(canopy, {
        radius: crownR * L.rMul,
        height: crownR * L.hMul,
        segments: 9,
        rings: 5,
        lumpiness: 0.30 + rng() * 0.14,
        seed: seed + 29 + li * 13,
        shade: 0.70 + depth * 0.30,
        x: Math.cos(L.ang) * crownR * L.rad,
        y: trunkH + 1.0 + L.lift * crownR,
        z: Math.sin(L.ang) * crownR * L.rad,
      });
    }
  }
  leafOn(LEAF_COLOUR.broadleaf, 1.16);
  // CARD SIZE FIX (same as willow/peach): 72 cards at 1.35 m read as big flat quads up
  // close. 210 at 0.66 m keeps the leaf coverage while making each card sub-visible.
  addLeafCards(canopy, {
    count: 210,
    radius: crownR,
    height: crownR * 0.82,
    cardSize: 0.66,
    centre: [0, trunkH + 1.05, 0],
    seed: seed + 31,
    depth: 0.5,
  });
  addLeafCards(canopy, {
    count: 70,
    radius: crownR * 1.04,
    height: crownR * 0.6,
    cardSize: 0.6,
    centre: [0, trunkH + 0.7, 0],
    seed: seed + 33,
    depth: 0.3,
  });

  const canopySimple = createMeshData();
  leafOn(LEAF_COLOUR.broadleaf, 1.0);
  for (let i = 0; i < 2; i++) {
    addBlob(canopySimple, {
      radius: crownR * (0.9 - 0.15 * i),
      height: crownR * (0.62 - 0.1 * i),
      segments: 12,
      rings: 6,
      lumpiness: 0.4,
      seed: seed + i * 37,
      x: (i === 0 ? 0 : crownR * 0.3),
      y: trunkH + 0.9 + i * 0.3,
      z: i === 0 ? 0 : -crownR * 0.2,
    });
  }
  const trunkSimple = makeSimpleTrunk(seed + 61, trunkH * 0.75, 0.34, 0.2, 4, "broadleaf");

  const farTree = createMeshData();
  barkOn("broadleaf", 0.96);
  addTrunk(farTree, { y0: -0.35, y1: trunkH * 0.8, r0: 0.28, r1: 0.16, sides: 3 });
  leafOn(LEAF_COLOUR.broadleaf, 1.1);
  addBlob(farTree, {
    radius: crownR * 1.05,
    height: crownR * 0.86,
    segments: 5,
    rings: 3,
    lumpiness: 0.44,
    seed: seed + 37,
    y: trunkH + 0.9,
  });
  addBlob(farTree, {
    radius: crownR * 0.6,
    height: crownR * 0.5,
    segments: 4,
    rings: 2,
    lumpiness: 0.44,
    seed: seed + 53,
    x: crownR * 0.5,
    y: trunkH + 1.5,
    z: -crownR * 0.4,
  });

  return {
    canopy: finalise(canopy),
    canopySimple: finalise(canopySimple),
    trunk: finalise(trunk),
    trunkSimple: finalise(trunkSimple),
    far: finalise(farTree),
    woodland: buildWoodlandCards(seed + 401, {
      leafHex: LEAF_COLOUR.broadleaf,
      crownRadius: crownR * 1.1,
      crownHeight: crownR * 0.95,
      trunkHeight: trunkH * 0.85,
      tiers: 1,
    }),
    height: trunkH + crownR + 1.4,
    radius: crownR + 0.7,
  };
}

/** LOD1 bark: a single tapered segment, no limbs. */
function makeSimpleTrunk(
  seed: number,
  trunkH: number,
  r0: number,
  r1: number,
  sides: number,
  species: keyof typeof BARK
): MeshData {
  void seed;
  const m = createMeshData();
  barkOn(species, 0.96);
  addTrunk(m, { y0: -0.35, y1: trunkH, r0, r1, sides, segments: 1 });
  return m;
}

// ---------------------------------------------------------------------------
// 灌木 — shrub clump
// ---------------------------------------------------------------------------

export function buildShrub(seed = 523): SpeciesGeometry {
  const rng = makeRng(seed);
  const h = 0.9 + rng() * 0.55;
  const r = 1.0 + rng() * 0.55;

  const detailed = createMeshData();
  leafOn(LEAF_COLOUR.shrub, 0.82);
  addBlob(detailed, {
    radius: r * 0.45,
    height: h * 0.4,
    segments: 6,
    rings: 3,
    lumpiness: 0.14,
    seed: seed + 13,
    shade: 0.92,
    y: h * 0.5,
  });
  leafOn(LEAF_COLOUR.shrub, 1.16);
  addLeafCards(detailed, {
    count: 26,
    radius: r,
    height: h * 0.5,
    cardSize: 0.95,
    centre: [0, h * 0.62, 0],
    seed: seed + 21,
    depth: 0.5,
  });
  barkOn("twig", 0.9);
  for (let i = 0; i < 2; i++) {
    const a = rng() * Math.PI * 2;
    addBranch(detailed, {
      from: [Math.cos(a) * r * 0.3, 0, Math.sin(a) * r * 0.3],
      to: [Math.cos(a) * r * 0.5, h * (1.2 + rng() * 0.3), Math.sin(a) * r * 0.5],
      r0: 0.05,
      r1: 0.02,
      sides: 3,
      shade: 0.9,
    });
  }

  const simple = createMeshData();
  leafOn(LEAF_COLOUR.shrub, 1.0);
  addBlob(simple, {
    radius: r * 1.05,
    height: h * 0.95,
    segments: 5,
    rings: 3,
    lumpiness: 0.5,
    seed: seed + 11,
    y: h * 0.5,
  });

  return {
    canopy: finalise(detailed),
    canopySimple: finalise(simple),
    trunk: finalise(createMeshData()),
    trunkSimple: finalise(createMeshData()),
    far: finalise(copyOf(simple)),
    woodland: buildWoodlandCards(seed + 401, {
      leafHex: LEAF_COLOUR.shrub,
      crownRadius: r,
      crownHeight: h * 0.8,
      trunkHeight: 0.35,
      tiers: 1,
    }),
    height: h * 1.5,
    radius: r * 1.1,
  };
}

// ---------------------------------------------------------------------------
// 芦苇 — bank reed accent
// ---------------------------------------------------------------------------

export function buildReed(seed = 557): SpeciesGeometry {
  const rng = makeRng(seed);
  const h = 1.35 + rng() * 0.6;
  const detailed = createMeshData();
  leafOn(LEAF_COLOUR.reed, 0.96 + rng() * 0.16);
  for (let i = 0; i < 5; i++) {
    const a = rng() * Math.PI * 2;
    const r = rng() * 0.34;
    const bend = 0.24 + rng() * 0.4;
    const ba = rng() * Math.PI * 2;
    addReed(detailed, {
      x: Math.cos(a) * r,
      z: Math.sin(a) * r,
      height: h * (0.68 + rng() * 0.5),
      radius: 0.05,
      bendX: Math.cos(ba) * bend,
      bendZ: Math.sin(ba) * bend,
      shade: 0.94 + rng() * 0.2,
    });
  }
  const simple = createMeshData();
  leafOn(LEAF_COLOUR.reed, 1.0);
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    addReed(simple, {
      x: Math.cos(a) * 0.2,
      z: Math.sin(a) * 0.2,
      height: h * (0.95 + rng() * 0.2),
      radius: 0.07,
      bendX: Math.cos(a) * 0.4,
      bendZ: Math.sin(a) * 0.4,
      shade: 1.0,
    });
  }
  return {
    canopy: finalise(detailed),
    canopySimple: finalise(simple),
    trunk: finalise(createMeshData()),
    trunkSimple: finalise(createMeshData()),
    far: finalise(copyOf(simple)),
    height: h * 1.2,
    radius: 0.6,
  };
}

/** Grass tuft: a handful of short blades, used for near-camera ground cover. */
export function buildGrassTuft(seed = 601): SpeciesGeometry {
  const m = createMeshData();
  leafOn(LEAF_COLOUR.grass, 1.0);
  // A turf tuft needs to be BIG ENOUGH to register: at 0.5 m with only 5 blades a clump
  // vanished at any distance beyond a couple of metres. Real ornamental grass in a West Lake
  // park stands 35-60 cm and spreads ~50 cm, so the size is right, but it needs many more
  // blades to read as a tuft rather than as a few floating slivers.
  addGrassTuft(m, { blades: 14, height: 0.62, radius: 0.5, seed });
  const simple = createMeshData();
  leafOn(LEAF_COLOUR.grass, 1.02);
  addGrassTuft(simple, { blades: 7, height: 0.5, radius: 0.42, seed: seed + 3 });
  return {
    canopy: finalise(m),
    canopySimple: finalise(simple),
    trunk: finalise(createMeshData()),
    trunkSimple: finalise(createMeshData()),
    far: finalise(copyOf(simple)),
    height: 0.55,
    radius: 0.5,
  };
}

// ---------------------------------------------------------------------------
// 荷叶 / 荷花 — lotus
// ---------------------------------------------------------------------------

/** A single lily pad lying flat on the water, origin at the water surface. */
export function buildLotusPad(seed = 631): SpeciesGeometry {
  const rng = makeRng(seed);
  const r = 0.42 + rng() * 0.24;
  const m = createMeshData();
  leafOn(0x4f7434, 1.0);
  addLotusLeaf(m, r, 0.1 + rng() * 0.06, 0.15 + rng() * 0.08, 0.97 + rng() * 0.1);

  const simpleM = createMeshData();
  leafOn(0x4f7434, 1.0);
  addDisc(simpleM, { y: 0.03, radius: r, segments: 7, shade: 0.98, rimLift: 0.05, notch: 0.15 });

  return {
    canopy: finalise(m),
    canopySimple: finalise(simpleM),
    trunk: finalise(createMeshData()),
    trunkSimple: finalise(createMeshData()),
    far: finalise(copyOf(simpleM)),
    height: 0.22,
    radius: r,
  };
}

/** Lotus flower / bud: a closed teardrop on a short stalk, pale pink tip. */
export function buildLotusFlower(seed = 641): SpeciesGeometry {
  const rng = makeRng(seed);
  const baseY = 0.2 + rng() * 0.2;
  const h = 0.32 + rng() * 0.16;
  const r = 0.1 + rng() * 0.05;

  const m = createMeshData();
  leafOn(0xd98fa6, 1.0);
  addTrunk(m, { y0: 0, y1: baseY, r0: 0.045, r1: 0.03, sides: 4 });
  leafOn(0xf0b9c8, 1.05);
  addBlob(m, {
    radius: r,
    height: h * 0.55,
    segments: 6,
    rings: 3,
    lumpiness: 0.18,
    seed: seed + 2,
    shade: 1.05,
    y: baseY + h * 0.5,
  });
  leafOn(0xffe3ea, 1.1);
  addBlob(m, {
    radius: r * 0.6,
    height: h * 0.4,
    segments: 5,
    rings: 2,
    lumpiness: 0.15,
    seed: seed + 4,
    shade: 1.1,
    y: baseY + h * 1.05,
  });

  const simple = createMeshData();
  leafOn(0xf0b9c8, 1.05);
  addBlob(simple, {
    radius: 0.11,
    height: 0.18,
    segments: 5,
    rings: 2,
    lumpiness: 0.2,
    seed: seed + 8,
    shade: 1.08,
    y: 0.44,
  });

  return {
    canopy: finalise(m),
    canopySimple: finalise(simple),
    trunk: finalise(createMeshData()),
    trunkSimple: finalise(createMeshData()),
    far: finalise(copyOf(simple)),
    height: baseY + h * 1.6,
    radius: r * 1.6,
  };
}
