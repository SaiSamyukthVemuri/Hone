import { afterEach, describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildInfoPath, commandFor, tscArgs } from "../../scripts/typecheck-incremental.mjs";

const SCRIPT = path.resolve(__dirname, "../../scripts/typecheck-incremental.mjs");
const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function sandbox(exitCode: number, script = SCRIPT) {
  const dir = mkdtempSync(path.join(tmpdir(), "hone-tsc-incremental-"));
  scratch.push(dir);
  const repo = path.join(dir, "repo");
  mkdirSync(repo);
  execFileSync("git", ["init", "-q"], { cwd: repo });
  const bin = path.join(dir, "bin");
  mkdirSync(bin);
  const trace = path.join(dir, "trace");
  const npx = path.join(bin, "npx");
  writeFileSync(npx, `#!/bin/sh\necho "$@" >> "${trace}"\nexit ${exitCode}\n`);
  chmodSync(npx, 0o755);
  const cache = path.join(dir, "cache");
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [script, ...args], {
      cwd: repo,
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, HONE_TSC_CACHE_DIR: cache, HONE_TSC_LOCK: "" },
    });
  return { repo, trace, cache, run };
}

describe("typecheck-incremental: the same tsc check, with a build-info file kept per worktree", () => {
  it("runs the full-project noEmit typecheck with incremental build info", () => {
    expect(tscArgs("/c/x.tsbuildinfo")).toEqual([
      "tsc", "--noEmit", "-p", ".", "--incremental", "--tsBuildInfoFile", "/c/x.tsbuildinfo",
    ]);
  });

  it("keys the build info by worktree, outside the worktree", () => {
    const env = { HONE_TSC_CACHE_DIR: "/cache/hone-tsc" };
    const a = buildInfoPath("/srv/w/a", env);
    expect(a).toBe(buildInfoPath("/srv/w/a", env));
    expect(a).not.toBe(buildInfoPath("/srv/w/b", env));
    expect(a.startsWith("/cache/hone-tsc/")).toBe(true);
    expect(a.endsWith(".tsbuildinfo")).toBe(true);
  });

  it("takes the shared lock only when HONE_TSC_LOCK names one", () => {
    expect(commandFor("/c/x", { HONE_TSC_LOCK: "/locks/tsc.lock" })).toEqual({
      cmd: "flock",
      args: ["/locks/tsc.lock", "npx", ...tscArgs("/c/x")],
    });
    expect(commandFor("/c/x", {})).toEqual({ cmd: "npx", args: tscArgs("/c/x") });
  });

  it("invokes tsc with the per-worktree file and passes a failing exit code through", () => {
    const ok = sandbox(0);
    expect(ok.run().status).toBe(0);
    const line = readFileSync(ok.trace, "utf8").trim();
    expect(line).toMatch(/^tsc --noEmit -p \. --incremental --tsBuildInfoFile \S+\.tsbuildinfo$/);
    expect(line).toContain(ok.cache);

    const bad = sandbox(2);
    expect(bad.run().status).toBe(2);
  });

  it("--cold deletes the build info first, so the next run is a full check", () => {
    const s = sandbox(0);
    const file = s.run("--print").stdout.trim().split(" ").at(-1)!;
    writeFileSync(file, "stale");
    expect(s.run("--cold").status).toBe(0);
    expect(existsSync(file)).toBe(false);
  });

  // verify:changed trusts this exit code, so a launch path that skips tsc and exits 0 would report a typecheck that never ran.
  it("runs tsc when launched through a symlink or from a path with a space", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "hone tsc entry "));
    scratch.push(dir);
    const spaced = path.join(dir, "scripts dir");
    mkdirSync(spaced);
    for (const f of ["typecheck-incremental.mjs", "worktree-resources.mjs"]) {
      copyFileSync(path.join(path.dirname(SCRIPT), f), path.join(spaced, f));
    }
    const linked = path.join(dir, "linked-typecheck.mjs");
    symlinkSync(SCRIPT, linked);
    for (const script of [linked, path.join(spaced, "typecheck-incremental.mjs")]) {
      const failing = sandbox(2, script);
      expect(failing.run().status, script).toBe(2);
      expect(readFileSync(failing.trace, "utf8"), script).toMatch(/^tsc --noEmit /);
    }
  });
});
