// Fetch real DEM elevation tiles for the West Lake basin and bake them into a
// compact height grid the scene can sample.
//
// Source: AWS Open Data "Terrain Tiles" (Terrarium / Mapzen encoding), which is
// derived from SRTM, GMTED and national elevation datasets. No API key required.
//   https://registry.opendata.aws/terrain-tiles/
//   Encoding: e = (R * 256 + G + B / 256) - 32768   (metres)
//
// Output: data/dem_xihu_z14.json  — a regular lon/lat grid of elevations (metres),
// trimmed to the lake basin and its surrounding hills.
//
// Run:  node data/fetch-dem.cjs
const https = require("node:https");
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");

// --- Area of interest ------------------------------------------------------
// Covers West Lake plus the surrounding hills (~9 km across), so the skyline
// and every landmark's hill are inside the sampled area.
const BBOX = {
  south: 30.205, // lat
  north: 30.290,
  west: 120.100,
  east: 120.180,
};

// Tiles are 256x256. Zoom 12 gives ~38 m/px at this latitude — a good balance
// between fidelity and download size.
const ZOOM = 14;

// --- Web Mercator helpers --------------------------------------------------
function lon2tileX(lon, z) {
  return ((lon + 180) / 360) * Math.pow(2, z);
}
function lat2tileY(lat, z) {
  const rad = (lat * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * Math.pow(2, z);
}
function tileX2lon(x, z) {
  return (x / Math.pow(2, z)) * 360 - 180;
}
function tileY2lat(y, z) {
  const n = Math.PI - (2 * Math.PI * y) / Math.pow(2, z);
  return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
}

// --- Minimal PNG decoder (Terrarium tiles are 8-bit RGB, no interlace) ------
function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error("not a PNG");
  let off = 8;
  let width = 0, height = 0, bitDepth = 0, colorType = 0;
  const idat = [];
  let palette = null;

  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString("ascii", off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      if (data[12] !== 0) throw new Error("interlaced PNG not supported");
    } else if (type === "PLTE") {
      palette = data;
    } else if (type === "IDAT") {
      idat.push(data);
    } else if (type === "IEND") {
      break;
    }
    off += 12 + len;
  }
  if (bitDepth !== 8) throw new Error("unsupported bit depth " + bitDepth);

  const raw = zlib.inflateSync(Buffer.concat(idat));
  const channels = colorType === 2 ? 3 : colorType === 6 ? 4 : colorType === 3 ? 1 : 0;
  if (!channels) throw new Error("unsupported color type " + colorType);

  const stride = width * channels;
  const out = Buffer.alloc(width * height * channels);
  let pos = 0;
  let prev = Buffer.alloc(stride);

  for (let y = 0; y < height; y++) {
    const filter = raw[pos++];
    const line = Buffer.from(raw.subarray(pos, pos + stride));
    pos += stride;
    // Undo the PNG scanline filter.
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? line[i - channels] : 0;
      const b = prev[i];
      const c = i >= channels ? prev[i - channels] : 0;
      let v = line[i];
      switch (filter) {
        case 1: v = (v + a) & 0xff; break;
        case 2: v = (v + b) & 0xff; break;
        case 3: v = (v + ((a + b) >> 1)) & 0xff; break;
        case 4: {
          const p = a + b - c;
          const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
          const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
          v = (v + pr) & 0xff;
          break;
        }
        default: break;
      }
      line[i] = v;
    }
    line.copy(out, y * stride);
    prev = line;
  }
  return { width, height, channels, data: out, palette };
}

function getPng(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      { timeout: 30000, rejectUnauthorized: false, headers: { "User-Agent": "WestLakeExplorer/0.1 (DEM fetch)" } },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error("HTTP " + res.statusCode + " for " + url));
          return;
        }
        const chunks = [];
        res.on("data", (d) => chunks.push(d));
        res.on("end", () => resolve(Buffer.concat(chunks)));
      }
    );
    req.on("error", reject);
    req.on("timeout", () => { req.destroy(); reject(new Error("timeout " + url)); });
  });
}

(async () => {
  const x0 = Math.floor(lon2tileX(BBOX.west, ZOOM));
  const x1 = Math.floor(lon2tileX(BBOX.east, ZOOM));
  const y0 = Math.floor(lat2tileY(BBOX.north, ZOOM));
  const y1 = Math.floor(lat2tileY(BBOX.south, ZOOM));
  const nx = x1 - x0 + 1;
  const ny = y1 - y0 + 1;
  console.log(`tiles: ${nx} x ${ny} = ${nx * ny} (zoom ${ZOOM})`);

  const mosaicW = nx * 256;
  const mosaicH = ny * 256;
  const elev = new Float32Array(mosaicW * mosaicH);

  let done = 0;
  for (let ty = 0; ty < ny; ty++) {
    for (let tx = 0; tx < nx; tx++) {
      const url = `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${ZOOM}/${x0 + tx}/${y0 + ty}.png`;
      let png;
      try {
        png = await getPng(url);
      } catch (e) {
        console.error("  failed", url, e.message);
        continue;
      }
      const img = decodePng(png);
      for (let py = 0; py < img.height; py++) {
        for (let px = 0; px < img.width; px++) {
          const si = (py * img.width + px) * img.channels;
          let r, g, b;
          if (img.channels === 3 || img.channels === 4) {
            r = img.data[si]; g = img.data[si + 1]; b = img.data[si + 2];
          } else {
            // Palette image
            const idx = img.data[si] * 3;
            r = img.palette[idx]; g = img.palette[idx + 1]; b = img.palette[idx + 2];
          }
          // Terrarium decoding -> metres above sea level.
          const h = (r * 256 + g + b / 256) - 32768;
          elev[(ty * 256 + py) * mosaicW + (tx * 256 + px)] = h;
        }
      }
      done++;
      process.stdout.write(`\r  tiles ${done}/${nx * ny}`);
    }
  }
  console.log("");

  // Sample the mosaic on a regular lon/lat grid covering the same bbox.
  const GRID = 321; // 161x161 samples (~56 m spacing over 9 km)
  const grid = [];
  let minH = Infinity, maxH = -Infinity;
  for (let gy = 0; gy < GRID; gy++) {
    const row = [];
    // north -> south
    const lat = BBOX.north + ((BBOX.south - BBOX.north) * gy) / (GRID - 1);
    for (let gx = 0; gx < GRID; gx++) {
      const lon = BBOX.west + ((BBOX.east - BBOX.west) * gx) / (GRID - 1);

      // lon/lat -> global pixel in the mosaic
      const gpx = (lon2tileX(lon, ZOOM) - x0) * 256;
      const gpy = (lat2tileY(lat, ZOOM) - y0) * 256;
      const ix = Math.max(0, Math.min(mosaicW - 1, Math.round(gpx)));
      const iy = Math.max(0, Math.min(mosaicH - 1, Math.round(gpy)));
      const h = elev[iy * mosaicW + ix] || 0;
      row.push(Math.round(h * 10) / 10);
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
    }
    grid.push(row);
  }

  const out = {
    source: "AWS Open Data — Terrain Tiles (Terrarium encoding), derived from SRTM/GMTED/national DEMs",
    license: "Public domain / Open Data (see registry.opendata.aws/terrain-tiles)",
    endpoint: "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png",
    zoom: ZOOM,
    bbox: BBOX,
    gridSize: GRID,
    /** Row 0 is NORTH, increasing rows go SOUTH. */
    orientation: "row0=north, col0=west",
    minElevation: minH,
    maxElevation: maxH,
    /** grid[row][col] = elevation in metres above sea level */
    grid,
  };

  const outPath = path.join(__dirname, "dem_xihu_z14.json");
  fs.writeFileSync(outPath, JSON.stringify(out));
  console.log(`wrote ${outPath}  (${(fs.statSync(outPath).size / 1024).toFixed(0)} KB)`);
  console.log(`elevation range: ${minH.toFixed(1)} .. ${maxH.toFixed(1)} m`);
  process.exit(0);
})().catch((e) => { console.error("FATAL", e); process.exit(1); });
