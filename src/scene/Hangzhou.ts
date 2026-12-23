import * as THREE from "three";
import type { TerrainResult } from "../terrain/Terrain";
import { buildGroundSampler } from "../vegetation/placement";

type Building = [number, string, string, number, string, number[]];
type Road = [number, string, string, number, number[]];
type CityData = { buildings: Building[]; roads: Road[] };
type P = THREE.Vector2;

export async function loadCity(): Promise<CityData> {
  const result = await fetch("./models/hangzhou.json");
  if (!result.ok) throw new Error("City data HTTP " + result.status);
  return result.json();
}

// Window bays are baked once so distant glass and masonry filter into the skyline.
function facadeMap(glass: boolean) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 512;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = glass ? "#98a8ae" : "#e2ded4";
  ctx.fillRect(0, 0, 512, 512);
  for (let i = 0; i < 16; i++) {
    const y = i * 32;
    ctx.fillStyle = glass ? "#647882" : "#bbb6aa";
    ctx.fillRect(0, y, 512, 3);
    for (let j = 0; j < 16; j++) {
      const x = j * 32;
      const tone = (i * 37 + j * 53 + i * j) % 36;
      ctx.fillStyle = "rgb(" + (90 + tone) + "," + (111 + tone) + "," + (125 + tone) + ")";
      ctx.fillRect(x + (glass ? 1 : 6), y + 5, glass ? 30 : 20, glass ? 26 : 17);
      ctx.fillStyle = "rgba(255,255,255,0.4)";
      ctx.fillRect(x + 15, y + 5, 1, glass ? 26 : 17);
    }
  }
  const map = new THREE.CanvasTexture(canvas);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  return map;
}

// Use independent face vertices for crisp corners and metre-scaled windows.
class Batch {
  xyz: number[] = [];
  colors: number[] = [];
  uv: number[] = [];
  indices: number[] = [];

  vertex(p: P, height: number, tint: THREE.Color, u = 0, v = 0, shade = 1) {
    this.xyz.push(p.x, height, p.y);
    this.colors.push(tint.r * shade, tint.g * shade, tint.b * shade);
    this.uv.push(u / 48, v / 56);
  }

  quad(a: P, b: P, c: P, d: P, ya: number, yb: number, yc: number, yd: number,
       tint: THREE.Color, v = 0, wall = false) {
    const start = this.xyz.length / 3;
    const length = wall ? Math.max(1, Math.round(a.distanceTo(b) / 3)) * 3 : a.distanceTo(b);
    const shade = wall && !v ? 0.57 : 1;
    this.vertex(a, ya, tint, 0, v, shade);
    this.vertex(b, yb, tint, length, v, shade);
    this.vertex(c, yc, tint, length, v + yc - yb);
    this.vertex(d, yd, tint, 0, v + yd - ya);
    this.indices.push(start, start + 1, start + 2, start, start + 2, start + 3);
  }

  roof(ring: P[], y: number, tint: THREE.Color) {
    const start = this.xyz.length / 3;
    for (const p of ring) this.vertex(p, y, tint);
    for (const [a,b,c] of THREE.ShapeUtils.triangulateShape(ring, [])) {
      this.indices.push(start + a, start + c, start + b);
    }
  }

  flush(parent: THREE.Group, name: string, material: THREE.Material) {
    if (!this.indices.length) return;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.xyz, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(this.colors, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(this.uv, 2));
    g.setIndex(this.indices);
    g.computeVertexNormals();
    const mesh = new THREE.Mesh(g, material);
    mesh.name = name;
    mesh.receiveShadow = true;
    parent.add(mesh);
  }
}

function unpack(points: number[]) {
  const ring: P[] = [];
  for (let i = 0; i < points.length; i += 2) {
    ring.push(new THREE.Vector2(points[i] / 10, points[i + 1] / 10));
  }
  return ring;
}

// Keep trees off building lots and street surfaces. The grid is only used for
// planting exclusions, never for the rendered footprint.
function landUse() {
  const grid = new Set<number>();
  const cell = 6;
  const key = (i: number, j: number) => i + j * 8192;
  return {
    cover(x: number, z: number, radiusX: number, radiusZ = radiusX) {
      for (let i = Math.floor((x - radiusX) / cell); i <= (x + radiusX) / cell; i++) {
        for (let j = Math.floor((z - radiusZ) / cell); j <= (z + radiusZ) / cell; j++) {
          grid.add(key(i, j));
        }
      }
    },
    occupied: (x: number, z: number) => grid.has(key(Math.floor(x / cell), Math.floor(z / cell))),
  };
}

function join(walls: Batch, lo: P[], hi: P[], y: number, top: number, tint: THREE.Color, v = 0) {
  for (let i = 0; i < lo.length; i++) {
    const j = (i + 1) % lo.length;
    walls.quad(lo[i], lo[j], hi[j], hi[i], y, y, top, top, tint, v, true);
  }
}

// Profile details are illustrative. Footprint centres and top heights come
// from the dataset. Towers on shared podiums use approximate offsets.
function landmark(id: number, center: P, base: number, height: number, glass: Batch, solid: Batch) {
  const tint = new THREE.Color(0xc9deec);
  const tower = (dx: number, dz: number, start: number, rx: number, rz: number, twist = 0) => {
    let last: P[] = [];
    const globe = id === 626838544;
    const steps = globe ? 16 : twist ? 12 : 1;
    for (let k = 0; k <= steps; k++) {
      const t = k / steps;
      const y = start + t * (height - start);
      const r = globe ? Math.sqrt(Math.max(0.0001, 1 - ((y - 42.5) / 42.5) ** 2)) :
        1 + (twist ? 0.10 * Math.sin(t * Math.PI) - t * 0.19 : 0);
      const ring = Array.from({length: globe || twist ? 24 : 8}, (_, i) => {
        const a = (i + 0.5) * Math.PI * 2 / (globe || twist ? 24 : 8);
        const angle = twist * (t - 0.5);
        const u = Math.cos(a) * rx * r, v = Math.sin(a) * rz * r;
        return new THREE.Vector2(center.x + dx + u * Math.cos(angle) - v * Math.sin(angle),
          center.y + dz + u * Math.sin(angle) + v * Math.cos(angle));
      });
      if (k) {
        const rise = (height - start) / steps;
        join(globe ? solid : glass, last, ring, base + y - rise, base + y,
          globe ? new THREE.Color(0xc5a05b) : tint, y - rise);
      }
      last = ring;
    }
    solid.roof(last, base + height, tint);
  };
  if (id === 513264350) {
    tower(-23, -46, 60, 37, 28, 1.45);
    tower(24, 45, 60, 37, 28, -1.45);
    return 60;
  }
  if (id === 1071415098) {
    tower(-38, -4, 33, 31, 29);
    tower(36, 26, 33, 30, 28);
    return 33;
  }
  if (id === 626838544) {
    tower(0, 15, 12, 42.5, 42.5);
    return 12;
  }
  if (id === 331537617) {
    tower(0, 0, 25, 32, 30);
    return 25;
  }
  return height;
}

export function buildCity(terrain: TerrainResult, data: CityData) {
  const city = new THREE.Group();
  city.name = "hangzhou-city";
  const land = landUse();
  const ground = buildGroundSampler(terrain, true);
  const tiles = new Map<string, Batch[]>();
  const batches = (x: number, z: number) => {
    const key = Math.floor(x / 1600) + "," + Math.floor(z / 1600);
    let tile = tiles.get(key);
    if (!tile) tiles.set(key, tile = [new Batch(), new Batch(), new Batch()]);
    return tile;
  };
  const box = new THREE.Box2();
  const center = new THREE.Vector2();
  const size = center.clone();
  const tint = new THREE.Color();
  const roof = new THREE.Color();
  let buildings = 0, segments = 0;
  const palette = [0xe8ded0, 0xb8b6ab, 0xab9481, 0xd3be9c, 0xbfa493, 0xbac7cb, 0x99847c];

  for (const [id,, kind, height, source, points] of data.buildings) {
    const ring = unpack(points);
    box.setFromPoints(ring).getCenter(center);
    box.getSize(size);
    const { x, y:z } = center;
    if (terrain.lakeInsideAt(x, z) || size.x > 350 || size.y > 350) continue;
    if (terrain.shoreDistanceAt(x, z) < 80 && ring.some(p => terrain.isWaterAt(p.x, p.y))) continue;
    if (!THREE.ShapeUtils.isClockWise(ring)) ring.reverse();
    const base = ground.heightAt(x, z);
    if (!Number.isFinite(base)) continue;
    const [stone, glass, solid] = batches(x, z);
    const h = source === "reference" ? landmark(id, center, base, height, glass, solid) : height;
    const glazed = h > 65 || kind === "office" || (h > 21 && id % 5 === 0);
    tint.setHex(glazed ? (id % 2 ? 0xc9dce4 : 0x9db4bf) : palette[id % palette.length]);
    roof.setHex(h < 14 && id % 4 === 0 ? 0x86675a : 0x949692).multiplyScalar(0.74 + (id % 13) * 0.028);
    // Extend the skirt below the lowest corner so sloping sites have no gaps.
    let floor = base;
    for (const p of ring) floor = Math.min(floor, ground.heightAt(p.x, p.y));
    // Keep roof detail inside convex footprints and within the recorded height.
    const regular = ring.length >= 4 && ring.length <= 8 && ring.every((p, i) => {
      const prev = ring[(i + ring.length - 1) % ring.length], next = ring[(i + 1) % ring.length];
      return (p.x - prev.x) * (next.y - p.y) <= (p.y - prev.y) * (next.x - p.x);
    });
    const pitched = regular && h <= 15 && id % 4 !== 0;
    const penthouse = regular && h > 17 && source !== "reference" && Math.min(size.x, size.y) > 16 && id % 3 !== 0;
    const rise = pitched ? Math.min(2.4, h * 0.19) : penthouse ? 2.8 : 0;
    const eave = base + h - rise;
    join(glazed ? glass : stone, ring, ring, floor - 1.2, eave, tint);
    if (!pitched) solid.roof(ring, eave, roof);
    if (rise) {
      const centroid = ring.reduce((sum, p) => sum.add(p), new THREE.Vector2()).divideScalar(ring.length);
      const cap = ring.map(p => p.clone().lerp(centroid, pitched ? 0.78 : 0.6 + (id % 4) * 0.06));
      if (pitched) roof.setHex(id % 5 ? 0x535658 : 0x905e48);
      join(solid, pitched ? ring : cap, cap, eave, base + h, pitched ? roof : tint);
      solid.roof(cap, base + h, roof);
    }
    land.cover(x, z, size.x / 2 + 1, size.y / 2 + 1);
    buildings++;
  }

  const avenues: P[] = [];
  const asphalt = new THREE.Color(0x636463);
  const sidewalk = new THREE.Color(0x9a958b);
  const stripe = new THREE.Color(0xbbb7a4);
  const at = (p: P) => ground.heightAt(p.x, p.y) + 0.13;
  for (const [id,, type, width, points] of data.roads) {
    const line = unpack(points);
    const half = width / 2;
    let spacing = id % 15;
    // Share bounded miter offsets at bends, including both pavement edges.
    const normals = line.slice(1).map((b, i) =>
      new THREE.Vector2(line[i].y - b.y, b.x - line[i].x).normalize());
    const offsets = line.map((_, i) => {
      const before = normals[i - 1], after = normals[i];
      if (!before || !after) return before ?? after;
      const bisector = before.clone().add(after).normalize();
      return bisector.divideScalar(Math.max(0.6, bisector.dot(after)));
    });
    for (let i = 1; i < line.length; i++) {
      const a = line[i-1], b = line[i];
      const length = a.distanceTo(b);
      if (length < 0.2 || length > 800) continue;
      const n = Math.ceil(length / 9);
      for (let j = 0; j < n; j++) {
        const start = a.clone().lerp(b, j / n);
        const end = a.clone().lerp(b, (j + 1) / n);
        const mid = start.clone().lerp(end, 0.5);
        spacing += length / n;
        if (Math.abs(mid.x) > 5400 || Math.abs(mid.y) > 5300 ||
            terrain.lakeInsideAt(mid.x, mid.y) || terrain.shoreDistanceAt(mid.x, mid.y) < half + 1) continue;
        const surface = batches(mid.x, mid.y)[2];
        const startNormal = j === 0 ? offsets[i - 1] : normals[i - 1];
        const endNormal = j === n - 1 ? offsets[i] : normals[i - 1];
        const strip = (u: number, v: number, color: THREE.Color, lift: number) => {
          const p = start.clone().addScaledVector(startNormal, u), q = end.clone().addScaledVector(endNormal, u);
          const r = end.clone().addScaledVector(endNormal, v), s = start.clone().addScaledVector(startNormal, v);
          surface.quad(p, q, r, s, at(p) + lift, at(q) + lift, at(r) + lift, at(s) + lift, color);
        };
        strip(-half, half, type === "pedestrian" ? sidewalk : asphalt, 0);
        if (width >= 8) {
          strip(-half - 1.2, -half, sidewalk, 0.06);
          strip(half, half + 1.2, sidewalk, 0.06);
          if (width >= 11) strip(-0.09, 0.09, stripe, 0.05);
        }
        land.cover(mid.x, mid.y, half + 1.5);
        if (spacing >= 16 && width >= 7 && mid.x > 1150 && mid.x < 3400 && Math.abs(mid.y) < 2600) {
          spacing %= 16;
          for (const side of [-1, 1]) {
            avenues.push(mid.clone().addScaledVector(normals[i - 1], side * (half + 7)));
          }
        }
        segments++;
      }
    }
  }
  const materials = [facadeMap(false), facadeMap(true), null].map(map =>
    new THREE.MeshLambertMaterial({ map, vertexColors: true, side: THREE.DoubleSide }));
  for (const tile of tiles.values()) {
    tile.forEach((batch, i) => batch.flush(city, ["city-masonry","city-glass","city-streets-roofs"][i], materials[i]));
  }
  terrain.avenueTrees = avenues.filter(p => !land.occupied(p.x, p.y)).map(p => [p.x, p.y]);
  // Fade lawn into muted paving near dense blocks. Retain the original
  // shoreline colour and leave isolated hill buildings surrounded by green.
  const basin = terrain.group.getObjectByName("basin");
  if (basin instanceof THREE.Mesh) {
    const { position, color } = basin.geometry.attributes;
    const pavement = new THREE.Color(0xb2a892);
    for (let i = 0; i < position.count; i++) {
      const x = position.getX(i), z = position.getZ(i);
      if (x < 1150 || position.getY(i) < 0.5 || position.getY(i) > 35 || terrain.shoreDistanceAt(x, z) < 30) continue;
      let density = 0;
      for (const dx of [-22, 0, 22]) for (const dz of [-22, 0, 22]) {
        if (land.occupied(x + dx, z + dz)) density++;
      }
      if (density < 3) continue;
      tint.fromBufferAttribute(color, i).lerp(pavement, (density - 2) * 0.125);
      color.setXYZ(i, tint.r, tint.g, tint.b);
    }
    color.needsUpdate = true;
  }
  city.userData = { buildings, segments };
  terrain.group.add(city);
  terrain.urbanAt = land.occupied;
  const dispose = terrain.dispose;
  terrain.dispose = () => {
    city.traverse(obj => { if (obj instanceof THREE.Mesh) obj.geometry.dispose(); });
    for (const m of materials) { m.map?.dispose(); m.dispose(); }
    dispose();
  };
}
