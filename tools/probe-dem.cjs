// Probe availability of real DEM elevation data for the West Lake basin.
// Tries several public endpoints and reports which (if any) respond.
const https = require("node:https");

const SITES = [
  // AWS Terrain Tiles (Terrarium encoding, no key required)
  { name: "AWS Terrarium", url: "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/10/850/421.png" },
  // Mapzen/Nextzen terrain tiles mirror
  { name: "AWS Terrarium alt", url: "https://elevation-tiles-prod.s3.amazonaws.com/terrarium/11/1700/842.png" },
  // OpenTopography SRTM API (may need key)
  { name: "OpenTopography", url: "https://portal.opentopography.org/API/globaldem?demtype=SRTMGL1&south=30.22&north=30.27&west=120.12&east=120.16&outputFormat=GTiff" },
];

function head(site) {
  return new Promise((resolve) => {
    const req = https.request(
      site.url,
      { method: "GET", timeout: 20000, rejectUnauthorized: false,
        headers: { "User-Agent": "WestLakeExplorer/0.1 (audit)" } },
      (res) => {
        const chunks = [];
        res.on("data", (d) => chunks.push(d));
        res.on("end", () => {
          const buf = Buffer.concat(chunks);
          resolve({ name: site.name, status: res.statusCode, type: res.headers["content-type"], bytes: buf.length });
        });
      }
    );
    req.on("error", (e) => resolve({ name: site.name, status: 0, error: e.message }));
    req.on("timeout", () => { req.destroy(); resolve({ name: site.name, status: 0, error: "timeout" }); });
    req.end();
  });
}

(async () => {
  for (const s of SITES) {
    const r = await head(s);
    console.log(
      `${r.name.padEnd(20)} status=${String(r.status).padEnd(4)} bytes=${String(r.bytes || 0).padEnd(8)} ${r.type || r.error || ""}`
    );
  }
  process.exit(0);
})();
