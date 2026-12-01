// Precise pass accounting: computes the triangles the MAIN pass draws vs. what
// the SHADOW pass must also draw, by walking the live scene graph. This avoids
// relying on the on-screen stats element.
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
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); rej(new Error("timeout " + method)); } }, 90000);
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
  await sleep(2500);

  const out = await evalJs(cdp, `(() => {
    const root = window.__WEST_LAKE_SCENE__;
    if (!root) return JSON.stringify({ error: 'no scene' });
    const tris = (o) => {
      const g = o.geometry;
      if (!g || !g.attributes.position) return 0;
      const idx = g.index ? g.index.count : g.attributes.position.count;
      return Math.floor(idx / 3) * (o.isInstancedMesh ? o.count : 1);
    };
    const rows = [];
    let main = 0, shadow = 0, mainVisibleMeshes = 0, shadowMeshes = 0;
    root.traverse((o) => {
      if (!o.isMesh && !o.isInstancedMesh) return;
      // Respect ancestor visibility.
      let vis = true;
      let p = o;
      while (p) { if (p.visible === false) { vis = false; break; } p = p.parent; }
      if (!vis) return;
      const t = tris(o);
      main += t;
      mainVisibleMeshes++;
      if (o.castShadow) { shadow += t; shadowMeshes++; }
      rows.push({ name: o.name || o.type, tris: t, cast: !!o.castShadow, inst: !!o.isInstancedMesh });
    });
    rows.sort((a,b) => b.tris - a.tris);
    return JSON.stringify({ main, shadow, total: main + shadow, mainVisibleMeshes, shadowMeshes, top: rows.slice(0, 14) });
  })()`);

  const d = JSON.parse(out);
  if (d.error) { console.log("error:", d.error); process.exit(1); }
  console.log(`MAIN pass   : ${d.main.toLocaleString()} tris  (${d.mainVisibleMeshes} visible meshes)`);
  console.log(`SHADOW pass : ${d.shadow.toLocaleString()} tris  (${d.shadowMeshes} casting meshes)`);
  console.log(`TOTAL/frame : ${d.total.toLocaleString()} tris`);
  console.log("\ntop contributors (main pass):");
  for (const r of d.top) {
    console.log(`  ${String(r.name).padEnd(28)} ${String(r.tris).padStart(10)}  cast=${r.cast ? "Y" : "n"}${r.inst ? " instanced" : ""}`);
  }
  process.exit(0);
})().catch((e) => { console.error("FAIL:", e); process.exit(2); });
