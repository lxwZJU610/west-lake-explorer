// Launch a headless Chrome with the DevTools protocol enabled, for the
// browser-based verification harnesses in this directory.
//
// IMPORTANT: the --user-data-dir is placed in the OS TEMP directory, never
// inside the project. A Chrome profile written into the project makes Vite's
// file watcher hit Windows `EBUSY: resource busy or locked` on the profile's
// lock files, which floods the dev-server console with errors.
//
// Usage:
//   node tools/launch-test-chrome.mjs [port]
//
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const PORT = process.argv[2] || "9333";

const CANDIDATES = [
  path.join(process.env.ProgramFiles || "C:\\Program Files", "Google\\Chrome\\Application\\chrome.exe"),
  path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "Google\\Chrome\\Application\\chrome.exe"),
  path.join(process.env.LOCALAPPDATA || "", "Google\\Chrome\\Application\\chrome.exe"),
  path.join(process.env.ProgramFiles || "C:\\Program Files", "Microsoft\\Edge\\Application\\msedge.exe"),
  path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "Microsoft\\Edge\\Application\\msedge.exe"),
];

const exe = CANDIDATES.find((p) => p && fs.existsSync(p));
if (!exe) {
  console.error("No Chrome/Edge found. Install one or extend CANDIDATES.");
  process.exit(1);
}

// Deliberately OUTSIDE the project so the dev-server watcher never sees it.
//
// `mkdtemp` in the OS temp directory is the preferred location, but restricted
// environments (sandboxes that only allow writes inside the workspace) reject
// it with EPERM. In that case fall back to `artifacts/.chrome-profile`, which
// is gitignored — and safe, because these harnesses run against the built
// `dist/` through `tools/serve-dist.mjs`, not the Vite dev server, so there is
// no file watcher to trip over the profile's lock files.
const explicitProfile = process.argv[3];
function resolveProfileDir() {
  if (explicitProfile) {
    fs.mkdirSync(explicitProfile, { recursive: true });
    return explicitProfile;
  }
  try {
    return fs.mkdtempSync(path.join(os.tmpdir(), "wle-testchrome-"));
  } catch {
    const fallback = path.resolve("artifacts", ".chrome-profile");
    fs.mkdirSync(fallback, { recursive: true });
    return fallback;
  }
}
const profileDir = resolveProfileDir();

// `--gpu` as the 4th argument launches with hardware acceleration (the default
// is software rendering, which is what every other harness uses). Needed to
// reproduce GPU-side crashes / context losses that only happen on a real card.
const wantGpu = process.argv[4] === "--gpu";

const args = [
  "--headless=new",
  "--no-sandbox",
  ...(wantGpu
    ? ["--use-angle=d3d11", "--enable-gpu-rasterization", "--ignore-gpu-blocklist", "--disable-gpu-sandbox"]
    : ["--disable-gpu"]),
  "--disable-crash-reporter",
  "--disable-breakpad",
  "--disable-extensions",
  "--mute-audio",
  `--remote-debugging-port=${PORT}`,
  "--remote-allow-origins=*",
  `--user-data-dir=${profileDir}`,
  "--window-size=1600,900",
  "about:blank",
];

console.log(`binary  : ${exe}`);
console.log(`profile : ${profileDir}`);
console.log(`cdp     : http://127.0.0.1:${PORT}`);

const child = spawn(exe, args, { detached: true, stdio: "ignore" });
child.unref();

// Give it a moment, then report whether the CDP endpoint is live.
const deadline = Date.now() + 20000;
(async () => {
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 700));
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/version`);
      if (res.ok) {
        const v = await res.json();
        console.log(`\nREADY: ${v.Browser}`);
        console.log(`profile to delete when done: ${profileDir}`);
        process.exit(0);
      }
    } catch {
      /* not up yet */
    }
  }
  console.error("Chrome did not expose CDP within 20 s.");
  process.exit(2);
})();
