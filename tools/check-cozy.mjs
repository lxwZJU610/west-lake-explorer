import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { createServer } from "vite";
import * as T from "three";
const server = await createServer({server:{middlewareMode:true,hmr:false,watch:null},optimizeDeps:{noDiscovery:true}});
try {
  const load = path => server.ssrLoadModule('/src/'+path+'.ts');
  const {cozyBounds:b} = await load('water/cozyBounds');
  const {extendGrid,trimGrid} = await load('water/cozyGrid');
  const {LAKE_SHORELINE:{outer,holes}} = await load('data/geodata.generated');
  const {pointInRings} = await load('core/geo');
  const {CAUSEWAY_DECKS} = await load('terrain/Terrain');
  const {CAUSEWAYS} = await load('data/causeways');
  const {distToPolyline} = await load('core/geo');
  const strips = CAUSEWAY_DECKS.map(d=>({radius:d.width/2+9,line:CAUSEWAYS[d.key].centreline.map(p=>[p.x,p.z])}));
  const bytes=gunzipSync(readFileSync('src/water/west-lake.cwb'));
  const n=b.sizeX*b.sizeZ;
  assert.equal(bytes.length,n*9);
  const rings=[...outer,...holes];
  let tested=0,wet=0,dry=0;
  for(let k=0;k<n;k++){
    const i=k%b.sizeX,j=Math.floor(k/b.sizeX);
    if(!i||!j||i===b.sizeX-1||j===b.sizeZ-1) assert.equal(bytes[k*4],0);
    if(bytes[k*4]) wet++;
  }
  for(const ring of rings){
    for(const [px,pz] of ring){
      for(const [dx,dz] of [[-2,0],[2,0],[0,-2],[0,2]]){
        const i=Math.floor(px-b.x0)+dx, j=Math.floor(pz-b.z0)+dz;
        const x=b.x0+i+.5,z=b.z0+j+.5;
        const expected=pointInRings(x,z,rings)||strips.some(s=>distToPolyline(x,z,s.line)<=s.radius);
        if(!expected)dry++;
        assert.equal(bytes[4*(j*b.sizeX+i)]>0,expected,JSON.stringify({x,z}));
        tested++;
      }
    }
  }
  assert(wet>5e6 && wet<7e6 && dry>0);
  // Small fixture with the official centre fan and one ring.
  const g=new T.BufferGeometry(), seg=128;
  g.userData={segs:seg,ringRadii:[230]};
  g.setAttribute('position',new T.Float32BufferAttribute(new Float32Array(3*(seg+1)),3));
  g.setIndex(Array.from({length:seg},(_,i)=>[0,(i+1)%seg+1,i+1]).flat());
  const radius=extendGrid(g,27300);
  assert(radius>=27300);
  for(const index of g.index.array) assert(index<g.attributes.position.count);
  for(const [x,z] of [[636,1346],[870,420],[-405,180],[6000,-3800]]){
    trimGrid(g,x,z);
    const {start,count}=g.drawRange;
    assert(count>0 && start+count<=g.index.count);
    const last=g.userData.ringRadii[((start+count)/(3*seg)-1)/2];
    for(const u of [b.x0,b.x0+b.sizeX]) for(const v of [b.z0,b.z0+b.sizeZ])
      assert(last*Math.cos(Math.PI/seg)>Math.hypot(u-x,v-z));
  }
  console.log({rings:rings.length,holes:holes.length,tested,dry,wet,radius});
} finally {await server.close()}
