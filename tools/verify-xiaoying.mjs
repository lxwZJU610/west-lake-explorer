import assert from "node:assert/strict";
import * as THREE from "three";
import { createServer } from "vite";
const server=await createServer({configFile:false,server:{middlewareMode:true,hmr:false,watch:null}});
try{
  const load=name=>server.ssrLoadModule("/src/"+name+".ts");
  const {islandBank,islandWater,bankY}=await load("terrain/Xiaoyingzhou");
  const {addXiaoNorth}=await load("buildings/XiaoyingNorth");
  const {createWalkableSurfaceAt}=await load("controls/WalkableSurface");
  const group=new THREE.Group(),resources=[];
  const bank=new THREE.Mesh(islandBank(),new THREE.MeshBasicMaterial({side:THREE.DoubleSide}));
  group.add(bank);
  addXiaoNorth(group,resources);
  const x=203.416,z=531.57;
  const floor=createWalkableSurfaceAt({group,heightAt:()=>bankY,isWaterAt:islandWater},[],9000);
  for(const [a,b] of [[-46,-57],[90,-35],[-45,65],[64,82],[55,-48],[58,-134],[0,10],[-6,82]]){
    const water=islandWater(x+a,z+b);
    const ray=new THREE.Raycaster(new THREE.Vector3(x+a,10,z+b),new THREE.Vector3(0,-1,0));
    assert.equal(water,!ray.intersectObject(bank).length);
    if(water)assert.equal(floor(x+a,z+b),null);
  }
  assert.equal(islandWater(0,0),undefined);
  // Independent reference stations from the mapped route, including both
  // landings, the pavilion plateau, the water hall axis and western bay.
  let n=0;
  for(const line of [
    [[61.6,-59],[64.73,-67.62],[58.98,-70.24],[61.57,-76.14],[51.58,-82.04],[52.63,-84.14],[47.69,-86.86],[46.76,-84.59],[42.84,-86.36],[44.27,-89.45],[41.31,-90.69],[38.34,-92.32],[37.11,-89.09],[33.18,-91.19],[34.11,-94.14],[27.38,-97.42],[30.28,-103],[27.43,-104.7],[29.77,-109.75],[27.27,-110.6],[30.81,-118.17],[34.72,-116.55],[38.4,-122]],
    [[41.31,-90.69],[45.84,-100.09],[45.4,-104.24],[60.06,-135],[64,-144]],
    [[27.38,-97.42],[25.5,-96.7]]
  ]){
    let prev;
    for(let i=1;i<line.length;i++){
      const [u,v]=line[i-1],[w,t]=line[i],count=Math.ceil(Math.hypot(w-u,t-v)*10);
      for(let j=0;j<=count;j++){
        const a=u+(w-u)*j/count,b=v+(t-v)*j/count;
        const surface=floor(x+a,z+b);
        assert(surface && (!prev||Math.abs(prev-surface.height)<.13),JSON.stringify({a,b,prev,surface}));
        prev=surface.height;
        n++;
      }
    }
  }
  assert(floor(x+56.57,z-79.09).height>1.6);
  for(const r of resources)r.dispose();
  console.log(n,"continuous samples, 8 bank checks");
}finally{await server.close()}

