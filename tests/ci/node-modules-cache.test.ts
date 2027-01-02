import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { expect, it } from "vitest";
import { makeTmpDir } from "@/tests/helpers/tmp-dir";

type Step = { id?: string; if?: string; uses?: string; run?: string; env?: Record<string, string>; with?: Record<string, string> };
const yaml = createRequire(path.resolve("package.json"))("js-yaml");
const { jobs } = yaml.load(readFileSync(".github/workflows/ci.yml", "utf8")) as { jobs: Record<string, { steps: Step[] }> };
const steps = jobs.validate.steps;
const deps = steps.find(s => s.id === "deps")!;

it("binds the key to the runner, toolchain and install inputs and declines new lifecycle hooks", () => {
  const cwd = makeTmpDir("modules-key-");
  const script = path.resolve("scripts/ci/node-modules-key.mjs");
  writeFileSync(path.join(cwd, "npm"), '#!/bin/bash\necho "$NPM_VERSION"\n', { mode: 0o755 });
  const key = (env = {}) => execFileSync(process.execPath, [script], {
    cwd, encoding: "utf8", env: {
      ...process.env, PATH: `${cwd}:${process.env.PATH}`, NPM_VERSION: "11.19.1", RUNNER_OS: "Linux", RUNNER_ARCH: "X64", ...env,
    },
  });
  writeFileSync(path.join(cwd, "package.json"), "{}");
  writeFileSync(path.join(cwd, "package-lock.json"), '{"packages":{}}');
  const original = key();
  expect(original).toContain(`Linux-X64-${process.version}-`);
  expect(original).toContain("reusable=true");
  expect(key({ RUNNER_ARCH: "ARM64" })).not.toEqual(original);
  expect(key({ NPM_VERSION: "11.19.2" })).not.toEqual(original);
  expect(key({ npm_config_omit: "dev" })).not.toEqual(original);
  for (const file of ["package.json", "package-lock.json", ".npmrc"]) {
    const before = key();
    writeFileSync(path.join(cwd, file), "\n", { flag: "a" });
    expect(key().split("\n")[0]).not.toEqual(before.split("\n")[0]);
  }
  writeFileSync(path.join(cwd, "package-lock.json"), '{"packages":{"node_modules/local":{"link":true}}}');
  expect(key()).toContain("reusable=false");
  writeFileSync(path.join(cwd, "package-lock.json"), '{"packages":{}}');
  writeFileSync(path.join(cwd, "package.json"), '{"scripts":{"prepare":"node build.js"}}');
  expect(key()).toContain("reusable=false");
});

it("only seeds after a successful main install and shares read-only restore settings", () => {
  const save = steps[steps.indexOf(deps) + 1];
  expect(deps.if).toBeUndefined();
  expect(deps.env).toEqual({ CACHE_HIT: "${{ steps.modules.outputs.cache-hit }}", REUSABLE: "${{ steps.modules_key.outputs.reusable }}" });
  expect(save.uses).toMatch(/^actions\/cache\/save@/);
  expect(save.if).toBe("${{ github.event_name == 'push' && github.ref == 'refs/heads/main' && steps.deps.outputs.seed == 'true' }}");
  for (const job of [jobs.validate, jobs["records-preflight"]]) {
    const restore = job.steps.find(s => s.id === "modules")!;
    expect(restore.uses).toMatch(/^actions\/cache\/restore@/);
    expect(restore.with).toEqual({ ...save.with, "lookup-only": "${{ github.event_name != 'pull_request' }}" });
    expect(save.with).toEqual({ path: "node_modules", key: "${{ steps.modules_key.outputs.key }}" });
    expect(job.steps.find(s => s.id === "deps")?.run).toBe(deps.run);
    expect(job.steps.find(s => s.id === "deps")?.env).toEqual(deps.env);
  }
  expect(jobs["records-preflight"].steps.some(s => s.uses?.includes("cache/save"))).toBe(false);
});

it("requires a complete exact hit, replays install scripts and audit, and propagates failures", () => {
  const cwd = makeTmpDir("modules-install-");
  const digest = "scripts/ci/node-modules-digest.mjs";
  cpSync(digest, path.join(cwd, digest));
  mkdirSync(path.join(cwd, "node_modules"));
  const file = path.join(cwd, "node_modules", "index.js");
  writeFileSync(file, "good");
  writeFileSync(path.join(cwd, "npm"), '#!/bin/bash\necho "$@"\n[[ "$1" != "$FAIL" ]]\n', { mode: 0o755 });
  const run = (env = {}, status = 0) => {
    const result = spawnSync("bash", ["-e", "-c", deps.run!], { cwd, encoding: "utf8", env: {
      ...process.env, PATH: `${cwd}:${process.env.PATH}`, GITHUB_OUTPUT: path.join(cwd, "outputs"),
      GITHUB_EVENT_NAME: "pull_request", GITHUB_REF: "refs/pull/1/merge", CACHE_HIT: "true", REUSABLE: "true", ...env,
    } });
    expect(result.status, result.stderr).toBe(status);
    return result.stdout.trim();
  };
  expect(run()).toBe("ci");
  expect(run({ GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/heads/main", CACHE_HIT: "" })).toBe("ci");
  expect(readFileSync(path.join(cwd, "outputs"), "utf8")).toContain("seed=true");
  expect(run({ CACHE_HIT: "false" })).toBe("ci");
  expect(run({ REUSABLE: "false" })).toBe("ci");
  expect(run({ GITHUB_EVENT_NAME: "push" })).toBe("ci");
  expect(run({ FAIL: "rebuild" }, 1)).toBe("rebuild");
  expect(run({ FAIL: "audit" }, 1)).toBe("rebuild\naudit --audit-level=none");
  expect(run()).toBe("rebuild\naudit --audit-level=none");
  writeFileSync(file, "oops");
  expect(run()).toBe("ci");
  expect(run({ FAIL: "ci" }, 1)).toBe("ci");
});
