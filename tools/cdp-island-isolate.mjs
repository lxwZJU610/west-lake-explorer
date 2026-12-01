// Isolate which mesh draws the dark band around the islands.
//
// Three separate hypotheses were tried and none removed it, so this stops guessing:
// it captures the same view with each candidate mesh hidden in turn, and reports
// which removal changes the rim.
const CDP = "http://127.0.0.1:9333";
const URL = "http://127.0.0.1:4173/?quality=high";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
import fs from "node:fs";
import path from "node:path";

const OUT = process.argv[2] || "artifacts/island-isolate";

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
  await sleep(1200);
  const res = await fetch(CDP + "/json/new?about:blank", { method: "PUT" });
  const t = await res.json();
  const cdp = await connect(t.webSocketDebuggerUrl);
  const ev = async (expression) => {
    const q = await cdp.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (q.exceptionDetails) throw new Error(JSON.stringify(q.exceptionDetails).slice(0, 900));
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
    const ready = await ev(
      `(() => { const s = document.getElementById("loading-screen");
        return !!(s && (s.hidden || s.classList.contains("is-hidden"))); })()`
    );
    if (ready) break;
  }
  await sleep(2000);

  // Hide UI.
  await ev(`(() => {
    const s = document.createElement("style");
    s.textContent = "#hud,#label-layer,.overlay,#panel-pois,#poi-info,#stats,#attribution" +
                    ",#help-panel,#export-panel{display:none!important}";
    document.head.appendChild(s);
    return 1;
  })()`);

  // Frame the foreground island so the rim fills a good part of the image.
  await ev(`(() => {
    const r = window.__WEST_LAKE_RIG__;
    r.cancelFlight();
    r.controls.target.set(520, 0, 1480);
    r.camera.position.set(520, 260, 1900);
    r.controls.update();
    r.camera.position.set(520, 260, 1900);
    r.camera.lookAt(520, 0, 1480);
    return 1;
  })()`);
  await sleep(4000);

  // List every mesh whose name suggests it could be the rim.
  const names = await ev(`(() => {
    const out = [];
    window.__WEST_LAKE_SCENE__.traverse((o) => {
      if (!o.isMesh || !o.geometry) return;
      const n = o.name || "";
      if (!n) return;
      if (/island|shore|skirt|bank|water|lakebed|bed/.test(n)) out.push(n);
    });
    return out;
  })()`);
  console.log("候选网格: " + JSON.stringify(names));

  const shot = async (name) => {
    let prev = null, last = null;
    for (let i = 0; i < 25; i++) {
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
    console.log("  wrote " + name);
  };

  await shot("00-all");

  // Hide candidates one at a time (as a group, by name prefix).
  const toTest = [
    "shoreline-rocks",
    "island-skirt",
  ];
  for (const prefix of toTest) {
    const hid = await ev(
      `(() => {
         const scene = window.__WEST_LAKE_SCENE__;
         const hit = [];
         scene.traverse((o) => {
           if (o.isMesh && (o.name || "").startsWith(${JSON.stringify(prefix)})) {
             o.visible = false;
             hit.push(o.name);
           }
         });
         return hit.length;
       })()`
    );
    console.log(`隐藏 ${prefix}: ${hid} 个`);
    if (hid > 0) {
      await sleep(2000);
      await shot("hide-" + prefix);
    }
    // Restore.
    await ev(
      `(() => {
         const scene = window.__WEST_LAKE_SCENE__;
         scene.traverse((o) => {
           if (o.isMesh && (o.name || "").startsWith(${JSON.stringify(prefix)})) o.visible = true;
         });
         return 1;
       })()`
    );
  }

  console.log("\n对比 " + OUT + " 下的图片，找出哪一张里黑色描边消失。");
  process.exit(0);
})().catch((e) => {
  console.error("FAIL:", e.message || e);
  process.exit(2);
});
