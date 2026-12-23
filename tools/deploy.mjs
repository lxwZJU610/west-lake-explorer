// Re-run the same gated workflow for the current remote main without pushing code.
import { execFileSync } from "node:child_process";

const repo = "lxwZJU610/west-lake-explorer";
const workflow = "pages.yml";
if (process.argv.includes("--help")) {
  console.log("npm run deploy — 使用已登录的 GitHub CLI 重新发布远端 main。");
} else {
  try {
    execFileSync("gh", ["workflow", "run", workflow, "--repo", repo, "--ref", "main"], { stdio: "inherit" });
    console.log("https://github.com/" + repo + "/actions/workflows/" + workflow);
  } catch (error) {
    if (error.code === "ENOENT") console.error("需要 GitHub CLI，或在 GitHub Actions 页面手动运行 Publish GitHub Pages。");
    process.exitCode = 1;
  }
}
