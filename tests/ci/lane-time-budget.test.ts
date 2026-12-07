import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
// @ts-expect-error - .mjs utilities ship without type declarations
import * as untypedBudget from "../../scripts/ci/lane-time-budget.mjs";
// @ts-expect-error - .mjs utilities ship without type declarations
import * as untypedGenerator from "../../scripts/ci/lane-time-budget-baseline.mjs";

type Lane = { artifact: RegExp; minDeltaSeconds: number; unitMinDeltaSeconds: number | null; selectsPerPr: boolean };
type Policy = { threshold: number; floorSeconds: number; minFactorKeys: number; runnerQuantile: number; upperQuantile: number; factorBand: [number, number] };
type Result = {
  verdict: "within-budget" | "over-budget" | "no-comparable-time" | "unmatched" | "invalid";
  ratio: number | null;
  factor: number;
  measuredFactor: number | null;
  upperFactor: number;
  upperMeasuredFactor: number | null;
  excessSeconds: number;
  laneOver: boolean;
  matched: number;
  unbaselined: Array<{ key: string; cur: number }>;
  overUnits: Array<{ key: string; cur: number; base: number; excess: number; normalised: number }>;
};
type Job = { name: string; conclusion: string | null; steps?: Array<{ name: string; conclusion: string | null }> };
const budget = untypedBudget as {
  POLICY: Policy;
  LANES: Record<string, Lane>;
  BASELINE_PATH: string;
  laneForArtifact(name: string): string | null;
  quantile(values: number[], q: number): number;
  parseJUnit(xml: string, source?: string): { units: Map<string, number>; testcases: number; skipped: number };
  compareLane(baseline: Record<string, number>, current: Map<string, number>, lane: Omit<Lane, "artifact">, policy?: Policy): Result;
  main(argv: string[], io: { log: (s: string) => void; error: (s: string) => void; summaryFile?: string }): number;
};
const generator = untypedGenerator as {
  BROWSER_AGGREGATOR: string;
  BROWSER_SHARD: RegExp;
  failedOnlyOnBudget(jobs: Job[]): boolean;
  buildBaseline(
    runs: Array<{ id: string; lanes: Record<string, Map<string, number>> }>,
    maxRuns: number,
  ): Record<string, { runs: string[]; units: Record<string, number> }>;
  replay(runs: Array<{ id: string; lanes: Record<string, Map<string, number>> }>, maxRuns: number): Array<Result & { lane: string }>;
};

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

function vitestXml(files: Record<string, number>) {
  const suites = Object.entries(files).map(
    ([file, s]) =>
      `    <testsuite name="${esc(file)}" timestamp="2026-12-07T13:38:11.711Z" hostname="runner" tests="1" failures="0" errors="0" skipped="0" time="${s}">\n` +
      `        <testcase classname="${esc(file)}" name="case &gt; one" time="${s}">\n        </testcase>\n    </testsuite>`,
  );
  return `<?xml version="1.0" encoding="UTF-8" ?>\n<testsuites name="vitest tests" tests="${suites.length}" failures="0" errors="0" time="123.4">\n${suites.join("\n")}\n</testsuites>\n`;
}

function playwrightXml(tests: Record<string, number>, skipped: string[] = []) {
  const cases = Object.entries(tests).map(
    ([name, s]) => `<testcase name="[chromium] ${esc(name)}" classname="a.spec.ts" time="${s}">\n</testcase>`,
  );
  const skips = skipped.map((name) => `<testcase name="[chromium] ${esc(name)}" classname="a.spec.ts">\n<skipped>\n</skipped>\n</testcase>`);
  return (
    `<testsuites id="" name="" tests="${cases.length + skips.length}" failures="0" skipped="${skips.length}" errors="0" time="999">\n` +
    `<testsuite name="a.spec.ts" timestamp="2026-12-07T14:05:50.746Z" hostname="chromium" tests="${cases.length}" failures="0" skipped="0" time="1" errors="0">\n` +
    `${[...cases, ...skips].join("\n")}\n</testsuite>\n</testsuites>\n`
  );
}

/**
 * A google-lane report in the shape Playwright 1.60's JUnit reporter writes when a test fails once and passes on its retry.
 * With includeRetries the testcase time is the passing attempt and the failed one is a <flakyFailure> child with its own
 * time; without it the testcase time is the sum of both attempts (node_modules/playwright/lib/runner/index.js, JUnitReporter).
 */
function flakyGoogleXml(passing: number, failedAttempt: number, includeRetries: boolean) {
  const cases = GOOGLE.map((s, i) => {
    const name = `[chromium] g${String(i).padStart(2, "0")}`;
    if (i !== GOOGLE.length - 1) return `<testcase name="${name}" classname="google.spec.ts" time="${s}">\n</testcase>`;
    if (!includeRetries) return `<testcase name="${name}" classname="google.spec.ts" time="${passing + failedAttempt}">\n<system-out>\n<![CDATA[two attempts]]>\n</system-out>\n</testcase>`;
    return (
      `<testcase name="${name}" classname="google.spec.ts" time="${passing}">\n<system-out>\n<![CDATA[passing attempt]]>\n</system-out>\n` +
      `<flakyFailure message="expect(locator).toBeVisible() failed" type="expect.toBeVisible" time="${failedAttempt}">\n<stackTrace>\n<![CDATA[Error: expect(locator).toBeVisible() failed]]>\n</stackTrace>\n</flakyFailure>\n</testcase>`
    );
  });
  return (
    `<testsuites id="" name="" tests="${cases.length}" failures="0" skipped="0" errors="0" time="80">\n` +
    `<testsuite name="google.spec.ts" timestamp="2026-12-07T14:05:50.746Z" hostname="chromium" tests="${cases.length}" failures="0" skipped="0" time="${GOOGLE.reduce((a, b) => a + b, 0) + failedAttempt}" errors="0">\n` +
    `${cases.join("\n")}\n</testsuite>\n</testsuites>\n`
  );
}

const LANE = { minDeltaSeconds: 30, unitMinDeltaSeconds: null, selectsPerPr: false };
const forty = () => Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`tests/f${String(i).padStart(2, "0")}.test.ts`, 10]));
/** Adds `fraction` of the lane total to the first `count` units only: a localized slowdown, which the runner factor cannot absorb. */
function localized(base: Record<string, number>, fraction: number, count = 4) {
  const total = Object.values(base).reduce((a, b) => a + b, 0);
  const keys = Object.keys(base);
  return new Map(keys.map((k, i) => [k, base[k] + (i < count ? (fraction * total) / count : 0)]));
}
const scaled = (base: Record<string, number>, f: number) => new Map(Object.entries(base).map(([k, s]) => [k, s * f]));

// The unit lane's shape in the Dec 2026 baseline: 51 files of >= 1 s (seconds below) and 1646 smaller ones holding 92 s.
const UNIT_FILES = [
  1, 1, 1, 1.1, 1.1, 1.1, 1.2, 1.2, 1.3, 1.3, 1.3, 1.4, 1.4, 1.6, 1.6, 1.7, 1.7, 1.9, 1.9, 1.9, 1.9, 2, 2.1, 2.2, 2.2, 2.4, 2.6, 2.7,
  2.7, 2.9, 2.9, 3, 3.3, 3.4, 3.5, 3.6, 3.7, 3.7, 4, 5.1, 6, 6.3, 6.4, 7.1, 7.3, 8.8, 11.8, 13, 14.4, 28.3, 29.4,
];
const unitLane = (): Record<string, number> => ({
  ...Object.fromEntries(UNIT_FILES.map((s, i) => [`tests/u${String(i).padStart(2, "0")}.test.ts`, s])),
  ...Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`tests/small/s${String(i).padStart(3, "0")}.test.ts`, 0.46])),
});
// Files ordered by baseline seconds, smallest first; u50 is the heaviest.
const measurable = (base: Record<string, number>) => Object.keys(base).filter((k) => base[k] >= 1).sort((a, b) => base[a] - base[b]);
/** Every file on a runner `runner` times slower, and the `count` smallest measurable files sped up to `keep` of that. */
function spedUp(base: Record<string, number>, runner: number, count: number, keep: (i: number) => number) {
  const fast = new Map(measurable(base).slice(0, count).map((k, i) => [k, keep(i)]));
  return new Map(Object.entries(base).map(([k, s]) => [k, s * runner * (fast.get(k) ?? 1)]));
}
// The google lane's shape: 12 tests of 2.2-5.5 s, about 49 s.
const GOOGLE = [2.2, 2.2, 3.6, 3.7, 3.8, 4.2, 4.2, 4.6, 4.7, 4.8, 5.2, 5.5];
const googleLane = () => Object.fromEntries(GOOGLE.map((s, i) => [`google.spec.ts › [chromium] g${String(i).padStart(2, "0")}`, s]));

describe("parseJUnit", () => {
  it("keys a Vitest report by file, with the suite time, and decodes entities", () => {
    const r = budget.parseJUnit(vitestXml({ "tests/a&b.test.ts": 1.5, "tests/c.test.ts": 0.25 }));
    expect([...r.units]).toEqual([
      ["tests/a&b.test.ts", 1.5],
      ["tests/c.test.ts", 0.25],
    ]);
    expect(r.testcases).toBe(2);
  });

  it("keys a Playwright report by file and test, and counts skipped tests, which carry no time", () => {
    const r = budget.parseJUnit(playwrightXml({ "desktop: it's fine › step": 3.5 }, ["later"]));
    expect([...r.units]).toEqual([["a.spec.ts › [chromium] desktop: it's fine › step", 3.5]]);
    expect(r).toMatchObject({ testcases: 2, skipped: 1 });
  });

  it("refuses a testcase with no time that is not skipped, a non-numeric time, and a file that is not JUnit", () => {
    const noTime = playwrightXml({ x: 1 }).replace(' time="1">', ">");
    expect(() => budget.parseJUnit(noTime)).toThrow(/no time and is not skipped/);
    expect(() => budget.parseJUnit(playwrightXml({ x: 1 }).replace('time="1">', 'time="NaN">'))).toThrow(/not a finite/);
    expect(() => budget.parseJUnit(vitestXml({ "f.ts": 1 }).replace('time="1">', 'time="">'))).toThrow(/not a finite/);
    expect(() => budget.parseJUnit("<html></html>")).toThrow(/not a JUnit report/);
  });
});

describe("compareLane", () => {
  const base = forty();

  it("DELIBERATE BREAK: a localized slowdown of 21% of the lane fails, 19% passes", () => {
    const over = budget.compareLane(base, localized(base, 0.21), LANE);
    expect(over.verdict).toBe("over-budget");
    expect(over.factor).toBe(1);
    expect(over.ratio).toBeCloseTo(1.21, 5);
    expect(budget.compareLane(base, localized(base, 0.19), LANE).verdict).toBe("within-budget");
  });

  it("reads a lane-wide slowdown inside the band as runner speed, and fails one beyond band x 1.2", () => {
    const [lo, hi] = budget.POLICY.factorBand;
    const slowRunner = budget.compareLane(base, scaled(base, hi), LANE);
    expect(slowRunner).toMatchObject({ verdict: "within-budget", factor: hi });
    expect(budget.compareLane(base, scaled(base, 1.21), LANE).verdict).toBe("within-budget");
    expect(budget.compareLane(base, scaled(base, hi * 1.25), LANE).verdict).toBe("over-budget");
    expect(budget.compareLane(base, scaled(base, lo * 0.5), LANE)).toMatchObject({ verdict: "within-budget", factor: lo });
  });

  it("finds a localized slowdown on a slow runner too", () => {
    const slow = scaled(base, 1.4);
    const regressed = localized(Object.fromEntries(slow), 0.25);
    const r = budget.compareLane(base, regressed, LANE);
    expect(r.factor).toBeCloseTo(1.4, 5);
    expect(r.verdict).toBe("over-budget");
  });

  it("leaves a file under the per-file minimum excess alone, and judges Playwright lanes as a whole", () => {
    const small = new Map(Object.entries(forty()).map(([k, s], i) => [k, i === 0 ? s * 1.45 : s]));
    expect(budget.compareLane(forty(), small, budget.LANES.unit).verdict).toBe("within-budget");
    const oneTest = new Map(Object.entries(forty()).map(([k, s], i) => [k, i === 0 ? s + 60 : s]));
    expect(budget.compareLane(forty(), oneTest, budget.LANES.browser)).toMatchObject({ verdict: "within-budget", overUnits: [] });
  });

  it("does not read a speed-up of most units as a fast runner hiding a slowdown", () => {
    const sped = new Map(Object.entries(base).map(([k, s], i) => [k, i < 30 ? s * 0.4 : s]));
    expect(budget.compareLane(base, sped, LANE)).toMatchObject({ verdict: "within-budget", factor: budget.POLICY.factorBand[0] });
  });

  it("judges files against the upper quartile of the ratios, which a PR that speeds up most files cannot drag down (PR #2107 review)", () => {
    const base = unitLane();
    const keep = (i: number) => 0.75 + 0.05 * ((i % 5) / 4); // 20-25% faster
    for (const runner of [1.15, 1.33]) {
      const reviewer = spedUp(base, runner, 30, keep);
      const r = budget.compareLane(base, reviewer, budget.LANES.unit);
      expect(r, `runner ${runner}`).toMatchObject({ verdict: "within-budget", overUnits: [] });
      expect(r.upperFactor).toBeCloseTo(runner, 5);
      // Negative control: the median alone read the 30 sped-up files as the runner and failed the unchanged big ones.
      const medianOnly = budget.compareLane(base, reviewer, budget.LANES.unit, { ...budget.POLICY, upperQuantile: 0.5 });
      expect(medianOnly.verdict, `runner ${runner}`).toBe("over-budget");
      expect(medianOnly.overUnits.map((u) => u.key)).toContain("tests/u50.test.ts");
    }
  });

  it("still fails one file 1.5x slower with the rest unchanged, and passes every file 1.36x slower", () => {
    const base = unitLane();
    const one = new Map(Object.entries(base).map(([k, s]) => [k, k === "tests/u49.test.ts" ? s * 1.5 : s]));
    const r = budget.compareLane(base, one, budget.LANES.unit);
    expect(r.verdict).toBe("over-budget");
    expect(r.laneOver).toBe(false);
    expect(r.overUnits.map((u) => u.key)).toEqual(["tests/u49.test.ts"]);
    const onSlowRunner = new Map([...scaled(base, 1.36)].map(([k, s]) => [k, k === "tests/u49.test.ts" ? s * 1.5 : s]));
    expect(budget.compareLane(base, onSlowRunner, budget.LANES.unit).overUnits.map((u) => u.key)).toEqual(["tests/u49.test.ts"]);
    expect(budget.compareLane(base, scaled(base, 1.36), budget.LANES.unit)).toMatchObject({ verdict: "within-budget", overUnits: [], laneOver: false });
  });

  it("does not fail a lane total that the upper-quartile runner reading explains: most small files 40% faster on a slow runner", () => {
    const base = unitLane();
    const r = budget.compareLane(base, spedUp(base, 1.3, 30, () => 0.6), budget.LANES.unit);
    // The median reads the sped-up files as the runner, so the lane alone looks over: +20% and +30 s ...
    expect(r.ratio!).toBeGreaterThan(1 + budget.POLICY.threshold);
    expect(r.excessSeconds).toBeGreaterThan(budget.LANES.unit.minDeltaSeconds);
    // ... yet it is under the baseline at the upper-quartile reading, so it passes.
    expect(r).toMatchObject({ laneOver: false, overUnits: [], verdict: "within-budget" });
  });

  it("KNOWN LIMIT: speed-ups past about two thirds of the measurable files reach the upper quartile too", () => {
    const base = unitLane();
    const r = budget.compareLane(base, spedUp(base, 1.3, 40, () => 0.6), budget.LANES.unit);
    expect(r.verdict).toBe("over-budget");
    expect(r.overUnits.map((u) => u.key)).toContain("tests/u50.test.ts");
  });

  it("a small lane whose three heaviest tests slow by the whole lane's time still fails; the upper quartile does not absorb it", () => {
    const base = googleLane();
    const total = GOOGLE.reduce((a, b) => a + b, 0);
    const heaviest = new Set(Object.keys(base).sort((a, b) => base[b] - base[a]).slice(0, 3));
    const slowed = new Map(Object.entries(base).map(([k, s]) => [k, heaviest.has(k) ? s + total / 3 : s]));
    const r = budget.compareLane(base, slowed, budget.LANES.google);
    expect(r.measuredFactor).toBe(1);
    expect(r.upperMeasuredFactor!).toBeGreaterThan(1);
    expect(r).toMatchObject({ laneOver: true, verdict: "over-budget" });
  });

  it("KNOWN LIMIT: a slowdown spread over more than a quarter of the measurable units reads as runner speed", () => {
    const base = forty();
    const spread = new Map(Object.entries(base).map(([k, s], i) => [k, i % 3 === 0 ? s * 1.6 : s]));
    const r = budget.compareLane(base, spread, LANE);
    expect(r.ratio!).toBeGreaterThan(1 + budget.POLICY.threshold);
    expect(r.upperMeasuredFactor).toBeCloseTo(1.6, 5);
    expect(r).toMatchObject({ laneOver: false, verdict: "within-budget" });
  });

  it("interpolates the quantile between the nearest ranks, so 0.5 is the median", () => {
    expect(budget.quantile([4, 1, 3, 2], 0.5)).toBe(2.5);
    expect(budget.quantile([1, 2, 3, 4, 5], 0.75)).toBe(4);
    expect(budget.quantile([1, 2, 3, 4], 0.75)).toBeCloseTo(3.25, 10);
    expect(budget.quantile([7], 0.75)).toBe(7);
  });

  it("assumes the slowest runner when too few units can measure it, and needs the minimum absolute excess", () => {
    const small = { a: 4, b: 4, c: 4 };
    const r = budget.compareLane(small, new Map([["a", 4], ["b", 4], ["c", 12]]), { minDeltaSeconds: 15, unitMinDeltaSeconds: null, selectsPerPr: false });
    expect(r).toMatchObject({ measuredFactor: null, factor: budget.POLICY.factorBand[1], verdict: "within-budget" });
    expect(budget.compareLane(small, new Map([["a", 4], ["b", 4], ["c", 40]]), { minDeltaSeconds: 15, unitMinDeltaSeconds: null, selectsPerPr: false }).verdict).toBe("over-budget");
    expect(budget.compareLane({ a: 1 }, new Map([["a", 25]]), LANE).verdict).toBe("within-budget");
  });

  it("leaves units with no baseline out of the ratio and lists them", () => {
    const current = new Map([...scaled(base, 1), ["tests/new.test.ts", 500]]);
    const r = budget.compareLane(base, current, LANE);
    expect(r.verdict).toBe("within-budget");
    expect(r.unbaselined).toEqual([{ key: "tests/new.test.ts", cur: 500 }]);
    expect(budget.compareLane(base, new Map([["tests/new.test.ts", 500]]), LANE).verdict).toBe("unmatched");
    expect(budget.compareLane(base, new Map([["tests/new.test.ts", 500]]), budget.LANES.browser).verdict).toBe("no-comparable-time");
  });
});

describe("lane-time-budget CLI", () => {
  let dir: string;
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function run(lane: string, reports: Record<string, string> | null, baselineUnits: Record<string, number> = forty()) {
    dir = mkdtempSync(path.join(tmpdir(), "lane-budget-"));
    const baseline = path.join(dir, "baseline.json");
    writeFileSync(baseline, JSON.stringify({ lanes: { [lane]: { runs: ["1"], units: baselineUnits } } }));
    const junit = path.join(dir, "junit-results");
    if (reports) {
      mkdirSync(junit);
      for (const [f, xml] of Object.entries(reports)) writeFileSync(path.join(junit, f), xml);
    }
    const out: string[] = [];
    const summary = path.join(dir, "summary.md");
    const code = budget.main(["--lane", lane, "--baseline", baseline, junit], { log: (s) => out.push(s), error: (s) => out.push(s), summaryFile: summary });
    return { code, out: out.join("\n"), summary: readFileSync(summary, "utf8") };
  }

  it("DELIBERATE BREAK: a Vitest JUnit report 21% slower than the baseline fails the step, 19% passes", () => {
    const fives = Object.fromEntries(Object.keys(forty()).map((k) => [k, 5]));
    // Nine of forty files, under a quarter, each under the per-file +5 s: only the lane rule can catch it.
    const at = (fraction: number) => vitestXml(Object.fromEntries(localized(fives, fraction, 9)));
    const red = run("unit", { "vitest-unit.xml": at(0.21) }, fives);
    expect(red.code).toBe(1);
    expect(red.out).toMatch(/OVER-BUDGET/);
    expect(red.out).toMatch(/The lane total is over budget\./);
    expect(red.out).not.toMatch(/files are over budget on their own/);
    expect(red.summary).toMatch(/OVER-BUDGET/);
    expect(run("unit", { "vitest-unit.xml": at(0.19) }, fives).code).toBe(0);
  });

  it("DELIBERATE BREAK: a Playwright JUnit report 21% slower than the baseline fails the step, 19% passes", () => {
    const tests = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`t${String(i).padStart(2, "0")}`, 10]));
    const baseline = Object.fromEntries(Object.keys(tests).map((t) => [`a.spec.ts › [chromium] ${t}`, 10]));
    const at = (fraction: number) => playwrightXml(Object.fromEntries(localized(tests, fraction)));
    expect(run("browser", { "playwright-1.xml": at(0.21) }, baseline).code).toBe(1);
    expect(run("browser", { "playwright-1.xml": at(0.19) }, baseline).code).toBe(0);
  });

  it("a test that failed once and passed on retry counts at its passing attempt, so it does not trip a small lane (PR #2107 review)", () => {
    const base = Object.fromEntries(GOOGLE.map((s, i) => [`google.spec.ts › [chromium] g${String(i).padStart(2, "0")}`, s]));
    const retried = run("google", { "playwright-1.xml": flakyGoogleXml(5.5, 23, true) }, base);
    expect(retried.code).toBe(0);
    expect(retried.out).toMatch(/WITHIN-BUDGET/);
    expect(budget.parseJUnit(flakyGoogleXml(5.5, 23, true)).units.get("google.spec.ts › [chromium] g11")).toBe(5.5);
    // The same run written without includeRetries sums both attempts: one flaky test put this 49 s lane 47% over.
    const summed = run("google", { "playwright-1.xml": flakyGoogleXml(5.5, 23, false) }, base);
    expect(summed.code).toBe(1);
    expect(summed.out).toMatch(/The lane total is over budget/);
  });

  it("prints the seconds to commit for an intended slowdown: now divided by the measured runner factor, or raw when it is not measured", () => {
    const base = unitLane();
    const slow = new Map([...scaled(base, 1.25)].map(([k, s]) => [k, k === "tests/u49.test.ts" ? s * 1.5 : s]));
    const red = run("unit", { "vitest-unit.xml": vitestXml(Object.fromEntries(slow)) }, base);
    expect(red.code).toBe(1);
    // 28.3 s x 1.25 runner x 1.5 = 53.1 s now; on the baseline's runner that is 28.3 x 1.5 = 42.5 s.
    expect(red.out).toMatch(/53\.1s vs 28\.3s x 1\.250 {2}set to 42\.5s {2}tests\/u49\.test\.ts/);
    expect(red.out).toMatch(/1 files are over budget on their own\. Make them faster\. When the slowdown is intended, set each slowed unit's entry in scripts\/ci\/lane-time-baseline\.json to its "set to" seconds above, in this PR\./);
    const few = run("mobile", { "playwright-1.xml": playwrightXml({ a: 4, b: 4, c: 40 }) }, { "a.spec.ts › [chromium] a": 4, "a.spec.ts › [chromium] b": 4, "a.spec.ts › [chromium] c": 4 });
    expect(few.code).toBe(1);
    expect(few.out).toMatch(/runner factor 1\.500, assumed: only 3 baselined units take >= 1s, fewer than the 10 needed/);
    expect(few.out).toMatch(/set to 40\.0s {2}a\.spec\.ts › \[chromium\] c/);
  });

  it("sums every report of a lane, as a browser shard's passes write several", () => {
    const tests = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`t${i}`, 10]));
    const baseline = Object.fromEntries(Object.keys(tests).map((t) => [`a.spec.ts › [chromium] ${t}`, 10]));
    const half = (n: number) => Object.fromEntries(Object.entries(tests).filter((_, i) => i % 2 === n));
    const ok = run("browser", { "playwright-1.xml": playwrightXml(half(0)), "playwright-2.xml": playwrightXml(half(1), ["s"]) }, baseline);
    expect(ok.code).toBe(0);
    expect(ok.out).toMatch(/12 baselined units/);
  });

  it("fails rather than passing vacuously when the report is missing, absent from the directory, empty or malformed", () => {
    expect(run("unit", null).out).toMatch(/FAILED to measure: no JUnit report directory/);
    expect(run("unit", null).code).toBe(1);
    expect(run("unit", { "notes.txt": "x" }).code).toBe(1);
    const empty = run("unit", { "vitest-unit.xml": '<testsuites name="vitest tests" tests="0" failures="0" errors="0" time="0">\n</testsuites>\n' });
    expect(empty).toMatchObject({ code: 1 });
    expect(empty.out).toMatch(/no timed tests/);
    expect(run("unit", { "vitest-unit.xml": vitestXml({ "tests/f00.test.ts": 1 }).replace('time="1">', 'time="Infinity">') }).code).toBe(1);
    expect(run("unit", { "vitest-unit.xml": "" }).code).toBe(1);
  });

  it("a report whose units all miss the baseline fails a fixed lane, and passes with a notice where specs vary by PR", () => {
    const renamed = run("unit", { "vitest-unit.xml": vitestXml({ "tests/renamed.test.ts": 10 }) });
    expect(renamed.code).toBe(1);
    expect(renamed.out).toMatch(/UNMATCHED/);
    expect(renamed.out).toMatch(/Before merge the fix is a hand edit: rename this lane's keys in scripts\/ci\/lane-time-baseline\.json/);
    expect(renamed.out).toMatch(/can refresh the lane only after merge/);
    const newSpecOnly = run("browser", { "playwright-1.xml": playwrightXml({ "a new test": 10 }) }, { "a.spec.ts › [chromium] old": 10 });
    expect(newSpecOnly.code).toBe(0);
    expect(newSpecOnly.out).toMatch(/NO-COMPARABLE-TIME/);
  });

  it("fails when the baseline has no entry for the lane, and refuses an unknown lane", () => {
    dir = mkdtempSync(path.join(tmpdir(), "lane-budget-"));
    const baseline = path.join(dir, "baseline.json");
    writeFileSync(baseline, JSON.stringify({ lanes: {} }));
    const io = { log: () => {}, error: () => {} };
    expect(budget.main(["--lane", "unit", "--baseline", baseline, dir], io)).toBe(1);
    expect(budget.main(["--lane", "nope", dir], io)).toBe(2);
  });
});

describe("the committed baseline and the generator", () => {
  const doc = JSON.parse(readFileSync(budget.BASELINE_PATH, "utf8")) as {
    since: string | null;
    lanes: Record<string, { runs: string[]; units: Record<string, number> }>;
  };

  it("holds every lane, built from at least one run, with finite non-negative times", () => {
    expect(Object.keys(doc.lanes).sort()).toEqual(Object.keys(budget.LANES).sort());
    for (const [lane, b] of Object.entries(doc.lanes)) {
      expect(b.runs.length, lane).toBeGreaterThan(0);
      const values = Object.values(b.units);
      expect(values.length, lane).toBeGreaterThan(0);
      for (const v of values) expect(Number.isFinite(v) && v >= 0, `${lane}: ${v}`).toBe(true);
    }
    expect(doc.since).toMatch(/^[0-9a-f]{40}$/);
  });

  it("maps each CI timing artifact to exactly one lane", () => {
    expect(budget.laneForArtifact("junit-vitest-unit")).toBe("unit");
    expect(budget.laneForArtifact("junit-playwright-shard-3")).toBe("browser");
    expect(budget.laneForArtifact("junit-nightly-playwright-shard-1")).toBeNull();
    expect(budget.laneForArtifact("playwright-traces-shard-1")).toBeNull();
  });

  it("takes the per-unit median over the newest runs that carried the lane, and replays them clean", () => {
    const r = (id: string, unit: Record<string, number>) => ({ id, lanes: { unit: new Map(Object.entries(unit)) } });
    const runs = [r("5", { a: 3, b: 1 }), r("4", { a: 1 }), { id: "3", lanes: {} }, r("2", { a: 2, b: 5 }), r("1", { a: 100 })];
    const lanes = generator.buildBaseline(runs, 3);
    expect(lanes.unit).toEqual({ runs: ["5", "4", "2"], units: { a: 2, b: 3 } });
    expect(lanes.db).toBeUndefined();
    const same = [r("2", forty()), r("1", forty())];
    expect(generator.replay(same, 10).map((x) => x.verdict)).toEqual(["within-budget", "within-budget"]);
  });

  it("counts a main run whose only failures are lane time budgets, and refuses any other failure", () => {
    const ok = (name: string): Job => ({ name, conclusion: "success", steps: [{ name: "Unit tests", conclusion: "success" }] });
    const budgetRed = (name: string, lane: string): Job => ({
      name,
      conclusion: "failure",
      steps: [
        { name: "Unit tests", conclusion: "success" },
        { name: `Lane time budget (${lane})`, conclusion: "failure" },
        { name: "Upload test timing report (JUnit)", conclusion: "success" },
      ],
    });
    const aggregatorRed: Job = { name: generator.BROWSER_AGGREGATOR, conclusion: "failure", steps: [{ name: "Fail closed on prerequisites", conclusion: "failure" }] };
    expect(generator.failedOnlyOnBudget([ok("typecheck / lint / build / test / safety gates"), budgetRed("lane time budget (unit)", "unit")])).toBe(true);
    expect(generator.failedOnlyOnBudget([budgetRed("browser shard 2 (extended)", "browser"), aggregatorRed, ok("db integration (local supabase)")])).toBe(true);
    // A green run is not this function's case, and an aggregator red with no shard behind it is unexplained.
    expect(generator.failedOnlyOnBudget([ok("x")])).toBe(false);
    expect(generator.failedOnlyOnBudget([budgetRed("lane time budget (unit)", "unit"), aggregatorRed])).toBe(false);
    // A failed test step, a cancelled or timed-out job, or a failure with no failed step all keep the run out.
    const testRed: Job = { name: "db integration (local supabase)", conclusion: "failure", steps: [{ name: "DB/RLS integration tests", conclusion: "failure" }, { name: "Lane time budget (db)", conclusion: "skipped" }] };
    expect(generator.failedOnlyOnBudget([budgetRed("lane time budget (unit)", "unit"), testRed])).toBe(false);
    expect(generator.failedOnlyOnBudget([{ ...budgetRed("google browser e2e (fake google)", "google"), conclusion: "cancelled" }])).toBe(false);
    expect(generator.failedOnlyOnBudget([{ name: "payment browser e2e (fake stripe)", conclusion: "failure", steps: [] }])).toBe(false);
    expect(generator.failedOnlyOnBudget([{ name: "x", conclusion: "failure", steps: [{ name: "Lane time budget (unit)", conclusion: "cancelled" }] }])).toBe(false);
  });

  it("names the budget steps, the browser aggregator and its shards the way ci.yml does", () => {
    const ci = readFileSync(".github/workflows/ci.yml", "utf8");
    const names = [...ci.matchAll(/^ {6}- name: (Lane time budget \([\w-]+\))$/gm)].map((m) => m[1]);
    expect(names.length).toBe(Object.keys(budget.LANES).length);
    expect(ci).toContain(`    name: ${generator.BROWSER_AGGREGATOR}\n`);
    expect(ci).toMatch(/^ {4}name: browser shard \$\{\{ matrix\.shard \}\}/m);
    expect(generator.BROWSER_SHARD.test("browser shard 3 (extended)")).toBe(true);
  });
});
