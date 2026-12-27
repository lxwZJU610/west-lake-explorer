import * as THREE from "three";
import { InstanceTiles } from "./InstanceTiles";
import { landmarkSurface } from "../vegetation/placement";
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
  const [tower, grove, forest, entries, asphalt, yingbo] = await Promise.all([
    loader.loadAsync("./models/leifeng.glb"),
    loader.loadAsync("./models/grove.glb"),
    loader.loadAsync("./models/forest.glb"),
    Promise.all([...surfaces].map(async (s) => [s, await loadMaps(s)] as const)),
    loadMaps("clean_asphalt").catch(() => null),
    loader.loadAsync("./models/yingbo-bridge-study.glb").then(({ scene }) => {
      if (!scene.getObjectByName("body") || !scene.getObjectByName("deck-Paving")) {
        throw new Error("Incomplete Yingbo bridge");
      }
      return scene;
    }).catch(error => {
      console.warn("Using procedural Yingbo bridge", error);
      return undefined;
    }),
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
  return { asphalt, yingbo, tower: tower.scene, grove: grove.scene, ground: maps.get("forest_ground_04")! };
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
  const surface = landmarkSurface(terrain);
  fillHills(terrain, basin.geometry, surface, occupied);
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
  // Cluster weathered outcrops against the downslope foot of the stone terrace.
  const anchor = ANCHORS.baochuta;
  const summit = surface(anchor.x, anchor.z);
  for (let i = 0; i < 32; i++) {
    const angle = i * 2.4;
    const r = 9.6 + rand() * 5;
    const x = anchor.x + r * Math.cos(angle), z = anchor.z + r * Math.sin(angle);
    const h = surface(x, z);
    if (!Number.isFinite(h) || h >= summit - 0.6) continue;
    const size = 1.7 + rand() * 2.1;
    transform.position.set(x, h + size * 0.14, z);
    transform.scale.set(size * 1.28, Math.min(size, summit - h), size * 0.91);
    transform.rotation.set(rand() * 0.36, -angle + 1.5, rand() * 0.32);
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

// Bake shaded branch clusters once. The alpha silhouette survives mipmapping
// because smaller leaves overlap a dense core, tapering towards each twig.
function leafSpray() {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 512;
  const ctx = canvas.getContext("2d")!;
  let seed = 713;
  const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  for (let i = 0; i < 235; i++) {
    const angle = i * 2.4;
    const r = 187 * Math.sqrt(rand()) * (0.86 + 0.13 * Math.cos(angle * 7));
    const x = 256 + Math.cos(angle) * r, y = 262 + Math.sin(angle) * r;
    const light = 69 + 36 * rand() + (256 - y) * 0.11;
    for (let k = 0; k < 132; k++) {
      const a = rand() * Math.PI * 2, d = 57 * Math.sqrt(rand());
      const value = Math.floor(light + 39 * rand() - 0.51 * Math.sin(a) * d);
      ctx.fillStyle = "rgb(" + value + "," + value + "," + (value + 5) + ")";
      ctx.beginPath();
      ctx.ellipse(x + Math.cos(a) * d, y + Math.sin(a) * d, 4 + 5 * rand(), 3 + 2 * rand(), a, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  return map;
}

// Stagger the leaf fans around a central leader. Sloping upper fans close
// gaps from aerial viewpoints while steep outer fans break the ridge line.
function forestCrown() {
  const xyz: number[] = [], normals: number[] = [], uv: number[] = [], colors: number[] = [], indices: number[] = [];
  for (let i = 0; i < 15; i++) {
    const angle = i * 2.4, x = Math.cos(angle), z = Math.sin(angle);
    const reach = i < 8 ? 0.61 : i < 13 ? 0.32 : 0.05;
    const y = 0.65 - reach * 1.2 + 0.16 * Math.sin(i * 5);
    const tilt = i < 8 ? 0.28 : i < 13 ? 0.65 : 1.32;
    const size = 0.68 + Math.cos(i * 7) * 0.12;
    for (const [u, v] of [[-1,-1],[1,-1],[1,1],[-1,1]]) {
      const radial = reach - v * Math.sin(tilt) * size;
      xyz.push(x * radial - z * u * size, y + v * size * Math.cos(tilt), z * radial + x * u * size);
      normals.push(x * Math.cos(tilt), Math.sin(tilt), z * Math.cos(tilt));
      uv.push((u + 1) / 2, (v + 1) / 2);
      const light = 0.77 + y * 0.42 + v * 0.31;
      colors.push(light * (1 + 0.12 * v), light, light * (1 - 0.09 * v));
    }
    const n = i * 4;
    indices.push(n, n + 2, n + 1, n, n + 3, n + 2);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(xyz, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  g.setIndex(indices);
  return g;
}

// Fill the gaps between individual trees with a continuous upper canopy on steep hills.
// Sampling triangles in proportion to their area keeps density independent of grid resolution.
function fillHills(terrain: THREE.Group, basin: THREE.BufferGeometry, surface: ReturnType<typeof landmarkSurface>, occupied?: Occupied) {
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
  const crown = forestCrown();
  const material = new THREE.MeshLambertMaterial({
    map: leafSpray(), vertexColors: true, alphaTest: 0.32, side: THREE.DoubleSide,
  });
  crown.addEventListener("dispose", () => material.map?.dispose());
  // Only the multisampled canvas can use a binary coverage mask. Keep the
  // original discard for reflections and other offscreen targets.
  let canvasMSAA: boolean | undefined;
  material.onBeforeRender = (renderer, _scene, camera) => {
    // Only the aerial view benefits consistently from the small leaf triangles.
    const canvas = renderer.getRenderTarget() === null;
    // Exercise the aerial pipeline on the first visible tile. Linking alone
    // leaves driver work until first use. No extra geometry is submitted.
    const firstTile = canvas && canvasMSAA === undefined;
    if (firstTile) {
      const gl = renderer.getContext();
      canvasMSAA = gl.getParameter(gl.SAMPLES) > 1;
    }
    const binary = canvas && canvasMSAA === true && (firstTile || camera.position.y >= 400);
    if (material.alphaToCoverage !== binary) {
      material.alphaToCoverage = binary;
      material.needsUpdate = true;
    }
  };
  material.onBeforeCompile = shader => {
    // Match alphaTest exactly. Three's default smooth coverage would soften
    // the leaves and change their silhouette at distance.
    if (material.alphaToCoverage) {
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <alphatest_fragment>",
        "diffuseColor.a = step(alphaTest, diffuseColor.a);"
      );
    }
    shader.fragmentShader = shader.fragmentShader.replace("#include <normal_fragment_begin>", `
      #include <normal_fragment_begin>
      vec3 up = mat3(viewMatrix) * vec3(0.0, 1.0, 0.0);
      normal = normalize(mix(normal * faceDirection, up, 0.44));`);
    shader.vertexShader = shader.vertexShader.replace("#include <begin_vertex>", `
      #include <begin_vertex>
      #ifdef USE_INSTANCING
        float phase = dot(instanceMatrix[3].xz, vec2(0.23, 0.19));
        float lobes = sin(phase + position.x * 6.4 + position.z * 3.8);
        transformed.y += lobes * 0.11 + position.x * sin(phase) * 0.18;
        transformed.xz *= 1.0 + 0.10 * cos(lobes * 2.7 + phase);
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
    if (distance > 4250) continue;
    b.fromBufferAttribute(p, index.getX(i + 1)).sub(a);
    c.fromBufferAttribute(p, index.getX(i + 2)).sub(a);
    if (a.y + Math.max(0, b.y, c.y) < 9) continue;
    const area = Math.abs(b.x * c.z - b.z * c.x) / 2;
    const samples = Math.floor(area / (119 + 0.000055 * (distance - 1600) ** 2) + rand());
    for (let j = 0; j < samples; j++) {
      const t = Math.sqrt(rand()), u = rand();
      tree.position.copy(a).addScaledVector(b, t * u).addScaledVector(c, t * (1 - u));
      const { x, z } = tree.position;
      const y = surface(x, z, tree.position.y);
      const patch = Math.sin(x / 97 + z / 68) + Math.cos(z / 83 - x / 42);
      const forestEdge = 12 + 2.4 * patch + 2 * Math.sin(x / 19 + z / 28);
      const clearance = Math.hypot(x - ANCHORS.baochuta.x, z - ANCHORS.baochuta.z) - 9.8;
      if (clearance < 1.8) continue;
      if (occupied?.(x, z) || y < forestEdge || Math.hypot(x - tower.x, z - tower.z) < 68) continue;
      const radius = Math.min(clearance * 0.75, (5.1 + 4.9 * rand()) * (1 + 0.055 * patch));
      tree.position.y = y + radius * 0.31;
      tree.scale.set(radius * 1.46, radius * (0.47 + rand() * 0.49), radius * 1.09);
      tree.rotation.set(rand() * 0.3, rand() * Math.PI * 2, rand() * 0.25);
      tint.setRGB(0.45 + rand() * 0.17 + patch * 0.05, 0.79 + patch * 0.05, 0.36 + 0.035 * patch);
      tint.multiplyScalar(0.75 + rand() * 0.38);
      tiles.add(tree, tint);
    }
  }
  // Low plants at the edge of the rock terrace, with openings between clumps.
  const bao = ANCHORS.baochuta;
  const summit = surface(bao.x, bao.z);
  for (let i = 0; i < 115; i++) {
    const angle = i * 2.4;
    const radius = 10.5 + rand() * 11;
    const x = bao.x + radius * Math.cos(angle), z = bao.z + radius * Math.sin(angle);
    const h = surface(x, z);
    if (!Number.isFinite(h) || occupied?.(x, z) || Math.sin(angle * 5) + rand() < -0.6) continue;
    const size = 1.4 + rand() * 1.9;
    const ledge = Math.max(0, 1 - (radius - 10.5) / 4);
    tree.position.set(x, h + ledge * Math.max(0, summit - h - 1) + 0.3 * size, z);
    tree.scale.set(size * 1.3, size * 0.87, size);
    tree.rotation.set(0, angle, rand() * 0.24);
    tint.setRGB(0.36 + rand() * 0.26, 0.62 + rand() * 0.22, 0.27);
    tiles.add(tree, tint);
  }
  tiles.build(terrain, "hill-canopy", crown, material);
}
