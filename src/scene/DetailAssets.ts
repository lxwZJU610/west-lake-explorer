import * as THREE from "three";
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
  const [tower, grove, forest, entries] = await Promise.all([
    loader.loadAsync("./models/leifeng.glb"),
    loader.loadAsync("./models/grove.glb"),
    loader.loadAsync("./models/forest.glb"),
    Promise.all([...surfaces].map(async (s) => [s, await loadMaps(s)] as const)),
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
  return { tower: tower.scene, grove: grove.scene, ground: maps.get("forest_ground_04")! };
}

// Sample the rendered basin so the exposed rock shares the terrain's actual elevation.
export function detailTerrain(terrain: THREE.Group, assets: Awaited<ReturnType<typeof loadDetails>>) {
  const basin = terrain.getObjectByName("basin");
  const rock = assets.grove.getObjectByName("Outcrop");
  if (!(basin instanceof THREE.Mesh) || !(rock instanceof THREE.Mesh)) return;
  const ground = basin.material as THREE.MeshStandardMaterial;
  Object.assign(ground, assets.ground);
  ground.bumpMap = null;
  ground.normalScale.setScalar(0.48);
  ground.color.setRGB(5, 6.8, 8);
  const { position, normal } = basin.geometry.attributes;
  fillHills(terrain, basin.geometry, ground.map!);
  const matrices: THREE.Matrix4[] = [];
  const transform = new THREE.Object3D();
  let seed = 610;
  const rand = () => ((seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296);
  for (let i = 0; i < position.count; i++) {
    if (position.getY(i) < 48 || normal.getY(i) > 0.965 || rand() > 0.1) continue;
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
function fillHills(terrain: THREE.Group, basin: THREE.BufferGeometry, map: THREE.Texture) {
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
  const crown = new THREE.IcosahedronGeometry(1, 0);
  const { position, normal, uv } = crown.attributes;
  for (let i = 0; i < position.count; ++i) {
    a.fromBufferAttribute(position, i);
    normal.setXYZ(i, a.x * 0.74, a.y + 0.38, a.z * 0.74);
    uv.setXY(i, uv.getX(i) * 26, uv.getY(i) * 26);
    a.multiplyScalar(1 + 0.15 * Math.sin(a.x * 4 + a.z * 7));
    position.setXYZ(i, a.x, a.y, a.z);
  }
  const material = new THREE.MeshStandardMaterial({ map, roughness: 1 });
  // Partition into cullable tiles. Sample every eligible triangle, avoiding a
  // hard cut through the final ridge when one global instance budget fills up.
  const tiles = new Map<string, number[]>();
  const tower = ANCHORS.leifeng;
  for (let i = 0; i < index.count; i += 3) {
    a.fromBufferAttribute(p, index.getX(i));
    const distance = Math.hypot(a.x, a.z);
    if (a.y < 24 || distance > 4250) continue;
    b.fromBufferAttribute(p, index.getX(i + 1)).sub(a);
    c.fromBufferAttribute(p, index.getX(i + 2)).sub(a);
    const area = Math.abs(b.x * c.z - b.z * c.x) / 2;
    const samples = Math.floor(area / (135 + 0.000065 * (distance - 1600) ** 2) + rand());
    for (let j = 0; j < samples; j++) {
      const t = Math.sqrt(rand()), u = rand();
      tree.position.copy(a).addScaledVector(b, t * u).addScaledVector(c, t * (1 - u));
      const { x, y, z } = tree.position;
      const patch = Math.sin(x / 97 + z / 68) + Math.cos(z / 83 - x / 42);
      if (y < 26 + 5 * patch || patch < -1.64 || Math.hypot(x - tower.x, z - tower.z) < 68) continue;
      const radius = 4.5 + 4.2 * rand();
      tree.position.y += radius * 0.49;
      tree.scale.set(radius * 1.28, radius * (0.92 + rand() * 0.55), radius);
      tree.rotation.set(rand() * 0.3, rand() * Math.PI * 2, rand() * 0.25);
      tree.updateMatrix();
      tint.setRGB(0.29 + rand() * 0.14, 0.78 + patch * 0.08, 0.43);
      tint.multiplyScalar(0.55 + rand() * 0.63);
      const key = Math.floor(x / 640) + "," + Math.floor(z / 640);
      let tile = tiles.get(key);
      if (!tile) tiles.set(key, tile = []);
      tile.push(...tree.matrix.elements, tint.r, tint.g, tint.b);
    }
  }
  for (const tile of tiles.values()) {
    const crowns = new THREE.InstancedMesh(crown, material, tile.length / 19);
    crowns.name = "hill-canopy";
    crowns.receiveShadow = true;
    for (let i = 0; i < crowns.count; i++) {
      crowns.setMatrixAt(i, tree.matrix.fromArray(tile, i * 19));
      crowns.setColorAt(i, tint.fromArray(tile, i * 19 + 16));
    }
    terrain.add(crowns);
  }
}
