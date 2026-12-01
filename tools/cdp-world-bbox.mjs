// Print EVERY object in the scene with its world-space bounding box, sorted by
// size. This finds the geometry that actually occupies the giant volumes over
// the lake, regardless of whether it is a Mesh, InstancedMesh, Points, Line, etc.
const CDP = process.argv[2] || "http://127.0.0.1:9333";
const URL = process.argv[3] || "http://127.0.0.1:4173/";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Cdp {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map(); this.h = new Map();
    ws.addEventListener("message", (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id !== undefined && this.pending.has(m.id)) {
        const { resolve, reject } = this.pending.get(m.id);
        this.pending.delete(m.id);
        m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
      } else if (m.method && this.h.has(m.method)) for (const f of this.h.get(m.method)) f(m.params);
    });
  }
  on(m, f) { if (!this.h.has(m)) this.h.set(m, []); this.h.get(m).push(f); }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      this.pending.set(id, { resolve: res, reject: rej });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); rej(new Error("timeout " + method)); } }, 120000);
    });
  }
}
async function connect(u) {
  const ws = new WebSocket(u);
  await new Promise((res, rej) => {
    ws.addEventListener("open", res, { once: true });
    ws.addEventListener("error", () => rej(new Error("ws fail")), { once: true });
  });
  return new Cdp(ws);
}
const ev = async (cdp, e) => {
  const r = await cdp.send("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 600));
  return r.result?.value;
};

(async () => {
  const res = await fetch(`${CDP}/json/new?about:blank`, { method: "PUT" });
  const t = await res.json();
  const cdp = await connect(t.webSocketDebuggerUrl);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await cdp.send("Page.navigate", { url: URL });
  for (let i = 0; i < 60; i++) {
    await sleep(1000);
    if (await ev(cdp, `!!window.__WEST_LAKE__`)) {
      if (await ev(cdp, `(()=>{const s=document.getElementById('loading-screen');return !s||s.hidden||s.classList.contains('is-hidden');})()`)) break;
    }
  }
  await sleep(2000);

  // Walk the scene, and for each renderable compute its WORLD bbox by
  // transforming the geometry bbox corners. InstancedMesh uses the instance
  // matrices so the bbox is the union over instances.
  const out = await ev(cdp, `(() => {
    const root = window.__WEST_LAKE_SCENE__;
    const rows = [];
    const v = { x:0,y:0,z:0 };

    root.updateMatrixWorld(true);

    root.traverse((o) => {
      const g = o.geometry;
      if (!g || !g.attributes || !g.attributes.position) return;
      if (!o.isMesh && !o.isInstancedMesh && !o.isPoints && !o.isLine) return;

      let bx=0,by=0,bz=0;
      g.computeBoundingBox();
      const bb = g.boundingBox;
      if (!bb) return;

      // Union of world-space bboxes.
      let minX=1e9,minY=1e9,minZ=1e9,maxX=-1e9,maxY=-1e9,maxZ=-1e9;
      const consider = (m) => {
        // 8 corners
        for (let ci=0; ci<8; ci++) {
          const sx = (ci&1)?bb.max.x:bb.min.x;
          const sy = (ci&2)?bb.max.y:bb.min.y;
          const sz = (ci&4)?bb.max.z:bb.min.z;
          const e = m.elements;
          const wx = e[0]*sx + e[4]*sy + e[8]*sz + e[12];
          const wy = e[1]*sx + e[5]*sy + e[9]*sz + e[13];
          const wz = e[2]*sx + e[6]*sy + e[10]*sz + e[14];
          if (wx<minX)minX=wx; if (wx>maxX)maxX=wx;
          if (wy<minY)minY=wy; if (wy>maxY)maxY=wy;
          if (wz<minZ)minZ=wz; if (wz>maxZ)maxZ=wz;
        }
      };

      if (o.isInstancedMesh) {
        const arr = o.instanceMatrix.array;
        const tmp = { elements: new Float32Array(16) };
        // Sample up to 400 instances to keep this fast.
        const step = Math.max(1, Math.floor(o.count / 400));
        for (let i=0;i<o.count;i+=step) {
          for (let k=0;k<16;k++) tmp.elements[k]=arr[i*16+k];
          consider(tmp);
        }
        bx = maxX-minX; by = maxY-minY; bz = maxZ-minZ;
        rows.push({ name:o.name||o.type, kind:'instanced', n:o.count, size:[+bx.toFixed(0),+by.toFixed(0),+bz.toFixed(0)], yRange:[+minY.toFixed(1),+maxY.toFixed(1)], visible:o.visible });
      } else {
        consider(o.matrixWorld);
        bx = maxX-minX; by = maxY-minY; bz = maxZ-minZ;
        rows.push({ name:o.name||o.type, kind:o.isMesh?'mesh':o.type, size:[+bx.toFixed(0),+by.toFixed(0),+bz.toFixed(0)], yRange:[+minY.toFixed(1),+maxY.toFixed(1)], visible:o.visible });
      }
    });

    rows.sort((a,b)=>Math.max(...b.size)-Math.max(...a.size));
    return JSON.stringify(rows.slice(0,22), null, 1);
  })()`);
  console.log(out);
  process.exit(0);
})().catch((e) => { console.error("FAIL:", e); process.exit(2); });
