// Diagnostic: find the correct OSM identifiers for West Lake water body.
const https = require("https");
const fs = require("fs");

function post(host, path, body, cb) {
  const req = https.request(
    {
      host, path, method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "Content-Length": Buffer.byteLength(body),
        "User-Agent": "WestLakeExplorer/0.1",
      },
      rejectUnauthorized: false, timeout: 120000,
    },
    (res) => {
      let c = [];
      res.on("data", (d) => c.push(d));
      res.on("end", () => {
        const t = Buffer.concat(c).toString("utf8");
        console.log("HTTP", res.statusCode, "bytes", t.length);
        console.log(t.slice(0, 3000));
        cb(t);
      });
    }
  );
  req.on("error", (e) => { console.log("ERR", e.message); cb(null); });
  req.on("timeout", () => { console.log("timeout"); req.destroy(); cb(null); });
  req.write(body); req.end();
}

// Minimal sanity query
const q = process.argv[2];
post("overpass-api.de", "/api/interpreter", "data=" + encodeURIComponent(q), () => process.exit(0));
