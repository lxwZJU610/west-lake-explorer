import * as THREE from "three";

// One world matrix and linear tint per plant or stone. Group nearby instances
// for frustum culling without allocating an Object3D per instance.
export class InstanceTiles {
  private readonly tiles = new Map<string, number[]>();
  constructor(private readonly width: number) {}

  add(transform: THREE.Object3D, tint: THREE.Color): void {
    const { x, z } = transform.position;
    const key = Math.floor(x / this.width) + "," + Math.floor(z / this.width);
    let tile = this.tiles.get(key);
    if (!tile) this.tiles.set(key, tile = []);
    transform.updateMatrix();
    tile.push(...transform.matrix.elements, tint.r, tint.g, tint.b);
  }

  build(parent: THREE.Group, name: string, geometry: THREE.BufferGeometry,
        material: THREE.Material, range = Infinity): void {
    const matrix = new THREE.Matrix4();
    const tint = new THREE.Color();
    const stride = 16 + 3;
    for (const tile of this.tiles.values()) {
      const mesh = new THREE.InstancedMesh(geometry, material, tile.length / stride);
      mesh.name = name;
      mesh.receiveShadow = true;
      for (let i = 0; i < mesh.count; i++) {
        mesh.setMatrixAt(i, matrix.fromArray(tile, i * stride));
        mesh.setColorAt(i, tint.fromArray(tile, i * stride + 16));
      }
      if (!Number.isFinite(range)) {
        parent.add(mesh);
        continue;
      }
      mesh.computeBoundingSphere();
      const bounds = mesh.boundingSphere!;
      const lod = new THREE.LOD();
      lod.position.copy(bounds.center);
      mesh.position.copy(bounds.center).negate();
      lod.addLevel(mesh, 0);
      lod.addLevel(new THREE.Group(), range + bounds.radius, 0.06);
      parent.add(lod);
    }
  }
}
