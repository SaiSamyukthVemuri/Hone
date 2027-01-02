import { execFileSync, spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { join } from "node:path";

for (const css of ["app/globals.css", "preview/financials/preview.css"]) {
  if (!statSync(css, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`Missing stylesheet: ${css}`);
  }
}

const os = process.platform === "win32" ? "windows" : process.platform;
const arch = process.arch === "arm64" ? "aarch64" : process.arch;
const musl = os === "linux" && !process.report.getReport().header.glibcVersionRuntime;
const pkg = `@oven/bun-${os}-${arch}${musl ? "-musl" : ""}`;
const bun = join(import.meta.dirname, "../node_modules", pkg, "bin", os === "windows" ? "bun.exe" : "bun");
if (execFileSync(bun, ["--version"], { encoding: "utf8" }).trim() !== "1.5.0") {
  throw new Error("Expected Bun 1.5.0. Run npm ci with optional dependencies enabled.");
}

const result = spawnSync(bun, [
  "check", "--no-script", "--all", "--project", "tsconfig.json", "--types", "*", "--incremental", "false",
], { stdio: "inherit" });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
