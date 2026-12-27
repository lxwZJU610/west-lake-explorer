import { Batch, type Frame, type P, mix, shift } from "./XiaoMesh";

const ridge=0x424247, tile=0x57585a, fascia=0x442923;

// One pitched face between two eave corners, with an independent flare at
// each corner. The lower skirt of a xieshan ends at the foot of the gable.
function pitch(b:Batch,near:boolean,a:P,c:P,d:P,e:P,lift:number) {
  const at=(u:number,t:number)=>{
    const sweep=Math.pow(Math.abs(2*u-1),4);
    const p=mix(mix(a,c,u),mix(d,e,u),t);
    return shift(p,lift*(sweep*(1-t)**3-1.05*t*(1-t)));
  };
  const count=near?Math.ceil(Math.hypot(a[0]-c[0],a[2]-c[2])/.2):8;
  const rows=near?7:3;
  for(let i=0;i<count;i++){
    const u=i/count,v=(i+1)/count;
    for(let j=0;j<rows;j++){
      const t=j/rows,s=(j+1)/rows;
      const p=at(u,t),q=at(v,t),r=at(v,s),h=at(u,s);
      b.quad(p,q,r,h,near && i%3===0?0x4c4c50:tile);
      if(near){
        const cap=shift(at(u+.18/count,t),.046),tip=shift(at(u+.18/count,s),.046);
        b.quad(p,cap,tip,h,0x68686a);
        b.quad(cap,at(u+.36/count,t),at(u+.36/count,s),tip,ridge);
        if(!i)b.rod(shift(p,.045),shift(h,.045),.095,ridge);
      }
      if(!j){
        b.quad(p,q,shift(q,-.15),shift(p,-.15),fascia);
        if(near){
          b.rod(p,q,.061,ridge);
          b.rod(shift(p,-.13),shift(at(u,.37),-.13),.044,0x674334,4);
        }
      }
    }
  }
  b.rod(at(0,.12),shift(at(0,0),lift*.35),.108,ridge,6,.034);
}

export function hallRoof(b:Batch,near:boolean,f:Frame,w:number,d:number,y:number,h:number){
  const g=w-d*.57;
  for(const sign of [-1,1]){
    pitch(b,near,f(-sign*w,y,sign*d),f(sign*w,y,sign*d),
      f(-sign*g,y+h,0),f(sign*g,y+h,0),.69);
    const hip=f(sign*g,y+h*.38,0);
    const l=f(sign*w,y,-d),r=f(sign*w,y,d),peak=f(sign*g,y+h,0);
    pitch(b,near,r,l,hip,hip,.69);
    // Inset bargeboard and two triangular gable cheeks.
    for(const corner of [l,r]){
      const mid=mix(corner,peak,.45);
      b.quad(corner,hip,peak,mid,0x58392b);
      b.rod(peak,mid,.108,ridge);
      b.rod(mid,shift(corner,.69),.108,ridge);
    }
    const tip=f(sign*(g+.38),y+h+.28,0);
    b.rod(peak,tip,.15,ridge,6,.085);
  }
  b.rod(f(-g,y+h,0),f(g,y+h,0),.17,ridge,8);
}

export function pointedRoof(b:Batch,near:boolean,f:Frame,plan:[number,number][],y:number,h:number){
  const peak=f(0,y+h,0);
  plan.forEach(([x,z],i)=>{
    const [u,v]=plan[(i+1)%plan.length];
    pitch(b,near,f(x,y,z),f(u,y,v),peak,peak,.66);
  });
  b.rod(peak,shift(peak,.28),.23,ridge,8,.135);
  b.rod(shift(peak,.27),shift(peak,.5),.13,ridge,8,.17);
  b.rod(shift(peak,.5),shift(peak,.58),.17,ridge,8,.001);
}
