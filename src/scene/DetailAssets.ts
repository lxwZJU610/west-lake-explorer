import * as THREE from "three";
import { InstanceTiles } from "./InstanceTiles";
import { ANCHORS } from "../config/pois";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

const surfaceNames = {
  Tile: "metal_plate", Copper: "metal_plate", Beam: "metal_plate", Gilt: "metal_plate",
  Stone: "granite_wall", Lime: "grey_plaster", Bark: "bark_willow", Cliff: "mossy_rock",
};
type Maps = Pick<THREE.MeshStandardMaterial, "map" | "normalMap" | "roughnessMap">;

async function loadMaps(surface: string): Promise<Maps> {
  const loader = new THREE.TextureLoader();
  const [map, normalMap, roughnessMap] = await Promise.all(
    ["Diffuse", "nor_gl", "Rough"].map(async (channel) => {
      const t = await loader.loadAsync("./textures/pbr/" + surface + "-" + channel + ".jpg");
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.anisotropy = 4;
      if (surface === "clean_asphalt") t.repeat.setScalar(0.24);
      if (surface === "forest_ground_04") t.repeat.setScalar(1 / 26);
      return t;
    })
  );
  map.colorSpace = THREE.SRGBColorSpace;
  return { map, normalMap, roughnessMap };
}

export async function loadDetails() {
  const loader = new GLTFLoader();
  const surfaces = new Set([...Object.values(surfaceNames), "forest_ground_04"]);
  const [tower, grove, forest, entries, asphalt] = await Promise.all([
    loader.loadAsync("./models/leifeng.glb"),
    loader.loadAsync("./models/grove.glb"),
    loader.loadAsync("./models/forest.glb"),
    Promise.all([...surfaces].map(async (s) => [s, await loadMaps(s)] as const)),
    loadMaps("clean_asphalt").catch(() => null),
  ]);
  const maps = new Map(entries);
  grove.scene.add(forest.scene);
  const configured = new Set<THREE.Material>();
  for (const group of [tower.scene, grove.scene]) {
    group.traverse((mesh) => {
      if (!(mesh instanceof THREE.Mesh)) return;
      mesh.castShadow = mesh.receiveShadow = true;
      const m = mesh.material;
      if (!(m instanceof THREE.MeshStandardMaterial) || configured.has(m)) return;
      configured.add(m);
      const surface = surfaceNames[m.name as keyof typeof surfaceNames];
      if (!surface) return;
      Object.assign(m, maps.get(surface));
      // Compensate for the mean linear reflectance of the tinted source scans.
      if (surface === "metal_plate") m.color.multiply(new THREE.Color(14, 17, 22));
      else if (m.name === "Bark" || m.name === "Cliff") m.color.setScalar(1.2);
      else if (m.name === "Stone") m.color.setRGB(1.55, 2.18, 3.46);
      else m.color.multiplyScalar(3);
      m.roughness = m.name === "Gilt" ? 0.64 : 1;
      m.normalScale.setScalar(0.62);
    });
  }
  return { asphalt, tower: tower.scene, grove: grove.scene, ground: maps.get("forest_ground_04")! };
}

// Sample the rendered basin so the exposed rock shares the terrain's actual elevation.
type Occupied = (x: number, z: number) => boolean;

export function detailTerrain(terrain: THREE.Group, assets: Awaited<ReturnType<typeof loadDetails>>, occupied?: Occupied) {
  if (assets.asphalt) {
    for (const name of ["sudi", "baidi", "gushanRoad"]) {
      const deck = terrain.getObjectByName("causeway-" + name);
      if (!(deck instanceof THREE.Mesh)) continue;
      const width: number = deck.userData.pavedWidth;
      const material = new THREE.MeshStandardMaterial({
        ...assets.asphalt, vertexColors: true, roughness: 1, side: THREE.DoubleSide,
      });
      material.name = "weathered-asphalt";
      material.normalScale.setScalar(0.55);
      const uv = deck.geometry.attributes.uv;
      const colors = new THREE.BufferAttribute(new Float32Array(uv.count * 3), 3);
      for (let i = 0; i < uv.count; i++) {
        const y = uv.getY(i);
        const value = 1.68 + 0.2 * Math.sin(y * 0.092) + 0.13 * Math.cos(y * 0.32 + uv.getX(i));
        colors.setXYZ(i, value, value, value * 0.95);
      }
      deck.geometry.setAttribute("color", colors);
      material.onBeforeCompile = shader => {
        shader.uniforms.deckWidth = { value: width };
        shader.fragmentShader = "uniform float deckWidth;\n" + shader.fragmentShader.replace(
          "#include <map_fragment>", `#include <map_fragment>
          vec2 road = vMapUv / 0.24;
          float edge = min(road.x, deckWidth - road.x);
          float joint = smoothstep(0.002, 0.017, abs(fract(road.y / 0.68) - 0.5));
          float wear = sin(road.y * 0.53 + road.x) + sin(road.y * 1.24);
          diffuseColor.rgb *= 0.76 + 0.24 * smoothstep(0.18, 0.77 + 0.1 * wear, edge);
          float seam = smoothstep(0.0, 0.015, abs(edge - 0.19));
          vec3 curb = (0.16 + 0.015 * wear) * vec3(1.0, 0.98, 0.89) * (0.63 + joint * 0.37);
          diffuseColor.rgb = mix(curb, diffuseColor.rgb, smoothstep(0.18, 0.20, edge)) * (0.6 + seam * 0.4);`
        );
      };
      deck.material = material;
    }
  }
  const basin = terrain.getObjectByName("basin");
  const rock = assets.grove.getObjectByName("Outcrop");
  if (!(basin instanceof THREE.Mesh) || !(rock instanceof THREE.Mesh)) return;
  // Share the existing scanned rock maps instead of loading a second copy.
  const stones = terrain.getObjectByName("shoreline-rocks");
  if (stones instanceof THREE.InstancedMesh) {
    const surface = stones.material as THREE.MeshStandardMaterial;
    surface.map = rock.material.map;
    surface.normalMap = rock.material.normalMap;
    surface.roughnessMap = rock.material.roughnessMap;
    surface.bumpMap = null;
    surface.normalScale.setScalar(0.74);
    surface.color.setRGB(1.46, 1.38, 1.55);
  }
  const bank = terrain.getObjectByName("shore-bank");
  if (bank instanceof THREE.Mesh) {
    const p = bank.geometry.attributes.position;
    const uv = new THREE.BufferAttribute(new Float32Array(p.count * 2), 2);
    for (let i = 0; i < p.count; i++) {
      uv.setXY(i, p.getX(i) * 7, -p.getZ(i) * 7);
    }
    bank.geometry.setAttribute("uv", uv);
    const surface = bank.material as THREE.MeshStandardMaterial;
    Object.assign(surface, assets.ground);
    surface.color.setRGB(5.7, 6.3, 8.2);
    surface.normalScale.setScalar(0.55);
    surface.bumpMap = null;
  }
  const ground = basin.material as THREE.MeshStandardMaterial;
  Object.assign(ground, assets.ground);
  ground.bumpMap = null;
  ground.normalScale.setScalar(0.48);
  ground.color.setRGB(5, 6.8, 8);
  const { position, normal } = basin.geometry.attributes;
  fillHills(terrain, basin.geometry, ground.map!, occupied);
  const matrices: THREE.Matrix4[] = [];
  const transform = new THREE.Object3D();
  let seed = 610;
  const rand = () => ((seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296);
  for (let i = 0; i < position.count; i++) {
    if (position.getY(i) < 48 || normal.getY(i) > 0.965 || rand() > 0.1) continue;
    if (occupied?.(position.getX(i), position.getZ(i))) continue;
    const size = 3 + rand() * 7;
    transform.position.fromBufferAttribute(position, i);
    transform.position.y -= size * 0.28;
    transform.rotation.set(rand() * 0.4, Math.atan2(normal.getX(i), normal.getZ(i)), rand() * 0.35);
    transform.scale.set(size * 1.4, size, size);
    transform.updateMatrix();
    matrices.push(transform.matrix.clone());
  }
  if (!matrices.length) return;
  const rocks = new THREE.InstancedMesh(rock.geometry, rock.material, matrices.length);
  rocks.name = "mountain-outcrops";
  rocks.receiveShadow = true;
  matrices.forEach((m, i) => rocks.setMatrixAt(i, m));
  terrain.add(rocks);
}

// Fill the gaps between individual trees with a continuous upper canopy on steep hills.
// Sampling triangles in proportion to their area keeps density independent of grid resolution.
function fillHills(terrain: THREE.Group, basin: THREE.BufferGeometry, map: THREE.Texture, occupied?: Occupied) {
  const index = basin.index;
  if (!index) return;
  const p = basin.attributes.position;
  const rand = (() => {
    let seed = 719;
    return () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  })();
  const a = new THREE.Vector3(), b = a.clone(), c = a.clone();
  const tree = new THREE.Object3D();
  const tint = new THREE.Color();
  // A low, irregular canopy with a dark skirt and overlapping, sunlit tips.
  // Distort the shared shape per instance so neighbouring crowns never line up.
  const crown = new THREE.SphereGeometry(1, 8, 4);
  const { position, normal, uv } = crown.attributes;
  const colors = new THREE.BufferAttribute(new Float32Array(position.count * 3), 3);
  for (let i = 0; i < position.count; ++i) {
    a.fromBufferAttribute(position, i);
    const k = 0.44 + (a.y + 1) * 0.35;
    colors.setXYZ(i, k * (1 + 0.14 * a.y), k, k * (1 - 0.17 * a.y));
    normal.setXYZ(i, a.x * 0.8, a.y + 0.34, a.z * 0.8);
    uv.setXY(i, uv.getX(i) * 52, uv.getY(i) * 26);
    const lobe = Math.sin(a.x * 7 + a.z * 4) * Math.cos(a.z * 8 - a.y * 3);
    position.setXYZ(i, a.x * (1 + lobe * 0.22), a.y + lobe * 0.27, a.z * (1 + lobe * 0.15));
  }
  crown.setAttribute("color", colors);
  const material = new THREE.MeshStandardMaterial({ map, roughness: 1, vertexColors: true });
  material.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader.replace("#include <begin_vertex>", `
      #include <begin_vertex>
      #ifdef USE_INSTANCING
        float phase = dot(instanceMatrix[3].xz, vec2(0.23, 0.19));
        float lobes = sin(phase + position.x * 6.4 + position.z * 3.8);
        transformed.y += lobes * 0.19 + position.x * sin(phase) * 0.24;
        transformed.xz *= 1.0 + 0.17 * cos(lobes * 2.7 + phase);
      #endif
    `);
  };
  // Partition into cullable tiles. Sample every eligible triangle, avoiding a
  // hard cut through the final ridge when one global instance budget fills up.
  const tiles = new InstanceTiles(640);
  const tower = ANCHORS.leifeng;
  for (let i = 0; i < index.count; i += 3) {
    a.fromBufferAttribute(p, index.getX(i));
    const distance = Math.hypot(a.x, a.z);
    if (a.y < 15 || distance > 4250) continue;
    b.fromBufferAttribute(p, index.getX(i + 1)).sub(a);
    c.fromBufferAttribute(p, index.getX(i + 2)).sub(a);
    const area = Math.abs(b.x * c.z - b.z * c.x) / 2;
    const samples = Math.floor(area / (135 + 0.000065 * (distance - 1600) ** 2) + rand());
    for (let j = 0; j < samples; j++) {
      const t = Math.sqrt(rand()), u = rand();
      tree.position.copy(a).addScaledVector(b, t * u).addScaledVector(c, t * (1 - u));
      const { x, y, z } = tree.position;
      const patch = Math.sin(x / 97 + z / 68) + Math.cos(z / 83 - x / 42);
      const forestEdge = 20 + 6 * patch + 3 * Math.sin(x / 19 + z / 28);
      if (occupied?.(x, z) || y < forestEdge || patch < -1.81 || Math.hypot(x - tower.x, z - tower.z) < 68) continue;
      const radius = (4.7 + 4.5 * rand()) * (1 + 0.09 * patch);
      tree.position.y += radius * 0.31;
      tree.scale.set(radius * 1.46, radius * (0.47 + rand() * 0.49), radius * 1.09);
      tree.rotation.set(rand() * 0.3, rand() * Math.PI * 2, rand() * 0.25);
      tint.setRGB(0.43 + rand() * 0.2 + patch * 0.065, 0.89 + patch * 0.08, 0.43 + 0.035 * patch);
      tint.multiplyScalar(0.69 + rand() * 0.49);
      tiles.add(tree, tint);
    }
  }
  tiles.build(terrain, "hill-canopy", crown, material);
}
