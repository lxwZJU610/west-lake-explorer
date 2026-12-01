// Fetch real geodata for West Lake from Overpass API (OSM).
// Usage: node data/fetch.cjs <outfile> <queryFile>
const https = require("https");
const fs = require("fs");

const outFile = process.argv[2];
const query = fs.readFileSync(process.argv[3], "utf8");

function post(host, path, body, cb) {
  const req = https.request(
    {
      host,
      path,
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "Content-Length": Buffer.byteLength(body),
        "User-Agent": "WestLakeExplorer/0.1 (educational digital-twin)",
      },
      rejectUnauthorized: false,
      timeout: 120000,
    },
    (res) => {
      let chunks = [];
      res.on("data", (d) => chunks.push(d));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        console.log("HTTP", res.statusCode, "bytes", text.length);
        if (res.statusCode === 200) {
          fs.writeFileSync(outFile, text);
          console.log("wrote", outFile);
        } else {
          console.log(text.slice(0, 400));
        }
        cb(res.statusCode === 200);
      });
    }
  );
  req.on("error", (e) => {
    console.log("ERR", e.message);
    cb(false);
  });
  req.on("timeout", () => {
    console.log("timeout");
    req.destroy();
    cb(false);
  });
  req.write(body);
  req.end();
}

const endpoints = [
  "overpass-api.de",
  "overpass.kumi.systems",
  "overpass.private.coffee",
];

let i = 0;
(function next() {
  if (i >= endpoints.length) {
    console.log("ALL_ENDPOINTS_FAILED");
    process.exit(2);
  }
  const host = endpoints[i++];
  console.log("trying", host);
  post(host, "/api/interpreter", "data=" + encodeURIComponent(query), (ok) => {
    if (ok) process.exit(0);
    next();
  });
})();
