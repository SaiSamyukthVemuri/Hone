import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { makeTmpDir } from "@/tests/helpers/tmp-dir";

const ROOT = process.cwd();
const CONFIG = "tests/ci/fixtures/failure-summary/playwright.config.ts";

// The real Playwright runner, with cases that open no browser, start no server and touch no database.
describe("the failure summary, from a real Playwright run", () => {
  let out: string;
  beforeEach(() => {
    out = makeTmpDir("failure-summary-run-");
  });

  function run(...args: string[]) {
    const done = spawnSync("node_modules/.bin/playwright", ["test", "--config", CONFIG, "--output=" + out, ...args], { cwd: ROOT, encoding: "utf8" });
    const file = path.join(out, "failure-summary.md");
    return { status: done.status, log: done.stdout + done.stderr, summary: existsSync(file) ? readFileSync(file, "utf8") : null };
  }

  it("writes the failed step, expected and actual, keeps bodies out, and still fails the run", () => {
    const { status, log, summary } = run();
    expect(status, log).toBe(1);
    expect(log).toContain("Failure summary: ");
    expect(summary, log).not.toBeNull();
    expect(summary).toContain("- Result: 2 failed, 0 passed only on a second try");
    expect(summary).toMatch(/- Failed step: \x60cancel the visit > Expect "toBe"\x60 at \x60[^\x60]*sample\.spec\.ts:13\x60/);
    expect(summary).toContain('- Expected: \x60"Cancelled"\x60');
    expect(summary).toContain('- Actual: \x60"Booked"\x60');
    expect(summary).toContain("--project=no-browser");
    expect(summary).not.toMatch(/private note|other private|handled earlier/);
  }, 60_000);

  it("writes nothing and passes when the tests pass", () => {
    const { status, log, summary } = run("--grep=passes");
    expect(status, log).toBe(0);
    expect(summary).toBeNull();
  }, 60_000);

  it("writes nothing when tests are only listed", () => {
    const { status, log, summary } = run("--list");
    expect(status, log).toBe(0);
    expect(log).toContain("sample.spec.ts");
    expect(summary).toBeNull();
  }, 60_000);
});
