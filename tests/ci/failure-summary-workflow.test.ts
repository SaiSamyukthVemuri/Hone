import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const STEP = "      - name: Show the browser failure summary\n";
const RUN = 'run: find test-results test-results-payment -name failure-summary.md -exec cat {} + 2>/dev/null >> "$GITHUB_STEP_SUMMARY" || true';

function jobsOf(file: string): { id: string; body: string }[] {
  const text = readFileSync(file, "utf8");
  const parts = text.slice(text.indexOf("\njobs:\n")).split(/^ {2}([\w-]+):\n/m);
  return Array.from({ length: (parts.length - 1) / 2 }, (_, i) => ({ id: parts[i * 2 + 1], body: parts[i * 2 + 2] }));
}

const runsBrowsers = (body: string) => /^\s*(?:run: |[\w= -]*)?(?:npx playwright test|npm run test:e2e)|command: "(?:npx playwright test|npm run test:e2e)/m.test(body);

describe("the failure summary on the run page", () => {
  it.each([
    [".github/workflows/ci.yml", "if: failure()", 6],
    [".github/workflows/nightly.yml", "if: failure() && matrix.needs_browsers", 1],
  ])("%s shows it once in every job that runs browser tests, only after a failure", (file, condition, count) => {
    const browserJobs = jobsOf(file).filter((j) => runsBrowsers(j.body));
    expect(browserJobs.map((j) => j.id)).toHaveLength(count);
    for (const { id, body } of browserJobs) {
      const steps = body.split(STEP);
      expect(steps, id).toHaveLength(2);
      expect(steps[1].split("\n").slice(0, 2).map((l) => l.trim()), id).toEqual([condition, RUN]);
      expect(steps[1], id + ": nothing that runs browser tests may come after it").not.toMatch(/npx playwright test|npm run test:e2e/);
    }
  });

  it("covers the run that names its own reporters", () => {
    expect(readFileSync(".github/workflows/ci.yml", "utf8")).toContain("--reporter=list,json,junit,./e2e/reporters/failure-summary.ts ");
  });
});
