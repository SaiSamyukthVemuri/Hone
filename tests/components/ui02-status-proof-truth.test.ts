import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
const SUITE = "tests/components/ui02-status-text-equivalent.test.ts";
const CROSS_CHECK = "the pinned base sets still match real history, where history exists";
const PINNED = "renders the SAME class set as before";
const UNREACHABLE = "0".repeat(40);
const REAL_BASE = "cec0234a9dbee31721df8e8978652f8b1b316cef";
type Result = { title: string; status: string };
// One nested vitest run per base ref: two tests below read the SAME missing-history
// run (same suite, same argv, same env), so the second reuses the first's report
// instead of starting vitest again.
const suiteRuns = new Map<string, Result[]>();
function runSuite(baseRef: string): Result[] {
  let results = suiteRuns.get(baseRef);
  if (results === undefined) {
    results = runSuiteOnce(baseRef);
    suiteRuns.set(baseRef, results);
  }
  return results;
}
function runSuiteOnce(baseRef: string): Result[] {
  const dir = mkdtempSync(path.join(tmpdir(), "ui02-proof-"));
  const out = path.join(dir, "r.json");
  try {
    try {
      execFileSync(
        "npx",
        ["vitest", "run", SUITE, "--reporter=json", `--outputFile=${out}`],
        {
          encoding: "utf8",
          stdio: ["ignore", "ignore", "ignore"],
          env: { ...process.env, UI02_BASE_REF: baseRef },
        },
      );
    } catch {
    }
    const report = JSON.parse(readFileSync(out, "utf8")) as {
      testResults: { assertionResults: Result[] }[];
    };
    return report.testResults.flatMap((t) => t.assertionResults);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const statusOf = (rs: Result[], title: string): string | undefined =>
  rs.find((r) => r.title === title)?.status;
const historyAvailable = (() => {
  try {
    execFileSync("git", ["cat-file", "-e", `${REAL_BASE}^{commit}`], {
      stdio: ["ignore", "ignore", "ignore"],
    });
    return true;
  } catch {
    return false;
  }
})();
describe("UI-02 proof truth: a missing base must be SKIPPED, never PASSED", () => {
  it(
    "missing history => the cross-check reports SKIPPED, and specifically not passed",
    { timeout: 120_000 },
    () => {
      const rs = runSuite(UNREACHABLE);
      expect(rs.length, "the suite must have produced a report").toBeGreaterThan(0);
      const status = statusOf(rs, CROSS_CHECK);
      expect(status, `cross-check status was ${status}`).toBe("skipped");
      expect(status).not.toBe("passed");
    },
  );
  it(
    "missing history => the non-historical assertions still EXECUTE and pass",
    { timeout: 120_000 },
    () => {
      const rs = runSuite(UNREACHABLE);
      expect(statusOf(rs, PINNED)).toBe("passed");
      const skipped = rs.filter((r) => r.status === "skipped").map((r) => r.title);
      expect(skipped, `unexpected skips: ${skipped.join(" | ")}`).toEqual([CROSS_CHECK]);
      const failed = rs.filter((r) => r.status === "failed").map((r) => r.title);
      expect(failed, `unexpected failures: ${failed.join(" | ")}`).toEqual([]);
    },
  );
  it(
    "full history => the cross-check actually EXECUTES and passes",
    { timeout: 120_000 },
    (ctx) => {
      if (!historyAvailable) {
        ctx.skip(
          `base ${REAL_BASE.slice(0, 10)} unreachable here — the full-history case did NOT run`,
        );
        return;
      }
      const rs = runSuite(REAL_BASE);
      expect(statusOf(rs, CROSS_CHECK)).toBe("passed");
      expect(statusOf(rs, PINNED)).toBe("passed");
      expect(rs.filter((r) => r.status === "skipped")).toEqual([]);
    },
  );
});
