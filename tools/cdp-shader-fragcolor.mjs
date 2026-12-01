// Find every assignment to gl_FragColor in the compiled water shader and report
// their order, to see whether the reflection block is overwritten later.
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

const READY = `(() => {
  const s = document.getElementById("loading-screen");
  return !!(s && (s.hidden || s.classList.contains("is-hidden")));
})()`;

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
    if (await ev(READY)) break;
  }
  await sleep(2500);

  const out = await ev(`(() => {
    const shader = window.__WATER_SHADER__;
    if (!shader) return { ok: false };
    const src = shader.fragmentShader || "";
    const lines = src.split("\\n");
    const hits = [];
    lines.forEach((ln, i) => {
      if (ln.includes("gl_FragColor")) {
        hits.push({ line: i + 1, text: ln.trim().slice(0, 120) });
      }
    });
    const reflIdx = lines.findIndex((l) => l.includes("uReflectionStrength > 0.001"));
    return {
      ok: true,
      totalLines: lines.length,
      fragColorAssignments: hits,
      reflectionBlockLine: reflIdx < 0 ? null : reflIdx + 1,
      // Peek at what comes AFTER the reflection block.
      matrix: Array.from(shader.uniforms.uReflectionMatrix.value.elements).map(v => +v.toFixed(3)),
      strength: shader.uniforms.uReflectionStrength.value,
      gain: shader.uniforms.uReflectionGain.value,
      mapBound: !!shader.uniforms.uReflectionMap.value,
    };
  })()`);

  console.log(JSON.stringify(out, null, 1).slice(0, 6000));
  process.exit(0);
})().catch((e) => {
  console.error("FAIL:", e.message);
  process.exit(2);
});
