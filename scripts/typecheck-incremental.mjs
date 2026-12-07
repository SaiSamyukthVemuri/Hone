#!/usr/bin/env node

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdirSync, realpathSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { worktreeIdentity } from "./worktree-resources.mjs";

export function buildInfoDir(env = process.env) {
  if (env.HONE_TSC_CACHE_DIR) return env.HONE_TSC_CACHE_DIR;
  const base = env.XDG_CACHE_HOME || join(homedir(), ".cache");
  return join(base, "hone-tsc");
}

export function buildInfoPath(root, env = process.env) {
  const key = createHash("sha256").update(root).digest("hex").slice(0, 16);
  return join(buildInfoDir(env), `${key}.tsbuildinfo`);
}

export function tscArgs(buildInfoFile, extra = []) {
  return ["tsc", "--noEmit", "-p", ".", "--incremental", "--tsBuildInfoFile", buildInfoFile, ...extra];
}

export function commandFor(buildInfoFile, env = process.env, extra = []) {
  const args = tscArgs(buildInfoFile, extra);
  const lock = env.HONE_TSC_LOCK;
  if (lock) return { cmd: "flock", args: [lock, "npx", ...args] };
  return { cmd: "npx", args };
}

function main(argv) {
  const cold = argv.includes("--cold");
  const printOnly = argv.includes("--print");
  const extra = argv.filter((a) => a !== "--cold" && a !== "--print");
  const { root } = worktreeIdentity();
  const file = buildInfoPath(root);
  mkdirSync(buildInfoDir(), { recursive: true });
  if (cold) rmSync(file, { force: true });
  const { cmd, args } = commandFor(file, process.env, extra);
  if (printOnly) {
    console.log([cmd, ...args].join(" "));
    return 0;
  }
  const result = spawnSync(cmd, args, { cwd: root, stdio: "inherit" });
  if (result.error) {
    console.error(`typecheck-incremental: could not run ${cmd}: ${result.error.message}`);
    return 1;
  }
  return result.status ?? 1;
}

export function isMainModule(moduleUrl, argv1) {
  if (!argv1) return false;
  try {
    return realpathSync(fileURLToPath(moduleUrl)) === realpathSync(argv1);
  } catch {
    return false;
  }
}

if (isMainModule(import.meta.url, process.argv[1])) {
  process.exit(main(process.argv.slice(2)));
}
