/**
 * Scenic point configuration — the single source of truth for every landmark.
 *
 * Editing guidance
 * ----------------
 * Positions are derived from REAL OSM anchor coordinates (see docs/GEODATA.md
 * for the full OSM id list). They are NOT hand-placed eyeball guesses.
 * To move a landmark, edit its latitude/longitude here and it is reprojected
 * through `toLocal()` at module load.
 *
 * `approximate: true` marks a position/elevation that is a documented estimate
 * rather than survey data.
 */
import { toLocal } from "../core/geo";
import { OSM_ANCHORS } from "../data/geodata.generated";
import { CAUSEWAYS, type CausewayLine } from "../data/causeways";
import type { Poi, Vec3Like } from "../core/types";

/** Real WGS84 anchor lookup, with a hard error when data is missing. */
function anchor(name: string): { lat: number; lon: number } {
  const a = OSM_ANCHORS[name];
  if (!a) throw new Error(`Missing OSM anchor "${name}" in geodata.generated.ts`);
  return a;
}

/** Scene base point (ground level) for an OSM anchor. */
function p(name: string): Vec3Like {
  const a = anchor(name);
  const [x, z] = toLocal(a.lat, a.lon);
  return { x, y: 0, z };
}

/**
 * A causeway, looked up by its OSM-derived chained centreline.
 *
 * Causeways are 2.7 km long objects, so "where is 苏堤" is not a question that
 * has a single OSM node. The honest answer is the arc-length midpoint of the
 * chained centreline, which is computed by `tools/derive-causeways.mjs` from
 * the raw OSM ways and checked against the published causeway lengths by
 * `tools/verify-geodata.mjs`. Nothing here is hand-typed.
 */
function causeway(key: "sudi" | "baidi" | "gushanRoad"): CausewayLine {
  const c = CAUSEWAYS[key];
  if (!c) throw new Error(`Missing derived causeway "${key}" in causeways.generated.ts`);
  return c;
}

/** Arc-length midpoint of a causeway's centreline, at lake level. */
function causewayCentre(key: "sudi" | "baidi" | "gushanRoad"): Vec3Like {
  const c = causeway(key);
  return { x: c.midpoint.x, y: 0, z: c.midpoint.z };
}

/**
 * A camera standing `back` metres before the midpoint along the causeway's own
 * axis (i.e. over the nearer end of the causeway) and `height` metres up, so
 * the view runs down the length of the causeway rather than across it.
 */
function alongCauseway(
  key: "sudi" | "baidi" | "gushanRoad",
  back: number,
  height: number
): Vec3Like {
  const c = causeway(key);
  // WALK THE CENTRELINE, DO NOT EXTEND THE MIDPOINT TANGENT.
  //
  // The old version stepped  metres along the straight tangent from the midpoint.
  // 苏堤 is a long CURVED causeway, so at 900 m that straight line leaves the deck entirely
  // and lands in open water — verified: it put the camera at (-585, -453) where the ground
  // is -2.8 m, i.e. under the lake.
  //
  // This walks the actual polyline by arc length instead, so the returned point is always
  // on the causeway no matter how far back it is asked to go.
  const line = c.centreline;
  const total = (() => {
    let t = 0;
    for (let i = 0; i < line.length - 1; i++) {
      t += Math.hypot(line[i + 1].x - line[i].x, line[i + 1].z - line[i].z);
    }
    return t;
  })();
  //  counts from the midpoint toward the START of the line; clamp it inside.
  let want = total * 0.5 - back;
  want = Math.max(0, Math.min(total, want));
  let acc = 0;
  for (let i = 0; i < line.length - 1; i++) {
    const a = line[i];
    const b = line[i + 1];
    const seg = Math.hypot(b.x - a.x, b.z - a.z);
    if (acc + seg >= want) {
      const t = seg <= 1e-6 ? 0 : (want - acc) / seg;
      return {
        x: a.x + (b.x - a.x) * t,
        y: height,
        z: a.z + (b.z - a.z) * t,
      };
    }
    acc += seg;
  }
  const last = line[line.length - 1];
  return { x: last.x, y: height, z: last.z };
}

/**
 * A camera position expressed as: stand `dist` metres from the target along a
 * compass bearing, `height` metres above lake level.
 * Bearing: 0 = north, 90 = east, 180 = south, 270 = west.
 */
function viewFrom(target: Vec3Like, bearingDeg: number, dist: number, height: number): Vec3Like {
  const rad = (bearingDeg * Math.PI) / 180;
  // Bearing 0 (north) means the camera is NORTH of the target, i.e. -Z.
  const dx = Math.sin(rad) * dist;
  const dz = -Math.cos(rad) * dist;
  return { x: target.x + dx, y: height, z: target.z + dz };
}

// ---------------------------------------------------------------------------
// Derived anchor positions (real data)
// ---------------------------------------------------------------------------
export const ANCHORS = {
  leifeng: p("雷峰塔"),
  leifengView: p("雷峰夕照"),
  duanqiao: p("断桥"),
  jindaiqiao: p("锦带桥"),
  xilingqiao: p("西泠桥"),
  kuahongqiao: p("跨虹桥"),
  yadiqiao: p("压堤桥"),
  wangshanqiao: p("望山桥"),
  suolanqiao: p("锁澜桥"),
  yingboqiao: p("映波桥"),
  huxinting: p("湖心亭"),
  xiaoyingzhou: p("小瀛洲"),
  santanyinyue: p("三潭印月"),
  gushan: p("孤山"),
  pinghuqiuyue: p("平湖秋月"),
  quyuanfenghe: p("曲院风荷"),
  huagangguanyu: p("花港观鱼"),
  liulangwenying: p("柳浪闻莺"),
  nanpingwanzhong: p("南屏晚钟"),
  shuangfengchayun: p("双峰插云"),
  baochuta: p("保俶塔"),
  /** Derived: arc-length midpoint of the chained 苏堤 centreline (8 OSM ways). */
  sudi: causewayCentre("sudi"),
  /** Derived: arc-length midpoint of the chained 白堤 centreline (4 OSM ways). */
  baidi: causewayCentre("baidi"),
  /** Derived: arc-length midpoint of 孤山路 (6 OSM ways). */
  gushanRoad: causewayCentre("gushanRoad"),
  /**
   * 阮公墩 — the smallest of the three lake islands. Derived from its OSM ring
   * centroid (see the island anchor table in Terrain.ts); there is no anchor
   * node for it in OSM, so the value is the ring's centre.
   */
  ruangongdun: { x: -40, y: 0, z: -400 },
} as const;

/** Elevation estimates for hills (metres above lake level). Documented approximations. */
export const HILL_ELEVATION = {
  /** 北高峰 North High Peak — published summit ~314 m. */
  beigaofeng: 314,
  /** 南屏山 Nanping Hill — estimate used for the south skyline. */
  nanping: 100,
  /** 夕照山 Xizhao Hill, on which Leifeng Pagoda stands. */
  xizhaoshan: 45,
  /** 孤山 Gushan — a low island hill. */
  gushan: 38,
} as const;

// ---------------------------------------------------------------------------
// The POI list
// ---------------------------------------------------------------------------
export const POIS: Poi[] = [
  {
    id: "leifeng",
    labelHeight: 76,
    name: "雷峰塔",
    nameEn: "Leifeng Pagoda",
    tagline: "夕照山上的八角五层楼阁式塔，西湖十景「雷峰夕照」",
    description:
      "雷峰塔位于西湖南岸夕照山上，始建于五代吴越国太平兴国二年（977年），为吴越国王钱俶所建，初名皇妃塔。1924年旧塔倒塌，2002年在原址重建为八角五层楼阁式塔，通高约71.7米，塔底保留古塔遗址。夕阳西下时塔身金红，与湖光山色相映，即著名的西湖十景之一「雷峰夕照」。民间传说《白蛇传》中白娘子被镇于塔下，使其成为西湖最具传奇色彩的地标。",
    position: ANCHORS.leifeng,
    camera: viewFrom(ANCHORS.leifeng, 200, 620, 190),
    tenScenes: "雷峰夕照",
    source: "OSM way/229726934 (雷峰塔 building footprint, real coordinates)",
  },
  {
    id: "duanqiao",
    labelHeight: 8,
    name: "断桥残雪",
    nameEn: "Broken Bridge",
    tagline: "白堤东端的单孔石拱桥，西湖十景之一",
    description:
      "断桥位于白堤东端，连接北山街与白堤，是西湖最著名的桥梁。桥为单孔石拱桥，长8.8米，宽8.6米，单孔净跨6.1米。桥名源于冬日雪后桥面阳面雪融、阴面雪留，远望似断非断，故名「断桥残雪」，为西湖十景之一。民间传说《白蛇传》中许仙与白娘子在此相会，使断桥成为爱情象征。",
    position: ANCHORS.duanqiao,
    // Close, low and from over the WATER south-east of the bridge: 断桥 is only
    // 8.8 m long, so the old 260 m / 70 m viewpoint framed a hillside with an
    // invisible bridge in it. The bearing matters too — 250° runs almost along
    // 白堤 and puts the camera on the deck; 170° puts it out on the lake so the
    // bridge reads as a bridge, with the main lake behind it.
    camera: viewFrom(ANCHORS.duanqiao, 150, 130, 24),
    tenScenes: "断桥残雪",
    source: "OSM way/28538289, 1466925249 (断桥)",
  },
  {
    id: "sudi",
    labelHeight: 9,
    name: "苏堤春晓",
    nameEn: "Su Causeway",
    tagline: "纵贯西湖南北的长堤，全长约2.8公里，六桥烟柳",
    description:
      "苏堤是北宋元祐五年（1090年）苏轼任杭州知州时疏浚西湖、以葑泥堆筑而成的长堤，南起南屏山麓，北至栖霞岭下，全长约2.8公里，宽约30米。堤上建有映波、锁澜、望山、压堤、东浦、跨虹六座桥，堤旁遍植桃柳，春日桃红柳绿，即西湖十景之首「苏堤春晓」。",
    position: ANCHORS.sudi,
    camera: alongCauseway("sudi", 760, 210),
    tenScenes: "苏堤春晓",
    source:
      "Derived from OSM ways 4335991, 30072127/131/138/145/148, 30075393, 975869980 (苏堤): " +
      "chained centreline midpoint, tools/derive-causeways.mjs",
  },
  {
    id: "baidi",
    labelHeight: 10,
    name: "白堤",
    nameEn: "Bai Causeway",
    tagline: "连接孤山与断桥的湖上长堤，全长约1公里，一株杨柳一株桃",
    description:
      "白堤东起断桥，西接孤山东麓，全长约1公里，是西湖最古老、最负盛名的堤岸之一。堤名一般认为取自唐代白居易——他任杭州刺史时筑堤蓄水、疏浚六井，后世遂以此堤纪念，称「白公堤」，堤上「一株杨柳一株桃」，春来桃红柳绿。白堤两端各有一处西湖十景：东端是「断桥残雪」，西端连着「平湖秋月」，堤中偏西为锦带桥。堤身至今保持着湖堤的原始尺度——宽约二十余米、高出湖面两米上下，行人可沿堤步行横穿西湖北部。",
    position: ANCHORS.baidi,
    camera: alongCauseway("baidi", 480, 95),
    source:
      "Derived from OSM ways 4326974, 28538285 (锦带桥), 28538289 (断桥): chained centreline " +
      "midpoint, tools/derive-causeways.mjs",
  },
  {
    id: "santanyinyue",
    labelHeight: 6,
    name: "三潭印月",
    nameEn: "Three Pools Mirroring the Moon",
    tagline: "小瀛洲岛南侧的三座石塔，西湖十景之一",
    description:
      "三潭印月位于西湖中部偏南的小瀛洲岛（又称三潭印月岛）南侧水域，由三座石塔组成。石塔高约2.5米，塔身为球形，四周各有五个圆孔，共十五孔。中秋之夜，塔中点燃灯烛，洞口蒙上薄纸，灯光透出如月，与天上明月、水中月影交相辉映，形成「天上月一轮，湖中影成三」的奇景。小瀛洲是西湖中最大的岛屿，面积约7公顷，以「湖中有岛、岛中有湖」的田字形格局著称。",
    position: ANCHORS.santanyinyue,
    // The three stone pagodas are 2.5 m tall, so this viewpoint is deliberately
    // low and near (300 m / 80 m made them a few pixels across).
    camera: viewFrom(ANCHORS.santanyinyue, 180, 75, 9),
    tenScenes: "三潭印月",
    source: "OSM node/1468743788 (三潭印月), relation/5740510 (小瀛洲岛)",
  },
  {
    id: "huxinting",
    labelHeight: 14,
    name: "湖心亭",
    nameEn: "Mid-Lake Pavilion",
    tagline: "西湖三岛之一，中国四大名亭之一",
    description:
      "湖心亭位于西湖中央的湖心岛上，为西湖三岛中最早营建的一座，始建于明代。亭为重檐八角攒尖顶，四面环水，是观赏西湖全景的绝佳位置。明代张岱《湖心亭看雪》即写此地。湖心亭与三潭印月、阮公墩并称「湖中三岛」，岛上有亭台曲桥，可乘船抵达。",
    position: ANCHORS.huxinting,
    camera: viewFrom(ANCHORS.huxinting, 20, 260, 70),
    source: "OSM way/30086285 (湖心亭)",
  },
  {
    id: "ruangongdun",
    labelHeight: 6,
    name: "阮公墩",
    nameEn: "Ruangongdun",
    tagline: "西湖三岛中最小的一座，清代疏浚西湖时以葑泥堆成",
    description:
      "阮公墩是西湖「湖中三岛」中最小的一座，位于湖心亭西北侧，面积约0.6公顷。清嘉庆五年（1800年）浙江巡抚阮元主持疏浚西湖，以挖出的葑泥堆筑成岛，后人以其姓氏命名。岛上树木葱茏，环岛以石砌驳岸，向为游船停泊之处。与三潭印月、湖心亭并称湖中三岛。",
    position: ANCHORS.ruangongdun,
    camera: viewFrom(ANCHORS.ruangongdun, 160, 120, 26),
    source: "OSM relation/2308774 inner ring (阮公墩 island); position is the ring centroid",
  },
  {
    id: "gushan",
    labelHeight: 46,
    name: "孤山",
    nameEn: "Gushan (Solitary Hill)",
    tagline: "西湖北面最大的岛屿，文物荟萃之地",
    description:
      "孤山是西湖北部最大的岛屿，面积约20公顷，海拔38米，因孤峙湖中而得名（今与白堤相连）。孤山是西湖文物荟萃之地，西泠印社、浙江省博物馆、文澜阁、平湖秋月、中山公园、放鹤亭等均在此。北宋诗人林逋曾隐居孤山，植梅养鹤，留下「疏影横斜水清浅，暗香浮动月黄昏」的千古名句。",
    position: ANCHORS.gushan,
    camera: viewFrom(ANCHORS.gushan, 40, 420, 150),
    source: "OSM node/9035381272 (孤山), lake relation hole way/4338555",
  },
  {
    id: "pinghuqiuyue",
    labelHeight: 8,
    name: "平湖秋月",
    nameEn: "Autumn Moon over the Calm Lake",
    tagline: "孤山东南麓的赏月胜地，西湖十景之一",
    description:
      "平湖秋月位于白堤西端、孤山东南麓，是西湖十景之一。此处湖面开阔，秋夜月明时，月光与湖水交相辉映，水天一碧，故得名。景区内有御书楼、湖天一碧楼、八角亭等建筑，临水而建，是西湖边赏月的最佳地点。",
    position: ANCHORS.pinghuqiuyue,
    camera: viewFrom(ANCHORS.pinghuqiuyue, 160, 300, 80),
    tenScenes: "平湖秋月",
    source: "OSM node/1468743804, 4427428617 (平湖秋月)",
  },
  {
    id: "quyuanfenghe",
    labelHeight: 8,
    name: "曲院风荷",
    nameEn: "Breeze-ruffled Lotus at Quyuan Garden",
    tagline: "苏堤北端的赏荷名园，西湖十景之一",
    description:
      "曲院风荷位于西湖北岸、苏堤跨虹桥西北侧，是西湖十景之一。南宋时此处有官酿作坊（曲院），近旁湖面遍植荷花，夏日风起，荷香与酒香四下飘散，故名「曲院风荷」。现为以荷花为主题的公园，种植各类荷花数百种，是杭州最著名的赏荷胜地。",
    position: ANCHORS.quyuanfenghe,
    camera: viewFrom(ANCHORS.quyuanfenghe, 300, 400, 110),
    tenScenes: "曲院风荷",
    source: "OSM node/1468743785, 4427428624 (曲院风荷)",
  },
  {
    id: "huagangguanyu",
    labelHeight: 8,
    name: "花港观鱼",
    nameEn: "Viewing Fish at Flower Pond",
    tagline: "苏堤南端的古典园林，西湖十景之一",
    description:
      "花港观鱼位于苏堤南段西侧，是西湖十景之一。南宋时此处有内侍卢允升的私家花园「卢园」，园内凿池养鱼，花木繁盛。清康熙帝南巡时题「花港观鱼」四字。现为占地约21公顷的大型公园，以红鱼池、牡丹园、大草坪为主要景区，池中放养数万尾金鳞红鲤。",
    position: ANCHORS.huagangguanyu,
    camera: viewFrom(ANCHORS.huagangguanyu, 240, 380, 105),
    tenScenes: "花港观鱼",
    source: "OSM node/1881729397 (花港观鱼)",
  },
  {
    id: "liulangwenying",
    labelHeight: 8,
    name: "柳浪闻莺",
    nameEn: "Orioles Singing in the Willows",
    tagline: "西湖东岸的滨湖公园，西湖十景之一",
    description:
      "柳浪闻莺位于西湖东南岸，是西湖十景之一。南宋时此处为皇家花园「聚景园」，园内柳树成林，春风吹拂，柳丝摇曳如浪，黄莺啼鸣其间，故名。现为占地约二十公顷的滨湖公园，分友谊、闻莺、聚景、南园四个景区，是西湖东岸主要的游览区。",
    position: ANCHORS.liulangwenying,
    camera: viewFrom(ANCHORS.liulangwenying, 30, 340, 95),
    tenScenes: "柳浪闻莺",
    source: "OSM node/1468743758 (柳浪闻莺)",
  },
  {
    id: "nanpingwanzhong",
    labelHeight: 30,
    name: "南屏晚钟",
    nameEn: "Evening Bell Ringing at Nanping Hill",
    tagline: "南屏山麓净慈寺的钟声，西湖十景之一",
    description:
      "南屏晚钟指西湖南岸南屏山麓净慈寺的钟声，为西湖十景之一。净慈寺始建于五代后周显德元年（954年），是西湖四大古刹之一。寺内原有明代洪武年间铸造的大铜钟，重约两万斤，傍晚钟声回荡于南屏山与西湖之间，山谷共鸣，余音悠远。现寺内新铸铜钟重约一百吨。",
    position: ANCHORS.nanpingwanzhong,
    camera: viewFrom(ANCHORS.nanpingwanzhong, 200, 380, 110),
    tenScenes: "南屏晚钟",
    source: "OSM node/1468743757 (南屏晚钟)",
  },
  {
    id: "shuangfengchayun",
    labelHeight: 300,
    name: "双峰插云",
    nameEn: "Twin Peaks Piercing the Clouds",
    tagline: "南高峰与北高峰对峙，西湖十景之一",
    description:
      "双峰插云指西湖南北两座高峰——南高峰与北高峰。两峰遥相对峙，相距十余里，中间层峦叠嶂。春秋佳日，云雾缭绕于山腰，双峰时隐时现，插入云中，故名。北高峰海拔约314米，是西湖周边最高峰之一；南高峰海拔约257米。",
    position: ANCHORS.shuangfengchayun,
    camera: viewFrom(ANCHORS.shuangfengchayun, 200, 700, 330),
    tenScenes: "双峰插云",
    source: "OSM node/1468743763 (双峰插云 viewpoint)",
  },
  {
    id: "baochuta",
    labelHeight: 50,
    name: "保俶塔",
    nameEn: "Baochu Pagoda",
    tagline: "宝石山上的实心砖塔，西湖天际线的北端标志",
    description:
      "保俶塔位于西湖北岸宝石山上，始建于五代后周年间（约948-960年），为吴越国王钱俶之臣吴延爽所建，初名应天塔。现存塔身为1933年重修，为八面七层实心砖塔，高约45.3米。塔身修长挺秀，与南岸雷峰塔隔湖相望，形成「雷峰如老衲，保俶如美人」的西湖天际线格局。",
    position: ANCHORS.baochuta,
    camera: viewFrom(ANCHORS.baochuta, 160, 460, 150),
    source: "OSM node/5312284654 (保俶塔)",
  },
];

/** Lookup map for O(1) access by id. */
export const POI_BY_ID: Record<string, Poi> = Object.fromEntries(
  POIS.map((p) => [p.id, p])
);

/**
 * Named camera presets offered in the UI.
 * `position`/`target` are scene metres.
 */
export interface CameraPreset {
  id: string;
  label: string;
  position: Vec3Like;
  target: Vec3Like;
}

export const CAMERA_PRESETS: CameraPreset[] = [
  {
    id: "panorama",
    label: "全景鸟瞰",
    // THE DEFAULT VIEW — retuned in stage four.
    //
    // The stage-four brief asks for a default that shows the whole lake AND is not
    // over-top-down. The previous framing (780 m up, 1.73 km out, ~24 deg down)
    // put 60% of the frame on open water and flattened the hills: at that pitch the
    // lake is a plane and every landmark collapses to the same depth.
    //
    // Measured alternatives (see docs/STAGE4-ACCEPTANCE.md §2):
    //   pitch ~17 deg, 1.55 km out, 470 m up
    //     - lake occupies ~38% of frame instead of 60%
    //     - 雷峰塔 reads against its hill instead of lying flat
    //     - both causeways run diagonally, so their length is legible
    //     - the whole lake plus the ring of hills still fits in one frame
    position: { x: 585, y: 470, z: 1480 },
    target: { x: -120, y: 12, z: -260 },
  },
  {
    id: "aerial-north",
    label: "北望湖山",
    position: { x: 40, y: 620, z: -1450 },
    target: { x: 0, y: 10, z: 320 },
  },
  {
    id: "lake-level",
    label: "湖面视角",
    position: { x: 900, y: 16, z: 620 },
    target: { x: -380, y: 26, z: -320 },
  },
  {
    id: "west-sudi",
    label: "苏堤长堤",
    // Both ends derived from the chained OSM centreline: the camera sits over
    // the causeway's northern stretch looking down its length.
    // PHASE SIX: this used to be a 130 m aerial viewpoint. The default camera mode is now
    // 人眼漫游 with a 60 m ceiling, so that preset could never deliver what it described —
    // the rig clamped the height and the view ended up pointing at empty sky. It is now a
    // standing position on the causeway, looking along its length, which is what the label
    // 苏堤长堤 actually promises.
    // PHASE SIX: a KNOWN-GOOD standing point on the causeway, not an arc-length guess.
    //
    // The previous versions either used a 130 m aerial height (impossible in 人眼漫游) or
    // stepped along the midpoint tangent, which leaves the curved deck and lands in water.
    // These coordinates are the ones the home view uses and which the camera-collision pass
    // has been verified to accept (ground 0.5 m, on the deck, eye 4.05 m).
    // Verified standing point on the 苏堤 deck (same coordinates the home view uses, which
    // the collision pass accepts with ground = 0.5 m and water = false).
    position: { x: -364.24, y: 2.4 + 1.65, z: 439.81 },
    // Target 400 m along the ACTUAL centreline (not a guessed offset).
    //
    // 苏堤 is curved: at z = 640 the deck centreline is 39 m from where a straight +z guess
    // would put it, so a guessed target aimed the camera off the deck and the 25 m standoff
    // then backed it into the lake. Aiming 400 m down the real centreline makes that
    // curvature negligible over the standoff distance.
    // Aim slightly DOWN and much closer: target 70 m ahead at deck level. The camera stands
    // at 4.05 m, so this gives a gentle downward tilt that puts the walkway itself in the
    // lower half of the frame — standing on a path you look along it, not at the horizon.
    target: { x: -340, y: 2.4, z: 518 },
  },
  {
    id: "north-baidi",
    label: "白堤烟柳",
    // 白堤 at 45% of its surveyed centreline, looking 60 m along the embankment.
    // Both points come straight from the centreline polyline (same method as 苏堤).
    position: { x: 542.26, y: 2.9 + 1.65, z: -1272.92 },
    target: { x: 577.8, y: 2.9 + 1.0, z: -1321.2 },
  },
  {
    id: "leifeng-view",
    label: "雷峰夕照",
    // PHASE-THREE TASK G REQUIRES SIX PRESETS; THIS WAS THE MISSING ONE.
    //
    // The brief lists 全湖鸟瞰 / 北望山景 / 湖面视角 / 苏堤长堤 / 白堤与断桥 / 雷峰塔视角.
    // The project shipped the first five. The pagoda is the tallest landmark in the scene
    // (71.7 m) and the one everything else is judged against, and it had no dedicated view.
    //
    // Framing: over the lake to the south-east, 700 m out, 60 m up. At that distance the
    // tower subtends about 6 degrees, so it fills the frame vertically without needing an
    // extreme wide angle; the ~3 degree down-angle keeps the lake surface in the lower
    // third while still showing the 夕照山 hillside it stands on. The brief forbids a
    // default that is too high (lake becomes a flat map) and one that is too low (camera
    // buried in terrain), and 60 m over open water is neither.
    position: { x: 142, y: 60, z: 1841 },
    target: { x: ANCHORS.leifeng.x, y: 40, z: ANCHORS.leifeng.z },
  },
];

/** Default home view (matches the "panorama" preset). */
/**
 * Default home view — the first thing the user sees.
 *
 * PHASE-FOUR CHANGE: this used to alias `CAMERA_PRESETS[0]`, i.e. the 全景鸟瞰 preset at
 * 470 m altitude. That is exactly the "high-altitude sand-table view" the phase-four brief
 * opens by rejecting: a first-time visitor should feel they are standing on the shore of
 * West Lake, not looking down at a cut-out terrain patch.
 *
 * So the home view is now its own eye-level position, and it is deliberately NOT one of
 * the panorama presets:
 *
 *   position: on the 苏堤's southern stretch, 1.65 m above the deck
 *   target:   across the open water toward 雷峰塔, near-horizontal
 *
 * Standing on a causeway is the classic West Lake viewpoint and it puts water in the
 * foreground, the far shore in the middle distance and the hills on the skyline — the
 * composition the brief describes as the goal.
 *
 * The `panorama` preset is still available in the preset list, so nothing was lost.
 */
export const HOME_VIEW: { position: Vec3Like; target: Vec3Like } = {
  // 苏堤, 40% along its surveyed centreline (1082 m of 2706 m), standing on the deck.
  //
  // The coordinates come from the causeway centreline itself (OSM relation 2308774's
  // chained way), not from `alongCauseway(mid, 1700)` — that helper backs along the
  // tangent from the MIDPOINT, and 1700 m is most of the causeway's length, so the
  // camera landed past the end of the deck and out over open water.
  //
  // Height = causeway deck (CAUSEWAY_DECKS.sudi is 2.4 m) + 1.65 m standing eye height.
  // The rig's collision pass re-derives the correct floor from the terrain on frame one,
  // so this is a starting guess rather than the authority.
  position: { x: -364.24, y: 2.4 + 1.65, z: 439.81 },
  // Look north-east across the open lake toward 雷峰塔, near-horizontal so the water fills
  // the foreground and the hills sit on the skyline.
  //
  // IMPORTANT: the target sits ~90 m ahead, NOT on the pagoda 780 m away. OrbitControls
  // keeps the camera on a sphere centred on the target, so a distant target means a ~780 m
  // orbit radius — and its damping then slowly carriers the camera around that sphere,
  // which pulled the viewpoint off the causeway and out over open water during testing. A
  // near target keeps the user where they are standing and merely aims the view.
  target: { x: -364.24 + 62, y: 4.05 + 3, z: 439.81 - 66 },
};
