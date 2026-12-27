// Stamp only build output. Never infer a production revision from a mutable branch.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";

const sha = process.env.GITHUB_SHA;
const html = readFileSync("dist/index.html", "utf8");
const sw = readFileSync("dist/sw.js", "utf8");
const marker = '<span class="build-sha" id="build-sha">本地</span>';
assert.ok(html.includes(marker) && sw.includes('"__RELEASE_SHA__"'), "Missing revision markers");
assert.doesNotMatch(html, /(?:src|href)="\/(?!\/)/, "Root-relative URL outside Pages subpath");
for (const file of ["models/hangzhou.json", "models/forest.glb", "models/grove.glb",
  "models/leifeng.glb", "textures/foliage/leaf-color.jpg", "textures/pbr/clean_asphalt-Diffuse.jpg"]) {
  assert.ok(existsSync("dist/" + file), "Missing " + file);
}
if (process.env.GITHUB_ACTIONS || sha) {
  assert.match(sha ?? "", /^[a-f0-9]{40}$/);
  assert.equal(sha, execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim());
  const url = "https://github.com/lxwZJU610/west-lake-explorer/commit/" + sha;
  const link = `<a class="build-sha" id="build-sha" title="${sha}" href="${url}" target="_blank" rel="noopener">${sha.slice(0, 8)}</a>`;
  writeFileSync("dist/index.html", html.replace(marker, link));
  const assets = readdirSync("dist/assets").filter(name => /\.(js|css)$/.test(name));
  const files = ["index.html", "favicon.svg", ...assets.map(name => "assets/" + name)];
  const manifest = Object.fromEntries(files.map(file =>
    [file, "sha256-" + createHash("sha256").update(readFileSync("dist/" + file)).digest("base64")]));
  assert.ok(sw.includes("/* shell-manifest */ {}") && assets.length);
  writeFileSync("dist/sw.js", sw.replace("__RELEASE_SHA__", sha)
    .replace("/* shell-manifest */ {}", () => JSON.stringify(manifest)));
  console.log("Pages revision", sha);
}
