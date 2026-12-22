import * as THREE from "three";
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
  const [tower, grove, entries] = await Promise.all([
    loader.loadAsync("./models/leifeng.glb"),
    loader.loadAsync("./models/grove.glb"),
    Promise.all([...surfaces].map(async (s) => [s, await loadMaps(s)] as const)),
  ]);
  const maps = new Map(entries);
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
