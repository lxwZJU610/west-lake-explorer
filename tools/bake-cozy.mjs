// Offline only. Use the same bed and footprint as the host, never shore distance as depth.
import {createServer} from 'vite';
import {bakeWaterMaps, gzipBake} from 'cozywater/bake';
import {writeFile} from 'node:fs/promises';

const server = await createServer({server:{middlewareMode:true,hmr:false,watch:null},optimizeDeps:{noDiscovery:true}});
try {
  const load = path => server.ssrLoadModule('/src/'+path+'.ts');
  const {LAKE_SHORELINE:{outer,holes}} = await load('data/geodata.generated');
  const {bedHeight,CAUSEWAY_DECKS} = await load('terrain/Terrain');
  const {CAUSEWAYS} = await load('data/causeways');
  const {buildLakeMask} = await load('core/lakeMask');
  const {cozyBounds:rect} = await load('water/cozyBounds');
  const {sizeX:w,sizeZ:h,x0,z0} = rect;
  const bedMask = buildLakeMask(outer,holes,1024);
  const wet = new Uint8Array(w*h);
  // Scan texel centres using the basin's even-odd fill. Keep separate island rings.
  const rings = [...outer,...holes];
  for(let j=0;j<h;j++){
    const z=z0+j+.5, xs=[];
    for(const ring of rings){
      let a=ring.at(-1);
      for(const b of ring){
        if((a[1]>z)!==(b[1]>z)) xs.push(a[0]+(b[0]-a[0])*(z-a[1])/(b[1]-a[1]));
        a=b;
      }
    }
    xs.sort((a,b)=>a-b);
    if(xs.length%2) throw Error('Unclosed shoreline');
    const column=x=>Math.ceil(x-x0-.5);
    for(let i=0;i<xs.length;i+=2) wet.fill(1,j*w+column(xs[i]),j*w+column(xs[i+1]));
  }
  // Close only the narrow submerged seams used by the original causeway ribbons.
  for(const deck of CAUSEWAY_DECKS){
    const line=CAUSEWAYS[deck.key].centreline, radius=deck.width/2+9;
    for(let k=1;k<line.length;k++){
      const a=line[k-1],b=line[k],dx=b.x-a.x,dz=b.z-a.z,len=dx*dx+dz*dz;
      if(!len) continue;
      for(let j=Math.max(0,Math.floor(Math.min(a.z,b.z)-radius-z0));j<h&&j+z0<=Math.max(a.z,b.z)+radius;j++)
        for(let i=Math.max(0,Math.floor(Math.min(a.x,b.x)-radius-x0));i<w&&i+x0<=Math.max(a.x,b.x)+radius;i++){
          const x=i+x0+.5-a.x,z=j+z0+.5-a.z,t=Math.max(0,Math.min(1,(x*dx+z*dz)/len));
          if((x-t*dx)**2+(z-t*dz)**2<=radius**2) wet[j*w+i]=1;
        }
    }
  }
  const inside=(x,z)=>wet[Math.floor(z-z0)*w+Math.floor(x-x0)]===1;
  const map=bakeWaterMaps(rect,(x,z)=>({
    depth:inside(x,z)?-bedHeight(x,z,bedMask.distanceAt(x,z)):0,flowX:0,flowZ:0,sun:1
  }),inside);
  let count=0;
  for(let k=0;k<wet.length;k++){
    if(!!map[4*k]!==!!wet[k])throw Error('Invalid water mask');
    count+=wet[k];
  }
  const bytes=await gzipBake(map);
  console.log({count,bytes:bytes.length});
  await writeFile('src/water/west-lake.cwb',bytes);
} finally {await server.close()}
