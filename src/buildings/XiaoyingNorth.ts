import * as THREE from "three";
import { Batch, type Frame, type P, frame, shift, mix, patina } from "./XiaoMesh";
import { hallRoof, pointedRoof } from "./XiaoRoofs";
import { foldingBridge } from "./XiaoBridge";

const origin=[203.416,531.57];
const axis=Math.atan2(5.75,14.8);
const timber=0x653724, red=0x983f2d, dark=0x40251c, granite=0xa7a198;
const world=frame(0,0,0);

function column(b:Batch,f:Frame,x:number,z:number,y:number,top:number,near:boolean,color=timber){
  b.box(f,x,y+.08,z,.42,.16,.42,granite);
  b.rod(f(x,y+.16,z),f(x,y+.31,z),.218,granite,8,.15);
  b.rod(f(x,y+.31,z),f(x,top,z),.147,color,near?10:6,.124);
  if(near)for(let i=0;i<3;i++){
    const w=.38+.19*i;
    b.box(f,x,top-.35+.134*i,z,w,.13,.25,dark);
    b.box(f,x,top-.29+.134*i,z,.25,.12,w,timber);
  }
}

function shrine(deck:Batch,b:Batch,near:boolean){
  // Shore hall, northern entrance and the separate water pavilion. Footprints
  // constrain the axis; bay spacing, walls and heights are approximations.
  const y=1.13;
  function hall(f:Frame,w:number,d:number,h:number,kind:"hall"|"gate"|"water"){
    const end=kind==="gate",open=kind==="water";
    const sx=w-.87,sz=d-.83,top=h+y;
    b.box(f,0,.94,0,w*2,.36,d*2,granite);
    if(near)deck.quad(f(-w,y,-d),f(-w,y,d),f(w,y,d),f(w,y,-d),granite);
    const bays=[-sx,-sx*.34,sx*.34,sx];
    for(const s of [-1,1]){
      b.box(f,0,top-.12,s*sz,2*sx+.44,.32,.27,timber);
      b.box(f,s*sx,top-.12,0,.26,.32,2*sz+.44,timber);
      for(const x of bays){
        column(b,f,x,s*sz,y,top,near);
        if(open)b.box(f,x,-.43,s*sz,.46,2.65,.46,0x706960);
      }
      if(!open){
        b.box(f,s*sx,y+h*.48,0,.21,h*.96,2*sz,0xe2d9c5);
        b.box(f,s*sx,y+.28,0,.27,.56,2*sz,0x716e65);
        for(let i=0;i<3;i++){
          const left=bays[i],right=bays[i+1],u=(left+right)/2,wide=right-left;
          if(i===1)continue;
          const v=s*(sz-.09);
          b.box(f,u,y+1.84,v,wide,h-.33,.13,end?0xe4decd:0x44332a);
          b.box(f,u,y+.47,v+s*.08,wide,.94,.18,end?0xbdb5a3:timber);
          if(end)continue;
          b.box(f,u,y+2.04,v+s*.09,wide-.27,2.04,.07,0x263132);
          if(near){
            for(let j=1;j<14;j++)b.box(f,left+j*wide/14,y+2.04,v+s*.16,.047,2.1,.056,timber);
            for(let j=0;j<9;j++)b.box(f,u,y+1.03+j*.254,v+s*.16,wide,.05,.066,timber);
          }
        }
      }
      if(near)for(let i=-5;i<=5;i++)b.box(f,i*sx/5,top-.36,s*sz,.075,.24,.13,dark);
    }
    b.box(f,0,top,0,2*sx,.1,2*sz,0x50362a);
    hallRoof(b,near,f,w+.45,d+.5,top,end?1.6:2.06);
  }
  hall(frame(60.06,-135.01,axis),7.6,5.3,4.4,"hall");
  hall(frame(63.9,-144.65,axis),5.3,1.97,3.65,"gate");
  hall(frame(45.4,-104.24,axis),6.46,3.8,3.8,"water");
  const f=frame(60.06,-135.01,axis);
  const approach=frame(58.25,-130.36,.465);
  b.box(approach,0,.98,13,3.14,.24,26,granite);
  b.box(f,0,.98,-6.86,3.14,.24,3.2,granite);
  if(near)deck.quad(approach(-1.57,1.11,0),approach(-1.57,1.11,26),approach(1.57,1.11,26),approach(1.57,1.11,0),granite);
  for(const s of [-1,1]){
    for(const z of [18,21.5,25]){
      b.box(approach,s*1.44,-.24,z,.35,2.55,.35,0x787369);
      b.box(approach,s*1.44,1.56,z,.21,.95,.21,0x605d58);
    }
    for(const h of [1.49,1.91])b.rod(approach(s*1.44,h,18),approach(s*1.44,h,25),.055,timber);
  }
}

function ting(deck:Batch,b:Batch,near:boolean){
  const f=frame(56.575,-79.09,.534),y=1.73;
  b.box(f,0,1.48,0,4.04,.48,4.05,granite);
  if(near)deck.quad(f(-2,y,-2),f(-2,y,2),f(2,y,2),f(2,y,-2),granite);
  for(const s of [-1,1]){
    b.box(f,0,y+.28,s*1.83,3.98,.56,.33,granite);
    b.box(f,0,y+.56,s*1.83,4.05,.12,.45,0xbab4a6);
    b.box(f,0,4.69,s*1.49,3.65,.24,.21,dark);
    b.box(f,s*1.49,4.69,0,.21,.24,3.65,dark);
    for(const t of [-1,1]){
      column(b,f,t*1.49,s*1.49,y,4.8,near,red);
      b.box(f,t*1.64,.11,s*1.55,.64,2.46,.63,0x80786c);
      b.box(f,t*1.8,y+.81,s*1.78,.4,.6,.36,granite);
      b.rod(f(t*1.8,y+1.08,s*1.96),f(t*1.8,y+1.08,s*1.6),.2,granite,10);
    }
  }
  pointedRoof(b,near,f,[[-2.61,-2.61],[-2.61,2.61],[2.61,2.61],[2.61,-2.61]],4.85,1.25);
}

function kai(deck:Batch,b:Batch,near:boolean){
  // A three-cornered shelter beside the western return, open toward the bridge.
  const f=frame(25.46,-96.68,.04),y=1.12;
  const corners:P[]=[f(-2.32,y,0),f(1.38,y,-2.13),f(1.38,y,2.13)];
  const [a,c,d]=corners;
  b.slab(shift(a,-.015),shift(c,-.015),shift(d,-.015),shift(a,-.015),.38,granite);
  if(near)deck.quad(a,c,d,a,granite);
  for(const [i,p] of corners.entries()){
    const [x,,z]=mix(p,f(0,y,0),.16);
    column(b,world,x,z,y,4.13,near,red);
    b.box(world,x,-.22,z,.37,2.25,.37,0x756c60);
    b.rod([x,4,z],shift(mix(corners[(i+1)%3],f(0,y,0),.16),4-y),.11,dark);
  }
  for(const p of [c,d]){
    for(const h of [.43,.94])b.rod(shift(a,h),shift(p,h),h===.43?.16:.071,timber,6);
    for(let j=1;j<9;j++)b.rod(shift(mix(a,p,j/9),.37),shift(mix(a,p,j/9),.95),.035,timber,4);
  }
  pointedRoof(b,near,f,[[-3.46,0],[1.95,-3.1],[1.95,3.1]],4.17,1.3);
  if(near){
    // Small crane silhouette; the exact ornament profile is undocumented.
    b.rod(f(0,5.95,0),f(0,6.3,0),.025,0x34322c);
    b.rod(f(-.32,6.32,0),f(.13,6.32,0),.02,0xbcb9a7,7,.12);
    b.rod(f(.12,6.31,0),f(.22,6.57,0),.075,0xbcb9a7,7,.04);
    b.rod(f(.19,6.57,0),f(.45,6.54,0),.05,0x39362c,6,.001);
  }
}

export function addXiaoNorth(group:THREE.Group,dispose:{dispose():void}[]){
  const map=patina();
  const mat=new THREE.MeshStandardMaterial({map,vertexColors:true,side:THREE.DoubleSide,roughness:.87});
  const deck=new Batch(),lod=new THREE.LOD();
  lod.name="xiaoying-north";
  lod.position.set(origin[0]+46,0,origin[1]-104);
  dispose.push(mat,map);
  function mesh(batch:Batch,name:string){
    const geo=batch.geometry();
    dispose.push(geo);
    const m=new THREE.Mesh(geo,mat);
    m.name=name;
    m.receiveShadow=m.castShadow=true;
    return m;
  }
  for(const near of [true,false]){
    const b=new Batch();
    foldingBridge(deck,b,near);
    shrine(deck,b,near);
    ting(deck,b,near);
    kai(deck,b,near);
    const m=mesh(b,near?"xiaoying-detail":"xiaoying-silhouette");
    m.position.set(-46,0,104);
    lod.addLevel(m,near?0:178,.08);
  }
  const paving=mesh(deck,"xiaoying-north-deck");
  paving.position.set(origin[0],0,origin[1]);
  paving.castShadow=false;
  group.add(lod,paving);
  // South-facing inscription. Typeset locally, not a scan of the calligraphy.
  if(typeof document !== "undefined"){
    const canvas=document.createElement("canvas");
    canvas.width=512;
    canvas.height=128;
    const ctx=canvas.getContext("2d");
    if(!ctx)return;
    ctx.fillStyle="#231e18";
    ctx.fillRect(0,0,512,128);
    ctx.strokeStyle=ctx.fillStyle="#d8b376";
    ctx.lineWidth=5;
    ctx.strokeRect(7,7,498,114);
    ctx.font="bold 90px KaiTi,STKaiti,serif";
    ctx.textAlign="center";
    for(const [i,c] of Array.from("湖毓高行").entries())ctx.fillText(c,90+i*110,94);
    const label=new THREE.CanvasTexture(canvas);
    label.colorSpace=THREE.SRGBColorSpace;
    const panel=new THREE.PlaneGeometry(3.24,.81);
    const finish=new THREE.MeshStandardMaterial({map:label,roughness:.82});
    const plaque=new THREE.Mesh(panel,finish);
    plaque.name="xiaoying-inscription";
    plaque.rotation.y=-axis;
    plaque.position.set(...frame(origin[0]+60.06,origin[1]-135.01,axis)(0,5.03,4.7));
    group.add(plaque);
    dispose.push(panel,finish,label);
  }
}
