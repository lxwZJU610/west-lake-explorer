// Verify the per-instance culling does not pop.
//
// `applyInstanceCulling` truncates each tier mesh's `count` to the nearest instances
// within a radius of the camera. That is a real visibility change, so it can produce a
// POP if the cutoff moves in large jumps, or if an instance is culled while still large
// on screen.
//
// This walks the camera along 苏堤 in small steps and records, per step, how many
// instances each tier draws. A smooth culling scheme changes the count gradually; a
// broken one shows single-step drops of a large fraction.
//
// Run: node tools/cdp-verify-cull-continuity.mjs [cdp] [url]
const CDP = process.argv[2] || "http://127.0.0.1:9333";
const URL = process.argv[3] || "http://127.0.0.1:4173/?quality=high";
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

async function connect(u) {
  const ws = new WebSocket(u);
  await new Promise((res, rej) => {
    ws.addEventListener("open", res, { once: true });
    ws.addEventListener("error", () => rej(new Error("ws fail")), { once: true });
  });
  return new Cdp(ws);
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
  await sleep(1200);
  const res = await fetch(CDP + "/json/new?about:blank", { method: "PUT" });
  const tab = await res.json();
  const cdp = await connect(tab.webSocketDebuggerUrl);
  const ev = async (expression) => {
    const r = await cdp.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 800));
    return r.result?.value;
  };

  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 1280,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await cdp.send("Page.navigate", { url: URL });
  for (let i = 0; i < 400; i++) {
    await sleep(500);
    const ready = await ev(
      `(() => { const s = document.getElementById("loading-screen");
        return !!(s && (s.hidden || s.classList.contains("is-hidden"))); })()`
    );
    if (ready) break;
  }
  await sleep(3000);

  // Walk the camera along 苏堤 in 12 m steps and record the per-tier instance counts.
  const samples = [];
  const STEPS = 120;
  for (let step = 0; step <= STEPS; step++) {
    const t = step / STEPS;
    const counts = await ev(`(() => {
      const r = window.__WEST_LAKE_RIG__;
      r.cancelFlight();
      const poi = window.__WEST_LAKE__.pois().find((p) => p.id === "sudi").position;
      // Move along the causeway axis (roughly north-south) at eye height.
      const x = poi.x;
      const z = poi.z - 240 + ${t} * 480;
      r.controls.target.set(x, 6, z - 60);
      r.camera.position.set(x, 6.5, z);
      r.controls.update();
      r.camera.position.set(x, 6.5, z);
      r.camera.lookAt(x, 6, z - 60);
      return null;
    })()`);
    void counts;
    // Let the vegetation update pick up the new camera position.
    await sleep(220);
    const rec = await ev(`(() => {
      const scene = window.__WEST_LAKE_SCENE__;
      const out = {};
      scene.traverse((o) => {
        if (!o.isInstancedMesh || !o.visible) return;
        if (!/树|松|柳|阔叶|桃|灌木/.test(o.name)) return;
        out[o.name] = o.count;
      });
      return out;
    })()`);
    samples.push(rec);
  }

  // Largest single-step change per mesh.
  const names = new Set();
  for (const s of samples) for (const k of Object.keys(s)) names.add(k);
  const jumps = [];
  for (const name of names) {
    let worst = 0;
    let worstAt = -1;
    let base = 0;
    for (let i = 1; i < samples.length; i++) {
      const a = samples[i - 1][name] ?? 0;
      const b = samples[i][name] ?? 0;
      const d = Math.abs(b - a);
      if (d > worst) {
        worst = d;
        worstAt = i;
        base = Math.max(a, b);
      }
    }
    if (base > 0) {
      jumps.push({ name, worst, worstAt, base, pct: +((worst / base) * 100).toFixed(1) });
    }
  }
  jumps.sort((a, b) => b.pct - a.pct);

  console.log("=== 逐实例裁剪连续性（沿苏堤 40 步）===\n");
  console.log("  网格                         最大单步变化  占该网格峰值");
  for (const j of jumps.slice(0, 14)) {
    console.log(
      `  ${j.name.padEnd(28)} ${String(j.worst).padStart(9)}  ${String(j.pct).padStart(7)}%`
    );
  }

  console.log("\n--- 断言 ---");
  let fail = 0;
  const check = (ok, label, detail) => {
    console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail ? "  (" + detail + ")" : ""}`);
    if (!ok) fail++;
  };
  check(jumps.length > 0, "采样到植被实例计数", `${jumps.length} 个网格`);
  const worstPct = jumps.length ? jumps[0].pct : 0;
  // A pop would be a step that removes a large fraction at once. With 12 m camera steps
  // and a 2500 m cull radius, geometry changes should be a fraction of a percent.
  check(worstPct < 8, "最大单步裁剪变化 < 8%（无突跳）", `最大 ${worstPct}%`);
  // The counts must actually be changing: if they never move, culling is not running.
  const moved = jumps.filter((j) => j.worst > 0).length;
  check(moved > 0, "裁剪确实在随相机移动而生效", `${moved} 个网格有变化`);

  console.log("");
  console.log(fail === 0 ? "=== 裁剪连续性: 全部通过 ===" : `=== 裁剪连续性: ${fail} 项未通过 ===`);
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => {
  console.error("FAIL:", e.message || e);
  process.exit(2);
});
