import { afterEach, describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { buildInfoPath, commandFor, tscArgs } from "../../scripts/typecheck-incremental.mjs";
import { makeTmpDir } from "@/tests/helpers/tmp-dir";

const SCRIPT = path.resolve(__dirname, "../../scripts/typecheck-incremental.mjs");
const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function sandbox(exitCode: number, script = SCRIPT) {
  const dir = realpathSync(makeTmpDir("hone-tsc-incremental-"));
  scratch.push(dir);
  const repo = path.join(dir, "repo");
  mkdirSync(repo);
  execFileSync("git", ["init", "-q"], { cwd: repo });
  writeFileSync(path.join(repo, ".gitignore"), "*.tsbuildinfo\n");
  const bin = path.join(dir, "bin");
  mkdirSync(bin);
  const trace = path.join(dir, "trace");
  const npx = path.join(bin, "npx");
  writeFileSync(npx, `#!/bin/sh\necho "$@" >> "${trace}"\nexit ${exitCode}\n`);
  chmodSync(npx, 0o755);
  const cache = path.join(dir, "cache");
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    HONE_TSC_CACHE_DIR: "",
    XDG_CACHE_HOME: "",
    HONE_TSC_LOCK: "",
  };
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [script, ...args], {
      cwd: repo,
      encoding: "utf8",
      env,
    });
  return { repo, trace, cache, bin, env, run };
}

describe("typecheck-incremental: the same tsc check, with a build-info file kept per worktree", () => {
  it("runs the full-project noEmit typecheck with incremental build info", () => {
    expect(tscArgs("/c/x.tsbuildinfo")).toEqual([
      "tsc", "--noEmit", "-p", ".", "--incremental", "--tsBuildInfoFile", "/c/x.tsbuildinfo",
    ]);
  });

  it("uses the same build info as tsc --noEmit in each worktree and still runs tsc", () => {
    const s = sandbox(0);
    const file = path.join(s.repo, "tsconfig.tsbuildinfo");
    writeFileSync(file, "warm");
    expect(s.run("--extendedDiagnostics").status).toBe(0);
    expect(readFileSync(s.trace, "utf8")).toContain(`--tsBuildInfoFile ${file} --extendedDiagnostics`);
    expect(readFileSync(file, "utf8")).toBe("warm");
    expect(buildInfoPath("/another/tree", {})).toBe("/another/tree/tsconfig.tsbuildinfo");
  });

  it("keeps per-worktree keys in explicit cache directories, preferring HONE_TSC_CACHE_DIR", () => {
    const env = { HONE_TSC_CACHE_DIR: "/cache/hone-tsc", XDG_CACHE_HOME: "/xdg" };
    const a = buildInfoPath("/srv/w/a", env);
    expect(a).toBe(buildInfoPath("/srv/w/a", env));
    expect(a).not.toBe(buildInfoPath("/srv/w/b", env));
    expect(a.startsWith("/cache/hone-tsc/")).toBe(true);
    expect(a.endsWith(".tsbuildinfo")).toBe(true);
    expect(buildInfoPath("/srv/w/a", { XDG_CACHE_HOME: "/xdg" })).toBe(`/xdg/hone-tsc/${path.basename(a)}`);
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
    ok.env.HONE_TSC_CACHE_DIR = ok.cache;
    expect(ok.run("--print").status).toBe(0);
    expect(existsSync(ok.cache)).toBe(false);
    expect(ok.run().status).toBe(0);
    expect(existsSync(ok.cache)).toBe(true);
    const line = readFileSync(ok.trace, "utf8").trim();
    expect(line).toMatch(/^tsc --noEmit -p \. --incremental --tsBuildInfoFile \S+\.tsbuildinfo$/);
    expect(line).toContain(ok.cache);

    const bad = sandbox(2);
    expect(bad.run().status).toBe(2);
  });

  it("--print --cold leaves the shared file alone until a real cold run", () => {
    const s = sandbox(0);
    const file = path.join(s.repo, "tsconfig.tsbuildinfo");
    writeFileSync(file, "stale");
    expect(s.run("--cold", "--print").stdout).toContain(file);
    expect(readFileSync(file, "utf8")).toBe("stale");
    expect(existsSync(s.trace)).toBe(false);
    expect(s.run("--cold").status).toBe(0);
    expect(existsSync(file)).toBe(false);
    expect(readFileSync(s.trace, "utf8")).toContain(file);
  });

  it("clears only the selected external cache on a cold run", () => {
    const s = sandbox(0);
    s.env.XDG_CACHE_HOME = s.cache;
    const local = path.join(s.repo, "tsconfig.tsbuildinfo");
    writeFileSync(local, "local");
    expect(s.run().status).toBe(0);
    const file = buildInfoPath(s.repo, s.env);
    writeFileSync(file, "external");
    expect(s.run("--cold").status).toBe(0);
    expect(existsSync(file)).toBe(false);
    expect(readFileSync(local, "utf8")).toBe("local");
  });

  it("leaves the cache intact if a cold run cannot acquire the lock", () => {
    const s = sandbox(0);
    s.env.HONE_TSC_LOCK = path.join(s.repo, "tsc.lock");
    writeFileSync(path.join(s.bin, "flock"), "#!/bin/sh\nexit 19\n", { mode: 0o755 });
    const file = path.join(s.repo, "tsconfig.tsbuildinfo");
    writeFileSync(file, "warm");
    expect(s.run("--cold").status).toBe(19);
    expect(readFileSync(file, "utf8")).toBe("warm");
    expect(existsSync(s.trace)).toBe(false);
  });

  it("refuses to delete a tracked file or let tsc overwrite it", () => {
    const s = sandbox(0);
    const file = path.join(s.repo, "tsconfig.tsbuildinfo");
    writeFileSync(file, "tracked");
    execFileSync("git", ["add", "-f", file], { cwd: s.repo });
    expect(s.run("--cold").status).toBe(1);
    expect(s.run().status).toBe(1);
    expect(readFileSync(file, "utf8")).toBe("tracked");
    expect(existsSync(s.trace)).toBe(false);
  });

  it("never follows a build-info link to another worktree", () => {
    const s = sandbox(0);
    const other = path.join(sandbox(0).repo, "tsconfig.tsbuildinfo");
    writeFileSync(other, "other");
    symlinkSync(other, path.join(s.repo, "tsconfig.tsbuildinfo"));
    expect(s.run().status).toBe(1);
    expect(existsSync(s.trace)).toBe(false);
  });

  // verify:changed trusts this exit code, so a launch path that skips tsc and exits 0 would report a typecheck that never ran.
  it("runs tsc when launched through a symlink or from a path with a space", () => {
    const dir = makeTmpDir("hone tsc entry ");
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
