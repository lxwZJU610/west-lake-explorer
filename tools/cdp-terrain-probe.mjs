// Sanity-check what terrainHeightAt actually returns over the lake.
const CDP = "http://127.0.0.1:9333";
const URL = "http://127.0.0.1:4173/?quality=high";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    ws.addEventListener("message", (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id !== undefined && this.pending.has(m.id)) {
        const { resolve, reject } = this.pending.get(m.id);
        this.pending.delete(m.id);
        m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      this.pending.set(id, { resolve: res, reject: rej });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          rej(new Error("timeout " + method));
        }
      }, 300000);
    });
  }
}

(async () => {
  const list = await (await fetch(CDP + "/json/list")).json();
  for (const t of list) {
    if (t.type === "page") {
      try {
        await fetch(CDP + "/json/close/" + t.id);
      } catch {
        /* ignore */
      }
    }
  }
  await sleep(1500);
  const res = await fetch(CDP + "/json/new?about:blank", { method: "PUT" });
  const t = await res.json();
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((a, b) => {
    ws.addEventListener("open", a, { once: true });
    ws.addEventListener("error", () => b(new Error("ws")), { once: true });
  });
  const cdp = new Cdp(ws);
  const ev = async (expression) => {
    const q = await cdp.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (q.exceptionDetails) throw new Error(JSON.stringify(q.exceptionDetails).slice(0, 700));
    return q.result?.value;
  };
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await cdp.send("Page.navigate", { url: URL });
  for (let i = 0; i < 360; i++) {
    await sleep(500);
    const done = await ev(
      `(() => { const s = document.getElementById("loading-screen");
        return !!(s && (s.hidden || s.classList.contains("is-hidden"))); })()`
    );
    if (done) break;
  }
  await sleep(2500);

  const out = await ev(`(() => {
    const h = window.__WEST_LAKE__.terrainHeightAt;
    const pts = [
      ["origin", 0, 0],
      ["north", 0, -600],
      ["south", 0, 600],
      ["east", 600, 0],
      ["west", -600, 0],
      ["mid-lake", -200, 200],
      ["near-leifeng", 500, 1200],
    ];
    const rows = pts.map(([n, x, z]) => ({ n, x, z, y: h(x, z) }));
    // Count how many grid samples are below the waterline.
    let below = 0, total = 0, minY = Infinity;
    for (let x = -1500; x <= 1500; x += 100) {
      for (let z = -1500; z <= 1500; z += 100) {
        const y = h(x, z);
        total++;
        if (y !== null && y < 0) below++;
        if (y !== null && y < minY) minY = y;
      }
    }
    return { rows, belowPct: +((below / total) * 100).toFixed(1), minY: +minY.toFixed(2), total };
  })()`);
  console.log(JSON.stringify(out, null, 1));
  process.exit(0);
})().catch((e) => {
  console.error("FAIL:", e.message);
  process.exit(2);
});
