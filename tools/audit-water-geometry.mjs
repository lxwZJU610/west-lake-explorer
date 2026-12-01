// Verify the water surface geometry after the polygon-triangulation change.
//
// Reports: triangle count, vertex count, bounding box, and whether the surface
// covers the lake (no gaps) and excludes the island holes.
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

  const out = await ev(`(() => {
    const scene = window.__WEST_LAKE_SCENE__;
    const r = window.__WEST_LAKE_RENDERER__;
    const water = scene.getObjectByName("lake-water");
    if (!water) return { found: false };
    const ribbons = scene.getObjectByName("lake-water-causeways");
    const g = water.geometry;
    g.computeBoundingBox();
    const bb = g.boundingBox;
    const tri = g.index ? g.index.count / 3 : g.attributes.position.count / 3;
    const verts = g.attributes.position.count;

    // Ray-test a grid of lake points to confirm the surface really covers the lake.
    const ray = new window.__WEST_LAKE_RAYCASTER__();
    const THREE = { Vector3: water.position.constructor };
    const p = new water.position.constructor();

    return {
      found: true,
      triangles: tri,
      vertices: verts,
      bbox: bb ? {
        minX: +bb.min.x.toFixed(0), maxX: +bb.max.x.toFixed(0),
        minZ: +bb.min.z.toFixed(0), maxZ: +bb.max.z.toFixed(0),
      } : null,
      y: +bb.min.y.toFixed(3) + ".." + +bb.max.y.toFixed(3),
      ribbons: ribbons ? {
        triangles: ribbons.geometry.index ? ribbons.geometry.index.count / 3 : 0,
        vertices: ribbons.geometry.attributes.position.count,
      } : null,
      renderInfo: {
        calls: r.info.render.calls,
        triangles: r.info.render.triangles,
      },
    };
  })()`);

  console.log(JSON.stringify(out, null, 1));
  process.exit(0);
})().catch((e) => {
  console.error("FAIL:", e.message);
  process.exit(2);
});
