// Per-instanced-mesh triangle accounting for the vegetation layer.
// Reports each species' per-instance triangle cost so optimisation targets
// real hot spots rather than guesses.
const CDP = process.argv[2] || "http://127.0.0.1:9333";
const URL_TO_OPEN = process.argv[3] || "http://127.0.0.1:4173/";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Cdp {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map(); this.handlers = new Map();
    ws.addEventListener("message", (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id !== undefined && this.pending.has(m.id)) {
        const { resolve, reject } = this.pending.get(m.id);
        this.pending.delete(m.id);
        m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
      } else if (m.method && this.handlers.has(m.method)) {
        for (const fn of this.handlers.get(m.method)) fn(m.params);
      }
    });
  }
  on(m, f) { if (!this.handlers.has(m)) this.handlers.set(m, []); this.handlers.get(m).push(f); }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      this.pending.set(id, { resolve: res, reject: rej });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); rej(new Error("timeout")); } }, 90000);
    });
  }
}
async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((res, rej) => {
    ws.addEventListener("open", res, { once: true });
    ws.addEventListener("error", () => rej(new Error("ws fail")), { once: true });
  });
  return new Cdp(ws);
}
const evalJs = async (cdp, e) => {
  const r = await cdp.send("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400));
  return r.result?.value;
};

(async () => {
  const res = await fetch(`${CDP}/json/new?about:blank`, { method: "PUT" });
  const target = await res.json();
  const cdp = await connect(target.webSocketDebuggerUrl);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  await cdp.send("Page.navigate", { url: URL_TO_OPEN });
  for (let i = 0; i < 60; i++) {
    await sleep(1000);
    if (await evalJs(cdp, `!!window.__WEST_LAKE__`)) {
      if (await evalJs(cdp, `(()=>{const s=document.getElementById('loading-screen');return !s||s.hidden||s.classList.contains('is-hidden');})()`)) break;
    }
  }
  await sleep(1500);

  const out = await evalJs(cdp, `(() => {
    const root = window.__WEST_LAKE_SCENE__;
    if (!root) return JSON.stringify({ error: 'scene handle not exposed yet' });
    // Find the vegetation group whether or not it is named.
    let veg = root.getObjectByName('vegetation');
    if (!veg) {
      for (const c of root.children) {
        let hasInstanced = false;
        c.traverse((o) => { if (o.isInstancedMesh) hasInstanced = true; });
        if (hasInstanced) { veg = c; break; }
      }
    }
    if (!veg) return JSON.stringify({ error: 'no group with InstancedMesh found' });
    const rows = [];
    veg.traverse((o) => {
      if (!o.isInstancedMesh) return;
      const g = o.geometry;
      const verts = g.attributes.position ? g.attributes.position.count : 0;
      const per = Math.floor(verts / 3);
      const vis = o.visible;
      rows.push({
        name: o.name,
        perInstanceTris: per,
        instances: o.count,
        totalTris: per * o.count,
        visible: vis,
        hasColorAttr: !!g.attributes.color,
        hasPhaseAttr: !!g.attributes.instancePhase,
        material: o.material?.name || o.material?.type,
        vertexColors: !!o.material?.vertexColors,
      });
    });
    rows.sort((a,b) => b.totalTris - a.totalTris);
    const visibleTotal = rows.filter(r=>r.visible).reduce((a,r)=>a+r.totalTris,0);
    const allTotal = rows.reduce((a,r)=>a+r.totalTris,0);
    return JSON.stringify({ rows, visibleTotal, allTotal });
  })()`);

  const data = JSON.parse(out);
  if (data.error) {
    console.log("query error:", data.error);
    process.exit(1);
  }
  console.log("visibleTotal:", data.visibleTotal?.toLocaleString(), " allTotal:", data.allTotal?.toLocaleString());
  console.log("(visibleTotal is what the GPU actually draws this frame)\n");
  console.log("per-mesh:");
  for (const r of data.rows) {
    console.log(
      `  ${r.name.padEnd(24)} per=${String(r.perInstanceTris).padStart(5)} n=${String(r.instances).padStart(5)} ` +
      `tot=${String(r.totalTris).padStart(9)} vis=${r.visible ? "Y" : "n"} col=${r.hasColorAttr ? "Y":"n"} vcol=${r.vertexColors?"Y":"n"}`
    );
  }
  process.exit(0);
})().catch((e) => { console.error("FAIL:", e); process.exit(2); });
