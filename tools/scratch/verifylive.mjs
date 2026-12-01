const CDP="http://127.0.0.1:9333";
const URL="https://harmonious-sable-1b881d.netlify.app/";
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
if(r.exceptionDetails)return {__err:String((r.exceptionDetails.exception||{}).description||"").slice(0,600)};return r.result?.value;};
async function test(cdp,label,w,h,dpr,mobile){
 await cdp.send("Emulation.setDeviceMetricsOverride",{width:w,height:h,deviceScaleFactor:dpr,mobile});
 await cdp.send("Emulation.setTouchEmulationEnabled",{enabled:mobile,maxTouchPoints:5});
 const errs=[];
 const onMsg=(e)=>{const m=JSON.parse(e.data);
  if(m.method==="Log.entryAdded"&&m.params.entry.level==="error")errs.push(m.params.entry.text.slice(0,120));
  if(m.method==="Network.responseReceived"&&m.params.response.status>=400)errs.push("HTTP "+m.params.response.status+" "+m.params.response.url.slice(-50));};
 cdp.ws.addEventListener("message",onMsg);
 const t0=Date.now();
 await cdp.send("Page.navigate",{url:URL+"?sw=0"});
 let ready=false;
 for(let i=0;i<900;i++){await sleep(400);
  const ok=await ev(cdp,`(()=>{const s=document.getElementById("loading-screen");return !!(s&&(s.hidden||s.classList.contains("is-hidden")));})()`);
  if(ok===true){ready=true;break;}}
 const sec=((Date.now()-t0)/1000).toFixed(1);
 await sleep(3000);
 const st=await ev(cdp,`(()=>{const R=window.__WEST_LAKE_RENDERER__;
  return R?{tris:R.info.render.triangles,calls:R.info.render.calls,
   water:!!window.__WEST_LAKE_SCENE__.getObjectByName("lake-water")}:null;})()`);
 console.log(`[${label}] 加载=${ready?"成功":"失败"} ${sec}s  `+JSON.stringify(st)+`  错误=${errs.length}`);
 if(errs.length)console.log("   首个错误: "+errs[0]);
 let last=null;
 for(let k=0;k<10;k++){await sleep(200);const s=await cdp.send("Page.captureScreenshot",{format:"png"});last=s.data;}
 fs.writeFileSync(`artifacts/deploy-live/${label}.png`,Buffer.from(last,"base64"));
 cdp.ws.removeEventListener("message",onMsg);
 return {ready,sec,st,errs};
}
(async()=>{
const res=await fetch(CDP+"/json/new?about:blank",{method:"PUT"});const t=await res.json();
const cdp=await connect(t.webSocketDebuggerUrl);
await cdp.send("Runtime.enable");await cdp.send("Page.enable");await cdp.send("Log.enable");await cdp.send("Network.enable");
await test(cdp,"desktop",1440,900,1,false);
await test(cdp,"iphone-portrait",393,852,3,true);
await test(cdp,"iphone-landscape",852,393,3,true);
process.exit(0);})().catch(e=>{console.error("FAIL:",e.message);process.exit(2)});
