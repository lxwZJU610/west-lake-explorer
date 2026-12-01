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
(async()=>{
fs.mkdirSync("artifacts/mobile-fix",{recursive:true});
const res=await fetch(CDP+"/json/new?about:blank",{method:"PUT"});const t=await res.json();
const cdp=await connect(t.webSocketDebuggerUrl);
await cdp.send("Runtime.enable");await cdp.send("Page.enable");
// 横屏手机：852x393 —— 之前面板不折叠的那个
await cdp.send("Emulation.setDeviceMetricsOverride",{width:852,height:393,deviceScaleFactor:3,mobile:true});
await cdp.send("Emulation.setTouchEmulationEnabled",{enabled:true,maxTouchPoints:5});
await cdp.send("Page.navigate",{url:"http://127.0.0.1:4173/?sw=0"});
for(let i=0;i<700;i++){await sleep(400);
 const ok=await ev(cdp,`(()=>{const s=document.getElementById("loading-screen");return !!(s&&(s.hidden||s.classList.contains("is-hidden")));})()`);
 if(ok===true)break;}
await sleep(4000);
const st=await ev(cdp,`(()=>{
 const env=document.querySelector(".env-panel");
 const safe=getComputedStyle(document.documentElement).getPropertyValue("--netlify-badge").trim();
 return {coarse:matchMedia("(pointer: coarse)").matches,
  envCollapsed:env?env.classList.contains("is-collapsed"):null,
  badgeClearance:safe,
  envBottom:env?getComputedStyle(env).bottom:null};})()`);
console.log("横屏修复检查:",JSON.stringify(st,null,1));
let last=null;
for(let k=0;k<10;k++){await sleep(200);const s=await cdp.send("Page.captureScreenshot",{format:"png"});last=s.data;}
fs.writeFileSync("artifacts/mobile-fix/landscape.png",Buffer.from(last,"base64"));
console.log("wrote landscape");
process.exit(0);})().catch(e=>{console.error("FAIL:",e.message);process.exit(2)});
