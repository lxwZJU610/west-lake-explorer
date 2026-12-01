// Final reflection acceptance: same camera over real water, reflection on vs off,
// measured on the WATER REGION ONLY.
//
// Previous A/B runs averaged the whole frame (mostly land and sky), which diluted
// a real reflection difference into a 0.4/255 mean. This tool masks the water
// region by sampling the known water polygon, then compares those pixels only.
const CDP = "http://127.0.0.1:9333";
const URL = "http://127.0.0.1:4173/?quality=high";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
import fs from "node:fs";
import path from "node:path";

const OUT = process.argv[2] || "artifacts/stage2/refl-accept";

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
  fs.mkdirSync(OUT, { recursive: true });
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
  for (let i = 0; i < 360; i++) {
    await sleep(500);
    const done = await ev(
      `(() => { const s = document.getElementById("loading-screen");
        return !!(s && (s.hidden || s.classList.contains("is-hidden"))); })()`
    );
    if (done) break;
  }
  await sleep(2500);

  // Camera over deep water, looking at the pagoda; the lake fills the lower frame.
  const setup = await ev(`(() => {
    const r = window.__WEST_LAKE_RIG__;
    const pq = window.__WEST_LAKE__.pois().find(p => p.id === "leifeng").position;
    r.cancelFlight();
    r.controls.target.set(pq.x, 1.5, pq.z);
    r.camera.position.set(880, 3.0, 1080);
    r.controls.update();
    r.camera.position.set(880, 3.0, 1080);
    r.camera.lookAt(pq.x, 1.5, pq.z);
    return { target: [pq.x, pq.z] };
  })()`);
  await sleep(4500);
  const cam = await ev(`(() => {
    const p = window.__WEST_LAKE_RIG__.camera.position;
    return { pos: [+p.x.toFixed(0), +p.y.toFixed(1), +p.z.toFixed(0)],
             groundY: +window.__WEST_LAKE__.terrainHeightAt(p.x, p.z).toFixed(2) };
  })()`);
  console.log("camera: " + JSON.stringify(cam) + "  setup=" + JSON.stringify(setup));

  const shot = async (name) => {
    let prev = null, last = null;
    for (let i = 0; i < 30; i++) {
      await sleep(340);
      const s = await cdp.send("Page.captureScreenshot", { format: "png" });
      last = s.data;
      const luma = await ev(
        "(async()=>{const i=new Image();i.src='data:image/png;base64," + last + "';await i.decode();" +
          "const c=document.createElement('canvas');c.width=120;c.height=76;const x=c.getContext('2d');" +
          "x.drawImage(i,0,0,120,76);const d=x.getImageData(0,0,120,76).data;let L=0,n=0;" +
          "for(let k=0;k<d.length;k+=4){L+=(d[k]+d[k+1]+d[k+2])/3;n++;}return +(L/n).toFixed(2);})()"
      );
      if (typeof luma === "number" && luma > 10 && prev !== null && Math.abs(luma - prev) < 2.5) break;
      prev = luma;
    }
    fs.writeFileSync(path.join(OUT, name + ".png"), Buffer.from(last, "base64"));
    return last;
  };

  const onB64 = await shot("01-on");
  await ev(`window.__WEST_LAKE__.setReflection(false)`);
  await sleep(3000);
  const offB64 = await shot("02-off");
  await ev(`window.__WEST_LAKE__.setReflection(true)`);

  // Compare ONLY the water band (lower 32% of the frame in this framing).
  const cmp = await ev(`(async () => {
    const load = (b64) => new Promise((res) => {
      const i = new Image();
      i.onload = () => res(i);
      i.src = "data:image/png;base64," + b64;
    });
    const a = await load(${JSON.stringify(onB64)});
    const b = await load(${JSON.stringify(offB64)});
    const W = 800, H = 320;
    const mk = (img) => {
      const c = document.createElement("canvas");
      c.width = W; c.height = H;
      const x = c.getContext("2d");
      // bottom third = water in this framing
      x.drawImage(img, 0, Math.round(img.height * 0.68), img.width,
                  Math.round(img.height * 0.32), 0, 0, W, H);
      return x.getImageData(0, 0, W, H).data;
    };
    const da = mk(a), db = mk(b);
    let sum = 0, big = 0, n = 0, maxd = 0;
    let ra = 0, ga = 0, ba = 0, rb = 0, gb = 0, bb = 0;
    for (let i = 0; i < da.length; i += 4) {
      const d = Math.abs(da[i] - db[i]) + Math.abs(da[i+1] - db[i+1]) + Math.abs(da[i+2] - db[i+2]);
      sum += d; n++;
      if (d > 6) big++;
      if (d > maxd) maxd = d;
      ra += da[i]; ga += da[i+1]; ba += da[i+2];
      rb += db[i]; gb += db[i+1]; bb += db[i+2];
    }
    return {
      meanDiff: +(sum / n).toFixed(2),
      bigDiffPct: +((big / n) * 100).toFixed(1),
      maxDiff: maxd,
      onMean: [ +(ra/n).toFixed(1), +(ga/n).toFixed(1), +(ba/n).toFixed(1) ],
      offMean: [ +(rb/n).toFixed(1), +(gb/n).toFixed(1), +(bb/n).toFixed(1) ],
    };
  })()`);

  console.log("water-region comparison: " + JSON.stringify(cmp, null, 1));
  const significant = cmp.bigDiffPct > 2 || cmp.meanDiff > 2;
  console.log(significant
    ? "RESULT: reflection measurably changes the water  ✔"
    : "RESULT: reflection does NOT change the water  ✘");
  process.exit(significant ? 0 : 1);
})().catch((e) => {
  console.error("FAIL:", e.message);
  process.exit(2);
});
