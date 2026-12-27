import assert from 'node:assert/strict';
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { createServer } from 'vite';

// First intersections from the unmodified b2115bd medium basin, captured
// using Three's exhaustive Raycaster on all 172018 source triangles.
// Face numbers in the fixture refer to the original shore-clipped index.
const {tri, anchors, cases} = JSON.parse(readFileSync(new URL('./terrain-label.json',import.meta.url)));
const geometry = new THREE.BufferGeometry();
// Pad with a distant triangle to put the real samples across both the
// 32-face leaf and 1024-face group boundaries, including a partial leaf.
geometry.setAttribute('position',new THREE.Float32BufferAttribute(
  [...tri.flat(), 8000,0,8000, 8001,0,8000, 8000,0,8001],3));
const end = tri.length*3;
geometry.setIndex([...Array.from({length:1023},()=>[end,end+1,end+2]).flat(),
  ...Array.from({length:end},(_,i)=>i)]);
const basin = new THREE.Mesh(geometry,new THREE.MeshBasicMaterial());
export function verify(createTerrainProxy) {
  const proxy = createTerrainProxy(basin);
  for(const [pos,id,expected] of cases) {
    const origin = new THREE.Vector3(...pos);
    const [x,y,z] = anchors.find(([name])=>name===id)[1];
    for(const [i,h] of [y,y-12,Math.max(1,y/2)].entries()) {
      const direction = new THREE.Vector3(x,h,z).sub(origin);
      const far = direction.length()-2;
      const ray = new THREE.Raycaster(origin,direction.normalize(),0,far);
      for(const mesh of [basin,proxy]) {
        const hit = mesh && ray.intersectObject(mesh,false)[0];
        assert.equal(hit ? Number(hit.distance.toFixed(6)) : null,expected[i],id+' '+pos+' probe '+i);
        if(hit){
          ray.far=hit.distance-0.01;
          assert.equal(ray.intersectObject(mesh,false).length,0);
          ray.far=hit.distance+0.01;
          assert.ok(ray.intersectObject(mesh,false).length);
          ray.far=far;
        }
      }
    }
  }
  assert.deepEqual(geometry.drawRange,{start:0,count:Infinity});
  console.log(cases.length*3,'terrain probes matched, including ridge edge and far limits');
}
if(import.meta.main) {
  const server=await createServer({configFile:false,server:{middlewareMode:true,hmr:false,watch:null}});
  try {verify((await server.ssrLoadModule('/src/interaction/TerrainProxy.ts')).createTerrainProxy)}
  finally {await server.close()}
}
