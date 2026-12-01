const CDP="http://127.0.0.1:9333";
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
import fs from "node:fs";
class Cdp{constructor(ws){this.ws=ws;this.id=0;this.p=new Map();
ws.addEventListener("message",e=>{const m=JSON.parse(e.data);
if(m.id!==undefined&&this.p.has(m.id)){const{resolve,reject}=this.p.get(m.id);this.p.delete(m.id);
m.error?reject(new Error(JSON.stringify(m.error))):resolve(m.result);}});}
send(method,params={}){const id=++this.id;return new Promise((res,rej)=>{
this.p.set(id,{resolve:res,reject:rej});this.ws.send(JSON.stringify({id,method,params}));
setTimeout(()=>{if(this.p.has(id)){this.p.delete(id);rej(new Error("timeout"));}},400000);});}}
async function connect(u){const ws=new WebSocket(u);
await new Promise((res,rej)=>{ws.addEventListener("open",res,{once:true});
ws.addEventListener("error",()=>rej(new Error("ws")),{once:true});});return new Cdp(ws);}
const ev=async(c,e)=>{const r=await c.send("Runtime.evaluate",{expression:e,returnByValue:true,awaitPromise:true});
if(r.exceptionDetails)return {__err:String((r.exceptionDetails.exception||{}).description||"").slice(0,500)};return r.result?.value;};
async function test(cdp,label,w,h,dpr){
 await cdp.send("Emulation.setDeviceMetricsOverride",{width:w,height:h,deviceScaleFactor:dpr,mobile:true});
 await cdp.send("Emulation.setTouchEmulationEnabled",{enabled:true,maxTouchPoints:5});
 const bugs=[];
 const onLog = (e)=>{const m=JSON.parse(e.data);
  if(m.method==="Log.entryAdded"&&m.params.entry.level==="error")bugs.push(m.params.entry.text.slice(0,100));};
 cdp.ws.addEventListener("message", onLog);
 const t0=Date.now();
 await cdp.send("Page.navigate",{url:"http://127.0.0.1:4173/?sw=0"});
 let ok=false;
 for(let i=0;i<900;i++){await sleep(400);
  const r=await ev(cdp,`(()=>{const s=document.getElementById("loading-screen");return !!(s&&(s.hidden||s.classList.contains("is-hidden")));})()`);
  if(r===true){ok=true;break;}}
 await sleep(3500);
 const st=await ev(cdp,`(()=>{
  const env=document.querySelector(".env-panel");
  const pois=document.querySelector(".panel-pois");
  const R=window.__WEST_LAKE_RENDERER__;
  // 检查是否有元素溢出视口
  const overflow=[];
  document.querySelectorAll(".panel, .env-panel").forEach(el=>{
   const r=el.getBoundingClientRect();
   if(r.right>innerWidth+2||r.bottom>innerHeight+2||r.left<-2||r.top<-2)
    overflow.push(el.className.split(" ")[0]);
  });
  return {fps:document.getElementById("stats")?.textContent?.match(/(\d+)\s*FPS/)?.[1],
   tris:R?R.info.render.triangles:null,
   envCollapsed:env?.classList.contains("is-collapsed"),
   poiCollapsed:pois?.classList.contains("is-collapsed"),
   overflow};})()`);
 console.log(`[${label}] ${ok?"OK":"FAIL"} ${((Date.now()-t0)/1000).toFixed(1)}s `+JSON.stringify(st)+` 错误=${bugs.length}`);
 let last=null;
 for(let k=0;k<8;k++){await sleep(200);const s=await cdp.send("Page.captureScreenshot",{format:"png"});last=s.data;}
 fs.writeFileSync(`artifacts/mobile-fix/${label}.png`,Buffer.from(last,"base64"));
 cdp.ws.removeEventListener("message", onLog);
}
(async()=>{
const res=await fetch(CDP+"/json/new?about:blank",{method:"PUT"});const t=await res.json();
const cdp=await connect(t.webSocketDebuggerUrl);
await cdp.send("Runtime.enable");await cdp.send("Page.enable");await cdp.send("Log.enable");
await test(cdp,"p-portrait",393,852,3);
await test(cdp,"p-landscape",852,393,3);
await test(cdp,"android",412,915,2.6);
process.exit(0);})().catch(e=>{console.error("FAIL:",e.message);process.exit(2)});
