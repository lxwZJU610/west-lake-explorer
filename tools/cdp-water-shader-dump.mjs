// Dump the COMPILED fragment shader of the water material.
//
// Reading the generated GLSL is the only way to tell whether the reflection block
// actually made it into the program the GPU runs, or whether it was replaced by
// something later in the pipeline.
const CDP = "http://127.0.0.1:9333";
const URL = "http://127.0.0.1:4173/?quality=high";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
import fs from "node:fs";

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

  const src = await ev(`(() => {
    const shader = window.__WATER_SHADER__;
    if (!shader) return { ok: false, reason: "no __WATER_SHADER__" };
    const fsSrc = shader.fragmentShader || "";
    return {
      ok: true,
      length: fsSrc.length,
      hasReflUV: fsSrc.includes("reflUV"),
      hasStrength: fsSrc.includes("uReflectionStrength"),
      hasSample: fsSrc.includes("texture2D(uReflectionMap"),
      // Show the block around the reflection lookup.
      excerpt: (() => {
        const i = fsSrc.indexOf("uReflectionStrength");
        if (i < 0) return null;
        return fsSrc.slice(Math.max(0, i - 600), i + 1400);
      })(),
      tail: fsSrc.slice(-1200),
    };
  })()`);

  if (!src.ok) {
    console.log("FAIL: " + src.reason);
    process.exit(1);
  }
  console.log("shader length: " + src.length);
  console.log("has reflUV: " + src.hasReflUV);
  console.log("has uReflectionStrength: " + src.hasStrength);
  console.log("has texture2D(uReflectionMap: " + src.hasSample);
  fs.writeFileSync("artifacts/stage2/water-fragment.glsl", src.excerpt || "", "utf8");
  fs.writeFileSync("artifacts/stage2/water-fragment-tail.glsl", src.tail || "", "utf8");
  console.log("\n=== reflection block (saved to artifacts/stage2/water-fragment.glsl) ===");
  console.log(src.excerpt || "(not found)");
  process.exit(0);
})().catch((e) => {
  console.error("FAIL:", e.message);
  process.exit(2);
});
