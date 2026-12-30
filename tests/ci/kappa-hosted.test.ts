import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { KAPPA_BASE, verifyKappaTarget } from "../helpers/kappa-targets";

const script = "tests/helpers/kappa-hosted.mjs";
const source = readFileSync(script, "utf8");

describe("the disposable review database", () => {
  it("uses only the three published files in order after the ordinary chain", () => {
    verifyKappaTarget();
    const rows = [...source.matchAll(/\["([\d_a-z]+\.sql)", "([\da-f]{64})"\]/g)];
    expect(rows.map((m) => m[1])).toEqual(["0411_catch_up.sql", "0411_labelled_area.sql", "0427_0428_catch_up.sql"]);
    for (const [, file, digest] of rows) {
      const content = execFileSync("git", ["show", KAPPA_BASE + ":kappa-only/catch-up/" + file]);
      expect(createHash("sha256").update(content).digest("hex")).toBe(digest);
    }
    expect(source).toContain('host: "127.0.0.1", port: 54322');
    expect(source.match(/assert.deepEqual\(await history\(\), versions\);/g)).toHaveLength(2);
  });
  it("cannot run in a local shell, on production or with a connection override", () => {
    const base = { GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted", GITHUB_REPOSITORY: "SaiSamyukthVemuri/Hone", GITHUB_EVENT_NAME: "workflow_dispatch" };
    for (const env of [{}, { ...base, GITHUB_REF: "refs/heads/main" }, { ...base, GITHUB_REF: "refs/heads/ops/kappa-verify-chart-1229", PGPORT: "1" }]) {
      const attempt = spawnSync(process.execPath, [script], { env: { NODE_ENV: "test", ...env }, encoding: "utf8" });
      expect(attempt.status).toBe(1);
      expect(attempt.stderr).toContain("AssertionError");
      expect(attempt.stderr).not.toMatch(/ECONN|pg-pool/i);
    }
  });
});
