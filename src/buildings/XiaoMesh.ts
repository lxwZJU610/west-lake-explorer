import * as THREE from "three";

// Metre-scale modelling helpers. All surfaces in a batch share a material;
// vertex colours give the stone, timber and roof tiles their individual tones.
export type P = [number, number, number];
export type Frame = (x:number,y:number,z:number) => P;
export function frame(x:number,z:number,angle:number): Frame {
  const c=Math.cos(angle),s=Math.sin(angle);
  return (u,y,v)=>[x+c*u-s*v,y,z+s*u+c*v];
}
export function shift([x,y,z]:P,h:number):P {return [x,y+h,z];}
export function mix(a:P,b:P,t:number):P {
  return [a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t,a[2]+(b[2]-a[2])*t];
}
export function patina() {
  const data=new Uint8Array(256*256*4);
  let seed=42;
  for(let i=0;i<data.length;i+=4){
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    const x=(i/4)%256,y=Math.floor(i/1024);
    const tone=214+26*(seed/2147483648-1)+8*Math.sin(x*.098+y*.049)+6*Math.sin(y*.196-x*.025);
    data.set([tone,tone,tone,255],i);
  }
  const map=new THREE.DataTexture(data,256,256);
  map.wrapS=map.wrapT=THREE.RepeatWrapping;
  map.generateMipmaps=true;
  map.minFilter=THREE.LinearMipmapLinearFilter;
  map.magFilter=THREE.LinearFilter;
  map.needsUpdate=true;
  return map;
}
export class Batch {
  private vertices:number[]=[];
  private colors:number[]=[];
  private uv:number[]=[];
  private tint=new THREE.Color();
  quad(a:P,b:P,c:P,d:P,color:number){
    const {r,g,b:blue}=this.tint.setHex(color);
    for(const [x,y,z] of [a,b,c,a,c,d]){
      this.vertices.push(x,y,z);
      this.colors.push(r,g,blue);
      this.uv.push((x+.42*z)*.62,(z+y*1.7)*.62);
    }
  }
  slab(a:P,b:P,c:P,d:P,depth:number,color:number){
    this.quad(a,b,c,d,color);
    const q=[a,b,c,d],low=q.map(p=>shift(p,-depth));
    for(let i=0;i<4;i++){
      const j=(i+1)%4;
      this.quad(q[i],q[j],low[j],low[i],color);
    }
    this.quad(low[3],low[2],low[1],low[0],color);
  }
  box(f:Frame,x:number,y:number,z:number,w:number,h:number,d:number,color:number) {
    const l=x-w/2,r=x+w/2,t=y+h/2,n=z-d/2,s=z+d/2;
    this.slab(f(l,t,n),f(l,t,s),f(r,t,s),f(r,t,n),h,color);
  }
  rod(a:P,b:P,r:number,color:number,n=6,end=r){
    const axis=new THREE.Vector3().fromArray(b).sub(new THREE.Vector3().fromArray(a)).normalize();
    const u=new THREE.Vector3(0,Math.abs(axis.y)>.95?0:1,Math.abs(axis.y)>.95?1:0).cross(axis).normalize();
    const v=axis.clone().cross(u);
    const edge=(p:P,i:number,radius:number):P=>{
      const angle=i*Math.PI*2/n,dx=radius*Math.cos(angle),dy=radius*Math.sin(angle);
      return [p[0]+u.x*dx+v.x*dy,p[1]+u.y*dx+v.y*dy,p[2]+u.z*dx+v.z*dy];
    };
    for(let i=0;i<n;i++)this.quad(edge(a,i,r),edge(a,i+1,r),edge(b,i+1,end),edge(b,i,end),color);
  }
  geometry(){
    const geo=new THREE.BufferGeometry();
    geo.setAttribute("position",new THREE.Float32BufferAttribute(this.vertices,3));
    geo.setAttribute("color",new THREE.Float32BufferAttribute(this.colors,3));
    geo.setAttribute("uv",new THREE.Float32BufferAttribute(this.uv,2));
    geo.computeVertexNormals();
    return geo;
  }
}
