import { afterEach, describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  appInputKey,
  buildEnvFingerprint,
  decide,
  isAppInput,
  usesDefaultConfig,
} from "../../scripts/e2e-reuse-build.mjs";

const SCRIPT = path.resolve(__dirname, "../../scripts/e2e-reuse-build.mjs");
const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("e2e-reuse-build: which files can change the built app", () => {
  it("app code, config and dependencies are inputs; tests and docs are not", () => {
    for (const p of ["app/(app)/page.tsx", "lib/x.ts", "components/y.tsx", "middleware.ts", "next.config.ts",
      "package-lock.json", "eslint.config.mjs", "public/logo.svg", "types/z.d.ts"]) {
      expect(isAppInput(p), p).toBe(true);
    }
    for (const p of ["tests/a.test.ts", "e2e/a.spec.ts", "e2e-payment/b.spec.ts", "docs/x.md", "README.md",
      "supabase/migrations/0001_x.sql", "scripts/ci-plan.mjs", ".github/workflows/ci.yml", "vitest.config.ts",
      "playwright.payment.config.ts"]) {
      expect(isAppInput(p), p).toBe(false);
    }
  });

  it("the sources that decide the web server's env are inputs, because the build inlines it", () => {
    for (const p of ["playwright.config.ts", "e2e/helpers/local-env.ts", "e2e/helpers/resend-ledger-config.ts",
      "scripts/worktree-resources.mjs", "scripts/eslint/no-comments.mjs", ".env.local", "node_modules/.package-lock.json"]) {
      expect(isAppInput(p), p).toBe(true);
    }
  });

  it("the outer env that reaches the build is fingerprinted; run-scoped values are not", () => {
    const fp = buildEnvFingerprint({
      NEXT_PUBLIC_X: "1", E2E_SUPABASE_URL: "http://127.0.0.1:1", HONE_PERF_TIMING: "1", CI: "true", GITHUB_ACTIONS: "true",
      HONE_E2E_PORTAL_RECOVERY_MAILBOX: "random@x", HONE_E2E_PORTAL_SIGNUP_MAILBOX: "another-random@x",
      HONE_E2E_REUSE_BUILD: "1", HOME: "/h", PWD: "/p",
    });
    expect(fp.map(([k]) => k)).toEqual(["CI", "E2E_SUPABASE_URL", "GITHUB_ACTIONS", "HONE_PERF_TIMING", "NEXT_PUBLIC_X"]);
  });
});

describe("e2e-reuse-build: the key and the decision", () => {
  const base = { envFingerprint: [["A", "1"]] as Array<[string, string]>, nodeVersion: "v24", nextVersion: "15" };
  const files: Record<string, string> = { "app/page.tsx": "a", "tests/t.test.ts": "t" };
  const key = (over: Record<string, string> = {}, extra: Partial<typeof base> = {}) => {
    const all = { ...files, ...over };
    return appInputKey({ ...base, ...extra, files: Object.keys(all), readFile: (p: string) => Buffer.from(all[p]) });
  };

  it("changes with app code, server env, node or next; not with a test file", () => {
    const k = key();
    expect(key({ "app/page.tsx": "b" })).not.toBe(k);
    expect(key({ "lib/new.ts": "n" })).not.toBe(k);
    expect(key({}, { envFingerprint: [["A", "2"]] })).not.toBe(k);
    expect(key({}, { nodeVersion: "v22" })).not.toBe(k);
    expect(key({}, { nextVersion: "16" })).not.toBe(k);
    expect(key({ "tests/t.test.ts": "changed" })).toBe(k);
  });

  it("reuses only a build stamped by this wrapper for the same key and the same build id", () => {
    expect(decide({ stamp: { key: "k", buildId: "b" }, key: "k", buildId: "b" }).reuse).toBe(true);
    expect(decide({ stamp: { key: "k", buildId: "b" }, key: "k2", buildId: "b" }).reuse).toBe(false);
    expect(decide({ stamp: { key: "k", buildId: "b" }, key: "k", buildId: "other" }).reuse).toBe(false);
    expect(decide({ stamp: null, key: "k", buildId: "b" }).reuse).toBe(false);
    expect(decide({ stamp: { key: "k", buildId: "b" }, key: "k", buildId: null }).reuse).toBe(false);
  });

  it("only a direct `playwright test` on the default config may reuse", () => {
    expect(usesDefaultConfig(["npx", "playwright", "test", "e2e/a.spec.ts"])).toBe(true);
    expect(usesDefaultConfig(["npx", "playwright", "test", "-c", "playwright.config.ts"])).toBe(true);
    expect(usesDefaultConfig(["npx", "playwright", "test", "--config=playwright.payment.config.ts"])).toBe(false);
    expect(usesDefaultConfig(["npx", "playwright", "test", "-c", "playwright.mobile.config.ts"])).toBe(false);
    expect(usesDefaultConfig(["npm", "run", "test:e2e:payment"])).toBe(false);
  });
});

describe("e2e-reuse-build: end to end in a scratch worktree", () => {
  function sandbox() {
    const dir = mkdtempSync(path.join(tmpdir(), "hone-e2e-reuse-"));
    scratch.push(dir);
    const repo = path.join(dir, "repo");
    for (const d of ["app", "tests", "node_modules/next", "e2e/helpers"]) mkdirSync(path.join(repo, d), { recursive: true });
    writeFileSync(path.join(repo, "app/page.tsx"), "export default 1;\n");
    writeFileSync(path.join(repo, "tests/a.test.ts"), "1;\n");
    writeFileSync(path.join(repo, "e2e/helpers/local-env.ts"), "export const E = {};\n");
    writeFileSync(path.join(repo, "node_modules/next/package.json"), '{"version":"15.0.0"}');
    writeFileSync(path.join(repo, "node_modules/.package-lock.json"), '{"v":1}');
    writeFileSync(path.join(repo, ".gitignore"), "node_modules\n.next\n.env*\n");
    execFileSync("git", ["init", "-q"], { cwd: repo });
    const bin = path.join(dir, "bin");
    mkdirSync(bin);
    const trace = path.join(dir, "trace");
    const npx = path.join(bin, "npx");
    writeFileSync(npx, [
      "#!/bin/sh",
      `echo "$1 reuse=\${HONE_E2E_REUSE_BUILD:-0}" >> "${trace}"`,
      `if [ "$1" = playwright ] && [ "\${HONE_E2E_REUSE_BUILD:-0}" != 1 ]; then mkdir -p .next; echo "id-$$" > .next/BUILD_ID; fi`,
      "exit ${STUB_EXIT:-0}",
    ].join("\n") + "\n");
    chmodSync(npx, 0o755);
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, HONE_TSC_CACHE_DIR: path.join(dir, "cache"), HONE_TSC_LOCK: "" };
    delete (env as Record<string, string | undefined>).HONE_E2E_REUSE_BUILD;
    writeFileSync(trace, "");
    const run = (script = SCRIPT) => {
      const r = spawnSync(process.execPath, [script, "--", "npx", "playwright", "test"], { cwd: repo, encoding: "utf8", env });
      expect(r.status, r.stderr).toBe(0);
      const lines = readFileSync(trace, "utf8").trim().split("\n").filter(Boolean);
      writeFileSync(trace, "");
      return lines;
    };
    const status = () =>
      spawnSync(process.execPath, [SCRIPT, "--status"], { cwd: repo, encoding: "utf8", env }).stdout;
    const failingRun = () => {
      const r = spawnSync(process.execPath, [SCRIPT, "--", "npx", "playwright", "test"], { cwd: repo, encoding: "utf8", env: { ...env, STUB_EXIT: "1" } });
      expect(readFileSync(trace, "utf8")).toMatch(/playwright reuse=0/);
      writeFileSync(trace, "");
      return r.status;
    };
    return { dir, repo, run, status, failingRun };
  }

  it("builds, then reuses after typechecking, then builds again once app code changes", () => {
    const s = sandbox();
    expect(s.run()).toEqual(["playwright reuse=0"]);
    expect(s.run()).toEqual(["tsc reuse=0", "playwright reuse=1"]);
    writeFileSync(path.join(s.repo, "tests/a.test.ts"), "2;\n");
    expect(s.run()).toEqual(["tsc reuse=0", "playwright reuse=1"]);
    writeFileSync(path.join(s.repo, "app/page.tsx"), "export default 2;\n");
    expect(s.run()).toEqual(["playwright reuse=0"]);
    expect(s.run()).toEqual(["tsc reuse=0", "playwright reuse=1"]);
    writeFileSync(path.join(s.repo, "e2e/helpers/local-env.ts"), "export const E = { X: 1 };\n");
    expect(s.run()).toEqual(["playwright reuse=0"]);
  });

  it.each([
    [".env.local", "NEXT_PUBLIC_X=2\n"],
    ["node_modules/.package-lock.json", '{"v":2}'],
    ["scripts/eslint/rule.mjs", "export default 2;\n"],
  ])("an ignored or shared build input (%s) changing forces a fresh build", (file, body) => {
    const s = sandbox();
    expect(s.run()).toEqual(["playwright reuse=0"]);
    expect(s.run()).toEqual(["tsc reuse=0", "playwright reuse=1"]);
    mkdirSync(path.dirname(path.join(s.repo, file)), { recursive: true });
    writeFileSync(path.join(s.repo, file), body);
    expect(s.run()).toEqual(["playwright reuse=0"]);
  });

  // An entry check that misses the launch path exits 0 without running the browser command at all.
  it("runs the wrapped command when launched through a symlink or from a path with a space", () => {
    const s = sandbox();
    const spaced = path.join(s.dir, "scripts dir with space");
    mkdirSync(spaced);
    for (const f of ["e2e-reuse-build.mjs", "typecheck-incremental.mjs", "worktree-resources.mjs"]) {
      copyFileSync(path.join(path.dirname(SCRIPT), f), path.join(spaced, f));
    }
    const linked = path.join(s.dir, "linked-e2e-reuse-build.mjs");
    symlinkSync(SCRIPT, linked);
    expect(s.run(linked)).toEqual(["playwright reuse=0"]);
    expect(s.run(path.join(spaced, "e2e-reuse-build.mjs"))).toEqual(["tsc reuse=0", "playwright reuse=1"]);
  });

  it("a run that writes BUILD_ID and then fails is never stamped, so the next run builds", () => {
    const s = sandbox();
    expect(s.failingRun()).toBe(1);
    expect(s.status()).toMatch(/BUILD/);
    expect(s.status()).not.toMatch(/REUSE/);

    expect(s.run()).toEqual(["playwright reuse=0"]);
    expect(s.status()).toMatch(/REUSE/);
    writeFileSync(path.join(s.repo, "app/page.tsx"), "export default 3;\n");
    expect(s.failingRun()).toBe(1);
    writeFileSync(path.join(s.repo, "app/page.tsx"), "export default 1;\n");
    expect(s.status()).toMatch(/BUILD/);
    expect(s.status()).not.toMatch(/REUSE/);
  });
});
