// Capture the ACTUAL GLSL compile/link error for the water shader.
// WebGL only reports "program not valid" through one warning, so we hook
// console.error and getShaderInfoLog via the renderer's own debug hook.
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
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 900));
  return r.result?.value;
};

(async () => {
  const res = await fetch(`${CDP}/json/new?about:blank`, { method: "PUT" });
  const t = await res.json();
  const cdp = await connect(t.webSocketDebuggerUrl);

  const logs = [];
  cdp.on("Runtime.consoleAPICalled", (p) => {
    const text = (p.args || []).map((a) => a.value || a.description || "").join(" ");
    if (/shader|glsl|program|compile|ERROR/i.test(text)) logs.push(text);
  });

  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await cdp.send("Page.navigate", { url: URL });
  await sleep(14000);

  // Ask the renderer for material compile diagnostics.
  const diag = await ev(cdp, `(() => {
    const out = { logs: [], programs: 0 };
    try {
      const r = window.__WEST_LAKE_RENDERER__;
      if (r) {
        out.programs = r.info.programs ? r.info.programs.length : 0;
        // Find any program with diagnostics.
        const progs = r.info.programs || [];
        for (const p of progs) {
          if (p.diagnostics && p.diagnostics.runnable === false) {
            out.logs.push({
              name: p.name,
              vertex: (p.diagnostics.vertexShader && p.diagnostics.vertexShader.log) || '',
              fragment: (p.diagnostics.fragmentShader && p.diagnostics.fragmentShader.log) || '',
              program: (p.diagnostics.program && p.diagnostics.program.log) || '',
            });
          }
        }
      }
    } catch (e) { out.error = String(e); }
    return JSON.stringify(out, null, 1);
  })()`);
  console.log("=== RENDERER PROGRAM DIAGNOSTICS ===");
  console.log(diag);

  if (logs.length) {
    console.log("\n=== CONSOLE (shader related) ===");
    for (const l of logs.slice(0, 8)) console.log(l.slice(0, 2000));
  }
  process.exit(0);
})().catch((e) => { console.error("FAIL:", e); process.exit(2); });
