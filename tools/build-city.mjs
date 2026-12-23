// Run from the repository root with the three Overpass responses. See docs/CITY.md.
import { readFileSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
const path = "public/models/hangzhou.json";
const files = process.argv.slice(2);
const strata = { primary: 14, secondary: 11, tertiary: 8, trunk: 16, residential: 5, pedestrian: 5 };
const samples = JSON.parse(readFileSync("data/cnbh.json", "utf8"));
const anchors = new Map([
  [28789916, ["杭州大厦A座", 103.6]], [543828802, ["友好饭店", 70]],
  [331537617, ["杭州大酒店", 112]], [586065223, ["环球中心", 170]],
  [1071415098, ["杭州中心", 130]], [513264350, ["来福士广场", 250]],
  [626838544, ["杭州国际会议中心", 85]]
]);

function processWay({id, tags: t, geometry, nodes}, out) {
  if (!geometry || geometry.some(p => !p) || t.tunnel || +t.layer < 0) return;
  const name = t.name ?? "";
  const line = [];
  for (const {lon,lat} of geometry) {
    const x = Math.round((lon - 120.1384) * 96246.285 * 10);
    const z = Math.round((30.246 - lat) * 111132.92 * 10);
    if (line.at(-2) !== x || line.at(-1) !== z) line.push(x,z);
  }
  if (line.length < 4 || line.some(v => Math.abs(v) > 96000)) return;
  if (!t.building && !t["building:part"]) {
    if (!strata[t.highway] || t.bridge || t.area === "yes" || /白堤|苏堤|孤山路|断桥/.test(name)) return;
    const width = parseFloat(t.width) || (+t.lanes * 3.25) || strata[t.highway] * (t.oneway === "yes" ? 0.62 : 1);
    out.roads.push([id,name,t.highway,Math.round(Math.max(3,Math.min(25,width))*10)/10,line]);
    return;
  }
  if (nodes[0] !== nodes.at(-1) || line.length < 8 || /^(no|roof|construction|ruins|train_station|transportation)$/.test(t.building)) return;
  if ([229726934,1446296034,548510277,967031451].includes(id) || /雷峰塔|保俶塔|湖心亭|三潭印月/.test(name)) return;
  if (!t.building && !anchors.has(id) && !(parseFloat(t.height) > 95)) return;
  line.splice(-2);
  const x = line[0]/10, z = line[1]/10;
  const area = Math.abs(line.reduce((s,v,i) => i%2 ? s : s + v*line[(i+3)%line.length] - line[i+1]*line[(i+2)%line.length],0))/200;
  if (area < 70 || area > 54000 || Math.hypot(x,z)>8750) return;
  let h = parseFloat(t.height), source = "osm";
  if (anchors.has(id)) {
    h = anchors.get(id)[1];
    source = "reference";
  } else if (!(h >= 3 && h <= 320)) {
    source = "levels";
    h = +t["building:levels"] * 3.3;
    if (!(h >= 3 && h <= 300)) {
      source = "estimate";
      const urban = x > 1730 || z < -1900;
      const core = x > 2150 || z < -2400;
      if (/大厦|写字楼|商务中心/.test(name)) h = core ? 57 : 33;
      else if (/酒店|饭店|宾馆/.test(name) || t.building === "hotel") h = core ? 38 : urban ? 24 : 14;
      else if (!urban || area < 185) h = area < 360 ? 6.5 : 10;
      else if (/apartments|residential/.test(t.building)) h = core && area > 600 ? 24 : 17;
      else if (/office|commercial|retail/.test(t.building)) h = core ? 28 : 17;
      else h = area < 300 ? 10 : area < 900 ? 15 : 20;
      // CNBH smooths towers and small houses into the surrounding block.
      // Constrain the adjustment to two storeys on ordinary urban buildings.
      if (urban && area >= 300 && h >= 10 && h <= 30 && samples[id] != null) {
        const median = samples[id];
        assert.ok(Number.isFinite(median) && median >= 3 && median <= 320);
        h += Math.max(-6, Math.min(6, (median - h) * 0.55));
        source = "cnbh";
      }
    }
  }
  out.buildings.push([id,anchors.get(id)?.[0] || name, t.building || "part",Math.round(h*10)/10,source,line]);
}

if (files.length) {
  assert.equal(files.length,3);
  const out = { attribution:"© OpenStreetMap contributors, ODbL 1.0", heightInput:"Wu (2022), CNBH-10m 2020, doi:10.5281/zenodo.7064268, CC BY 4.0, blended", dates:[], buildings:[],roads:[] };
  const seen = new Set();
  for (const file of files) {
    const data=JSON.parse(readFileSync(file,"utf8"));
    assert.ok(!data.remark && data.elements.length > 100);
    out.dates.push(data.osm3s.timestamp_osm_base);
    for (const way of data.elements) {
      if (way.type !== "way" || seen.has(way.id)) continue;
      seen.add(way.id);
      processWay(way,out);
    }
  }
  writeFileSync(path,JSON.stringify(out)+"\n");
}
const data=JSON.parse(readFileSync(path,"utf8"));
const counts={}, ids=new Set();
for (const row of [...data.buildings,...data.roads]) {
  const [id,,,height]=row, coords=row.at(-1);
  assert.ok(!ids.has(id) && height>0 && height<=320 && coords.length%2===0 && coords.every(Number.isInteger));
  ids.add(id);
  if (row.length===6) {
    assert.ok(coords.length>=6);
    if (row[4] === "cnbh") assert.ok(samples[id] && height >= 4 && height <= 36);
    if (anchors.has(id)) assert.equal(height, anchors.get(id)[1]);
    counts[row[4]]=(counts[row[4]]||0)+1;
  }
}
for (const id of anchors.keys()) assert.ok(ids.has(id),"Missing landmark "+id);
assert.ok(data.buildings.length>5000 && data.roads.length>900);
console.log(data.dates, data.buildings.length,counts,data.roads.length);
