// Verify the water polygon and the terrain shore band actually meet.
//
// After switching the water surface to a true polygon triangulation, the water
// edge sits exactly on the surveyed shoreline. The terrain side has a shore band
// whose landward edge follows its own formula. If those two disagree the seam shows
// as a thin bright or dark line along the waterline.
//
// This tool samples points just inside and just outside the shoreline and reports
// the height of the terrain, the water plane, and whether anything covers the gap.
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
    if (q.exceptionDetails) throw new Error(JSON.stringify(q.exceptionDetails).slice(0, 800));
    return q.result?.value;
  };
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 1600,
    height: 1000,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await cdp.send("Page.navigate", { url: URL });
  for (let i = 0; i < 400; i++) {
    await sleep(500);
    if (await ev(READY)) break;
  }
  await sleep(3000);

  // Downward raystrike a transect perpendicular to the west shore and report what
  // is hit at each distance. A gap would show up as "nothing" right at the
  // shoreline.
  const out = await ev(`(() => {
    const scene = window.__WEST_LAKE_SCENE__;
    const R = window.__WEST_LAKE_RAYCASTER__;
    const Ctor = scene.position.constructor;   // THREE.Vector3

    const ray = new R();
    const down = new Ctor(0, -1, 0);
    const origin = new Ctor();

    const targets = [];
    scene.traverse((o) => { if (o.isMesh && o.visible) targets.push(o); });

    const probe = (x, z) => {
      origin.set(x, 40, z);
      ray.set(origin, down);
      ray.far = 200;
      const hits = ray.intersectObjects(targets, false);
      const first = hits.length ? hits[0] : null;
      return {
        x: +x.toFixed(1),
        z: +z.toFixed(1),
        hit: first ? first.object.name || first.object.type : null,
        y: first ? +first.point.y.toFixed(2) : null,
      };
    };

    // West shore transect near z = 620 (the low-altitude camera in the screenshots).
    const rows = [];
    for (let x = -420; x <= -300; x += 4) rows.push(probe(x, 620));
    return { rows };
  })()`);

  const rows = out.rows || [];
  console.log("x        hit                        y");
  let gaps = 0;
  for (const r of rows) {
    if (!r.hit) gaps++;
    console.log(
      String(r.x).padStart(7) +
        "  " +
        String(r.hit || "*** NOTHING ***").padEnd(26) +
        "  " +
        (r.y === null ? "-" : r.y)
    );
  }
  console.log("\npoints with NO geometry below: " + gaps + " / " + rows.length);
  process.exit(0);
})().catch((e) => {
  console.error("FAIL:", e.message);
  process.exit(2);
});
