// Why are lake-bed triangles visible through the water surface?
// Check the water material's depth settings and the basin's vertex height
// distribution.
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
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); rej(new Error("timeout")); } }, 120000);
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

  const script = [
    "(() => {",
    "  const root = window.__WEST_LAKE_SCENE__;",
    "  let w = null, b = null;",
    "  root.traverse(o => {",
    "    if (o.name === 'lake-water') w = o;",
    "    if (o.name === 'basin') b = o;",
    "  });",
    "  const out = {};",
    "  if (w) {",
    "    out.water = {",
    "      visible: w.visible,",
    "      matVisible: w.material.visible,",
    "      opacity: w.material.opacity,",
    "      transparent: w.material.transparent,",
    "      depthWrite: w.material.depthWrite,",
    "      depthTest: w.material.depthTest,",
    "      renderOrder: w.renderOrder,",
    "      side: w.material.side,",
    "      posY: w.position.y,",
    "      frustumCulled: w.frustumCulled,",
    "      geoBB: (() => { w.geometry.computeBoundingBox(); const bb=w.geometry.boundingBox; return [bb.min.y, bb.max.y]; })(),",
    "    };",
    "  }",
    "  if (b) {",
    "    const p = b.geometry.attributes.position;",
    "    let above = 0, below = 0, maxY = -1e9, aboveSamples = [];",
    "    for (let i = 0; i < p.count; i++) {",
    "      const y = p.getY(i);",
    "      if (y > 0) { above++; if (aboveSamples.length < 6) aboveSamples.push([+p.getX(i).toFixed(0), +y.toFixed(2), +p.getZ(i).toFixed(0)]); }",
    "      else below++;",
    "      if (y > maxY) maxY = y;",
    "    }",
    "    out.basin = { verts: p.count, aboveWater: above, belowWater: below, maxY: +maxY.toFixed(2), aboveSamples };",
    "  }",
    "  return JSON.stringify(out, null, 1);",
    "})()",
  ].join("\n");

  console.log(await ev(cdp, script));
  process.exit(0);
})().catch((e) => { console.error("FAIL:", e); process.exit(2); });
