// Run an Overpass query read from a UTF-8 file (avoids shell encoding issues).
const https = require("https");
const fs = require("fs");

const queryFile = process.argv[2];
const outFile = process.argv[3] || null;
const query = fs.readFileSync(queryFile, "utf8");

const endpoints = [
  "overpass-api.de",
  "overpass.kumi.systems",
  "overpass.private.coffee",
  "overpass.osm.jp",
];

function post(host, body) {
  return new Promise((resolve) => {
    const req = https.request(
      {
        host, path: "/api/interpreter", method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
          "Content-Length": Buffer.byteLength(body),
          "User-Agent": "WestLakeExplorer/0.1 (educational)",
        },
        rejectUnauthorized: false, timeout: 150000,
      },
      (res) => {
        const c = [];
        res.on("data", (d) => c.push(d));
        res.on("end", () => {
          const t = Buffer.concat(c).toString("utf8");
          resolve({ status: res.statusCode, text: t });
        });
      }
    );
    req.on("error", (e) => resolve({ status: 0, text: "ERR " + e.message }));
    req.on("timeout", () => { req.destroy(); resolve({ status: 0, text: "timeout" }); });
    req.write(body); req.end();
  });
}

(async () => {
  for (const host of endpoints) {
    console.log("-> trying", host);
    const r = await post(host, "data=" + encodeURIComponent(query));
    console.log("   HTTP", r.status, "bytes", r.text.length);
    if (r.status === 200) {
      if (outFile) { fs.writeFileSync(outFile, r.text); console.log("   wrote", outFile); }
      else console.log(r.text.slice(0, 4000));
      process.exit(0);
    }
    console.log("   " + r.text.replace(/\s+/g, " ").slice(0, 200));
  }
  console.log("ALL_ENDPOINTS_FAILED");
  process.exit(2);
})();
