import { Batch, type P, frame, mix, shift } from "./XiaoMesh";

// © OpenStreetMap contributors, ways 89568414 and 30086293 (ODbL).
// X east, Z south, local to 120.1405135 E / 30.2412168 N.
// Extra stations define the raised stone span under Tingtingting.
export const bends:P[]=[
  [61.52,1.1,-59.2],[64.73,1.1,-67.62],[58.98,1.1,-70.24],[61.57,1.1,-76.14],
  [58.29,1.72,-78.08],[54.86,1.72,-80.10],[51.58,1.1,-82.04],
  [52.63,1.1,-84.14],[47.69,1.1,-86.86],[46.76,1.1,-84.59],[42.84,1.1,-86.36],
  [44.27,1.1,-89.45],[41.31,1.1,-90.69],[38.34,1.1,-92.32],[37.11,1.1,-89.09],
  [33.18,1.1,-91.19],[34.11,1.1,-94.14],[27.38,1.1,-97.42],[30.28,1.1,-103],
  [27.43,1.1,-104.7],[29.77,1.1,-109.75],[27.27,1.1,-110.6],[30.81,1.1,-118.17],
  [34.72,1.1,-116.55],[37.68,1.1,-120.99]
];
const stone=0x99938a;
function cross(a:P,b:P){
  const x=b[0]-a[0],z=b[2]-a[2],n=Math.hypot(x,z);
  return [-z/n,x/n];
}

export function foldingBridge(deck:Batch,b:Batch,near:boolean){
  function span(path:P[],width:number){
    // Miter each pair of adjoining slabs on the same cross section.
    const rails=path.map((p,i)=>{
      const a=cross(path[Math.max(0,i-1)],path[i===0?1:i]);
      const c=cross(path[i===path.length-1?i-1:i],path[Math.min(path.length-1,i+1)]);
      const k=width/(1+a[0]*c[0]+a[1]*c[1]);
      return (side:number):P=>[p[0]+side*k*(a[0]+c[0]),p[1],p[2]+side*k*(a[1]+c[1])];
    });
    for(let i=0;i<path.length-1;i++){
      const l=rails[i],r=rails[i+1];
      const a=path[i],c=path[i+1],n=Math.ceil(Math.hypot(c[0]-a[0],c[2]-a[2])/2.05);
      if(near){
        deck.quad(l(-1),l(1),r(1),r(-1),stone);
        for(let j=0;j<n*3;j++){
          const t=(j+.02)/(n*3),u=(j+.98)/(n*3);
          for(let m=-1;m<1;m+=.5){
            const pt=(s:number,v:number)=>shift(mix(l(s),r(s),v),.009);
            b.quad(pt(m+.006,t),pt(m+.494,t),pt(m+.494,u),pt(m+.006,u),
              [0xb0aba2,0xaaa596,0xb7b2a7,0xaba89f][(j+2*m+i+2)%4]);
          }
        }
      }
      b.slab(shift(l(-1),-.018),shift(l(1),-.018),shift(r(1),-.018),shift(r(-1),-.018),.29,0x77746f);
      for(const side of [-1,1]){
        // Leave openings at the T junction and the two pavilion bays.
        if(path===bends && (i===4 || ((i===11||i===12)&&side===1)))continue;
        let p=l(.92*side),q=r(.92*side);
        const returnBay=path===bends && side===-1;
        if(returnBay && i===16)q=mix(p,q,.61);
        if(returnBay && i===17)p=mix(p,q,.43);
        const post=(t:number)=>{
          const [x,y,z]=mix(p,q,t),f=frame(x,z,Math.atan2(c[2]-a[2],c[0]-a[0]));
          b.box(f,0,y+.45,0,.16,.99,.16,0x595854);
          if(near)b.box(f,0,y+.96,0,.19,.055,.19,0x858079);
          if(t===0||t===1)b.box(f,0,y-1.44,0,.29,2.5,.29,0x676361);
        };
        for(let j=0;j<n;j++)post(j/n);
        if(i===path.length-2 || (path===bends && (i===3 || (i===10 && side===1) ||
            (returnBay && i===16))))post(1);
        for(const h of [.39,.8])b.rod(shift(p,h),shift(q,h),.055,0x784335,near?8:4);
      }
    }
  }
  span(bends,1.09);
  // The cross bridge runs from the water hall to the inner bend.
  span([[41.68,1.11,-91.49],[45.36,1.11,-100.68]],1.05);
}
