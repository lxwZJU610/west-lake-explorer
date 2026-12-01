const https = require("https");
const q = '[out:json][timeout:90];relation["natural"="water"]["name"~"西湖"](30.20,120.10,30.30,120.20);out geom;';
const body = "data=" + encodeURIComponent(q);
const req = https.request({host:"overpass-api.de",path:"/api/interpreter",method:"POST",
  headers:{"Content-Type":"application/x-www-form-urlencoded","Content-Length":Buffer.byteLength(body),"User-Agent":"WestLakeExplorer/0.1"}},
  res=>{ let c=""; res.on("data",d=>c+=d); res.on("end",()=>{ console.log("HTTP",res.statusCode,"len",c.length); (await import("node:fs")).default.writeFileSync(process.argv[2],c); }); });
req.on("error",e=>{ console.log("ERR",e.message); process.exit(1); });
req.write(body); req.end();
