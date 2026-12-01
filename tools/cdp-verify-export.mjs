const CDP="http://127.0.0.1:9333", URL="http://127.0.0.1:4173/?quality=high";
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
class Cdp{constructor(ws){this.ws=ws;this.id=0;this.pending=new Map();ws.addEventListener("message",ev=>{const m=JSON.parse(ev.data);if(m.id!==undefined&&this.pending.has(m.id)){const{resolve,reject}=this.pending.get(m.id);this.pending.delete(m.id);m.error?reject(new Error(JSON.stringify(m.error))):resolve(m.result);}});}
send(method,params={}){const id=++this.id;return new Promise((res,rej)=>{this.pending.set(id,{resolve:res,reject:rej});this.ws.send(JSON.stringify({id,method,params}));setTimeout(()=>{if(this.pending.has(id)){this.pending.delete(id);rej(new Error("timeout "+method));}},300000);});}}
async function connect(u){const ws=new WebSocket(u);await new Promise((res,rej)=>{ws.addEventListener("open",res,{once:true});ws.addEventListener("error",()=>rej(new Error("ws fail")),{once:true});});return new Cdp(ws);}
const ev=async(cdp,e)=>{const r=await cdp.send("Runtime.evaluate",{expression:e,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw new Error(JSON.stringify(r.exceptionDetails).slice(0,400));return r.result?.value;};

const pageCode = (id) => `(async (id) => {
  const raw = await window.__WEST_LAKE__.exportGLB(id);
  if (!raw) return { ok: false, reason: 'no data' };
  const buf = new Uint8Array(raw);
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const magic = dv.getUint32(0, true);
  const version = dv.getUint32(4, true);
  const jsonLen = dv.getUint32(12, true);
  const gltf = JSON.parse(new TextDecoder().decode(buf.subarray(20, 20 + jsonLen)));
  return {
    ok: magic === 0x46546c67 && version === 2,
    bytes: buf.length,
    nodes: (gltf.nodes || []).length,
    meshes: (gltf.meshes || []).length,
    materials: (gltf.materials || []).length,
    primitives: (gltf.meshes || []).reduce((n, m) => n + (m.primitives || []).length, 0),
    hasUV: (gltf.meshes || []).some(m => (m.primitives || []).some(p => p.attributes && p.attributes.TEXCOORD_0 !== undefined)),
    hasNormal: (gltf.meshes || []).some(m => (m.primitives || []).some(p => p.attributes && p.attributes.NORMAL !== undefined)),
  };
})(${JSON.stringify(id)})`;

(async()=>{
  const res=await fetch(`${CDP}/json/new?about:blank`,{method:"PUT"});const t=await res.json();
  const cdp=await connect(t.webSocketDebuggerUrl);
  await cdp.send("Runtime.enable");await cdp.send("Page.enable");
  await cdp.send("Page.navigate",{url:URL});
  for(let i=0;i<90;i++){await sleep(2000);if(await ev(cdp,`!!window.__WEST_LAKE__`)){const h=await ev(cdp,`(()=>{const s=document.getElementById('loading-screen');return !s||s.hidden||s.classList.contains('is-hidden');})()`);if(h)break;}}
  await sleep(2000);
  const ids = await ev(cdp, `window.__WEST_LAKE__.exportIds()`);
  console.log("export ids:", JSON.stringify(ids));
  let pass=0, fail=0, totalBytes=0;
  for (const id of ids) {
    const r = await ev(cdp, pageCode(id));
    const good = r && r.ok && r.meshes > 0 && r.materials > 0 && r.hasNormal;
    if (good) pass++; else fail++;
    if (r && r.bytes) totalBytes += r.bytes;
    console.log(`${good ? "PASS" : "FAIL"}  ${id.padEnd(14)} ${String(r && r.bytes).padStart(9)} B  ${r && r.meshes} mesh / ${r && r.materials} mat / uv=${r && r.hasUV} nrm=${r && r.hasNormal}`);
  }
  console.log(`\n=== GLB export: ${pass} passed, ${fail} failed, ${(totalBytes/1048576).toFixed(2)} MB total ===`);
  process.exit(fail ? 1 : 0);
})().catch(e=>{console.error("FAIL:",e.message);process.exit(2)});
