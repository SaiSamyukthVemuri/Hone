import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
// @ts-expect-error - .mjs utilities ship without type declarations
import * as untypedBudget from "../../scripts/ci/lane-time-budget.mjs";
// @ts-expect-error - .mjs utilities ship without type declarations
import * as untypedGenerator from "../../scripts/ci/lane-time-budget-baseline.mjs";

type Lane = { artifact: RegExp; minDeltaSeconds: number; unitMinDeltaSeconds: number | null; selectsPerPr: boolean };
type Policy = {
  threshold: number;
  floorSeconds: number;
  minFactorKeys: number;
  runnerQuantile: number;
  upperQuantile: number;
  factorBand: [number, number];
  smallLaneSeconds: number;
  smallLaneMinDeltaSeconds: number;
};
type Result = {
  verdict: "within-budget" | "over-budget" | "no-comparable-time" | "unmatched" | "invalid" | "runner-too-slow" | "not-judged";
  ratio: number | null;
  rawRatio: number | null;
  netFaster: boolean;
  minDeltaSeconds: number;
  baseSeconds: number;
  currentSeconds: number;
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
type Job = { name: string; conclusion: string | null };
type Run = { id: string; lanes: Record<string, Map<string, number>>; artifacts?: Record<string, { lane: string; units: Map<string, number> }> };
const budget = untypedBudget as {
  POLICY: Policy;
  LANES: Record<string, Lane>;
  BASELINE_PATH: string;
  laneForArtifact(name: string): string | null;
  quantile(values: number[], q: number): number;
  parseJUnit(xml: string, source?: string): { units: Map<string, number>; testcases: number; skipped: number; failures: number };
  compareLane(baseline: Record<string, number>, current: Map<string, number>, lane: Omit<Lane, "artifact">, policy?: Policy): Result;
  main(argv: string[], io: { log: (s: string) => void; error: (s: string) => void; summaryFile?: string }): number;
  PASSING_VERDICTS: Set<string>;
};
const generator = untypedGenerator as {
  jobForArtifact(artifact: string, jobs: Job[]): Job | null;
  refuseReading(job: Job | null | undefined, report: { failures: number }): string | null;
  readRunDir(runDir: string, id: string): Run & { artifacts: NonNullable<Run["artifacts"]>; refused: Array<{ artifact: string; why: string }> };
  buildBaseline(runs: Run[], maxRuns: number): Record<string, { runs: string[]; units: Record<string, number> }>;
  replay(runs: Run[], maxRuns: number): Array<Result & { lane: string; artifact: string; run: string }>;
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
// The db lane's shape in the Dec 2026 baseline: one 84.7 s file, 14 of 4.9-24 s, then 42 measurable and 267 small ones, about 383 s.
const DB_HEAVY = [84.7, 24, 23, 13.2, 9.9, 9.8, 8.3, 7.7, 7.4, 6.9, 6.8, 5.4, 5.2, 5.1, 4.9];
const dbLane = (): Record<string, number> => ({
  ...Object.fromEntries(DB_HEAVY.map((s, i) => [`tests/db/h${String(i).padStart(2, "0")}.db.test.ts`, s])),
  ...Object.fromEntries(Array.from({ length: 42 }, (_, i) => [`tests/db/m${String(i).padStart(2, "0")}.db.test.ts`, 1 + (i % 8) * 0.45])),
  ...Object.fromEntries(Array.from({ length: 267 }, (_, i) => [`tests/db/s${String(i).padStart(3, "0")}.db.test.ts`, 0.19])),
});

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

describe("parseJUnit failures", () => {
  it("counts a failed or errored test, never a retried test's flakyFailure", () => {
    expect(budget.parseJUnit(vitestXml({ "tests/a.test.ts": 1 })).failures).toBe(0);
    const failed = vitestXml({ "tests/a.test.ts": 1 }).replace("</testcase>", '<failure message="x">boom</failure></testcase>');
    expect(budget.parseJUnit(failed).failures).toBe(1);
    expect(budget.parseJUnit(playwrightXml({ a: 1 }).replace("</testcase>", "<error message=\"x\"/></testcase>")).failures).toBe(1);
    expect(budget.parseJUnit(flakyGoogleXml(5.5, 23, true)).failures).toBe(0);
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

  it("reads a lane-wide slowdown inside the band as runner speed, and judges a faster runner at the band's floor", () => {
    const [lo, hi] = budget.POLICY.factorBand;
    const slowRunner = budget.compareLane(base, scaled(base, hi), LANE);
    expect(slowRunner).toMatchObject({ verdict: "within-budget", factor: hi });
    expect(budget.compareLane(base, scaled(base, 1.21), LANE).verdict).toBe("within-budget");
    expect(budget.compareLane(base, scaled(base, lo * 0.5), LANE)).toMatchObject({ verdict: "within-budget", factor: lo });
    // The floor only raises the expected time: a localized slowdown on a fast runner still fails once it clears it.
    expect(budget.compareLane(base, localized(Object.fromEntries(scaled(base, 0.7)), 0.65), LANE)).toMatchObject({ verdict: "over-budget", factor: lo });
  });

  it("DELIBERATE BREAK: a runner whose median is above the band is not judged, so an unchanged lane on it never fails (PR #2107 review)", () => {
    const [, hi] = budget.POLICY.factorBand;
    // A 1.8x runner that slows the eight heaviest tests to 2x: nothing changed, yet at the capped factor it reads +30% and +496 s,
    // also above the upper-quartile reading, so it failed.
    const heavy = { ...Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`s${i}`, 10])), ...Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`h${i}`, 100])) };
    const runner = new Map(Object.entries(heavy).map(([k, s]) => [k, s * (k.startsWith("h") ? 2 : 1.8)]));
    const r = budget.compareLane(heavy, runner, LANE);
    expect(r.measuredFactor).toBeCloseTo(1.8, 5);
    expect(r).toMatchObject({ verdict: "runner-too-slow", laneOver: true, factor: hi });
  });

  it("DELIBERATE BREAK: the upper quartile is used as measured above the band, so files an unchanged runner slowed do not fail (PR #2107 review)", () => {
    // Median 1.3, upper quartile 1.9: capped at the band, the slow quarter's files read over on their own.
    const thirties = Object.fromEntries(Object.keys(forty()).map((k) => [k, 30]));
    const quarter = new Map(Object.keys(thirties).map((k, i) => [k, 30 * (i < 26 ? 1.3 : 1.9)]));
    const r = budget.compareLane(thirties, quarter, budget.LANES.unit);
    expect(r.measuredFactor).toBeCloseTo(1.3, 5);
    expect(r.upperFactor).toBeCloseTo(1.9, 5);
    expect(r).toMatchObject({ verdict: "within-budget", overUnits: [], laneOver: false });
  });

  it("finds a localized slowdown on a slow runner too, up to the band's edge", () => {
    for (const runner of [1.4, 1.45]) {
      const regressed = localized(Object.fromEntries(scaled(base, runner)), 0.25);
      const r = budget.compareLane(base, regressed, LANE);
      expect(r.factor, `runner ${runner}`).toBeCloseTo(runner, 5);
      expect(r.verdict, `runner ${runner}`).toBe("over-budget");
    }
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

  it("DELIBERATE BREAK: a shared helper that speeds up most files never fails the unchanged ones while the lane is faster in raw seconds (PR #2107 review)", () => {
    const base = dbLane();
    const heaviest = "tests/db/h00.db.test.ts";
    // A 1.1x runner; every file but the heaviest 20-50% faster: the reviewer's case, 84.7 s reading 93.2 s.
    const keep = (i: number) => 0.5 + 0.3 * ((i % 7) / 6);
    const current = new Map(Object.entries(base).map(([k, s], i) => [k, s * 1.1 * (k === heaviest ? 1 : keep(i))]));
    const r = budget.compareLane(base, current, budget.LANES.db);
    expect(r.currentSeconds).toBeLessThan(r.baseSeconds);
    expect(r).toMatchObject({ verdict: "within-budget", netFaster: true, laneOver: false, overUnits: [] });
    // Without the gate the file rule fails it: the sped-up files pull the upper quartile to the 0.9 floor.
    expect(r.upperFactor).toBe(budget.POLICY.factorBand[0]);
    const wall = current.get(heaviest)!;
    expect(wall).toBeGreaterThan(84.7 * r.upperFactor * (1 + budget.POLICY.threshold));
    expect(wall - 84.7 * r.upperFactor).toBeGreaterThan(budget.LANES.db.unitMinDeltaSeconds!);
  });

  it("DELIBERATE BREAK: one file +21% and +5.9 s in an otherwise unchanged lane still fails; the gate does not cover it", () => {
    const base = unitLane();
    const one = new Map(Object.entries(base).map(([k, s]) => [k, k === "tests/u49.test.ts" ? s * 1.21 : s]));
    const r = budget.compareLane(base, one, budget.LANES.unit);
    expect(r).toMatchObject({ verdict: "over-budget", netFaster: false, laneOver: false });
    expect(r.overUnits.map((u) => u.key)).toEqual(["tests/u49.test.ts"]);
    expect(budget.compareLane(base, new Map(Object.entries(base).map(([k, s]) => [k, k === "tests/u49.test.ts" ? s * 1.19 : s])), budget.LANES.unit).verdict).toBe("within-budget");
  });

  it("KNOWN LIMIT: past the gate, a lane slower in raw seconds whose speed-ups pass two thirds of its files can still fail unchanged ones", () => {
    const base = unitLane();
    const r = budget.compareLane(base, spedUp(base, 1.3, 40, () => 0.6), budget.LANES.unit);
    expect(r.currentSeconds).toBeGreaterThan(r.baseSeconds);
    expect(r.verdict).toBe("over-budget");
    expect(r.overUnits.map((u) => u.key)).toContain("tests/u50.test.ts");
  });

  it("KNOWN LIMIT: on a fast runner, a localized slowdown smaller than the runner's saving passes, since the lane is faster in raw seconds", () => {
    const base = unitLane();
    const hidden = new Map([...scaled(base, 0.85)].map(([k, s]) => [k, k === "tests/u50.test.ts" ? s + 40 : s]));
    expect(budget.compareLane(base, hidden, budget.LANES.unit)).toMatchObject({ verdict: "within-budget", netFaster: true, overUnits: [] });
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

  it("DELIBERATE BREAK: a lane under 120 s needs 40 s of excess, so one test's 39 s hiccup does not fail it, 41 s does (PR #2107 review)", () => {
    const base = googleLane();
    const bump = (extra: number) => new Map(Object.entries(base).map(([k, s], i) => [k, i === 0 ? s + extra : s]));
    expect(budget.compareLane(base, bump(39), budget.LANES.google)).toMatchObject({ verdict: "within-budget", minDeltaSeconds: budget.POLICY.smallLaneMinDeltaSeconds });
    expect(budget.compareLane(base, bump(41), budget.LANES.google)).toMatchObject({ verdict: "over-budget", laneOver: true });
    // A lane at 120 s or more keeps its own minimum.
    expect(budget.compareLane(forty(), localized(forty(), 0.21), budget.LANES.google)).toMatchObject({ verdict: "over-budget", minDeltaSeconds: budget.LANES.google.minDeltaSeconds });
  });

  it("KNOWN LIMIT: a slowdown spread over more than a quarter of the measurable units reads as runner speed, and over half past the band is not judged", () => {
    const base = forty();
    const spread = new Map(Object.entries(base).map(([k, s], i) => [k, i % 3 === 0 ? s * 1.6 : s]));
    const r = budget.compareLane(base, spread, LANE);
    expect(r.ratio!).toBeGreaterThan(1 + budget.POLICY.threshold);
    expect(r.upperMeasuredFactor).toBeCloseTo(1.6, 5);
    expect(r).toMatchObject({ laneOver: false, verdict: "within-budget" });
    const most = new Map(Object.entries(base).map(([k, s], i) => [k, i % 3 === 0 ? s : s * 1.6]));
    expect(budget.compareLane(base, most, LANE).verdict).toBe("runner-too-slow");
  });

  it("interpolates the quantile between the nearest ranks, so 0.5 is the median", () => {
    expect(budget.quantile([4, 1, 3, 2], 0.5)).toBe(2.5);
    expect(budget.quantile([1, 2, 3, 4, 5], 0.75)).toBe(4);
    expect(budget.quantile([1, 2, 3, 4], 0.75)).toBeCloseTo(3.25, 10);
    expect(budget.quantile([7], 0.75)).toBe(7);
  });

  it("DELIBERATE BREAK: with too few units to measure the runner, a lane up to 1.5x is judged at the slowest runner and one above is not judged (PR #2107 review)", () => {
    const small = { a: 4, b: 4, c: 4 };
    const at = (c: number) => budget.compareLane(small, new Map([["a", 4], ["b", 4], ["c", c]]), budget.LANES.mobile);
    expect(at(9.88)).toMatchObject({ measuredFactor: null, factor: budget.POLICY.factorBand[1], verdict: "within-budget" });
    expect(at(10.12)).toMatchObject({ measuredFactor: null, verdict: "not-judged" });
    expect(at(40).verdict).toBe("not-judged");
    expect(budget.PASSING_VERDICTS.has("not-judged")).toBe(true);
    expect(budget.compareLane({ a: 1 }, new Map([["a", 25]]), LANE).verdict).toBe("not-judged");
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
    const retried = run("google", { "playwright-1.xml": flakyGoogleXml(5.5, 45, true) }, base);
    expect(retried.code).toBe(0);
    expect(retried.out).toMatch(/WITHIN-BUDGET/);
    expect(budget.parseJUnit(flakyGoogleXml(5.5, 23, true)).units.get("google.spec.ts › [chromium] g11")).toBe(5.5);
    // The same run written without includeRetries sums both attempts: one flaky test that timed out once put this 49 s lane 92% over.
    const summed = run("google", { "playwright-1.xml": flakyGoogleXml(5.5, 45, false) }, base);
    expect(summed.code).toBe(1);
    expect(summed.out).toMatch(/The lane total is over budget/);
  });

  it("prints the seconds to commit for an intended slowdown: now divided by the factor the rule applied", () => {
    const base = unitLane();
    const slow = new Map([...scaled(base, 1.25)].map(([k, s]) => [k, k === "tests/u49.test.ts" ? s * 1.5 : s]));
    const red = run("unit", { "vitest-unit.xml": vitestXml(Object.fromEntries(slow)) }, base);
    expect(red.code).toBe(1);
    // 28.3 s x 1.25 runner x 1.5 = 53.1 s now; on the baseline's runner that is 28.3 x 1.5 = 42.5 s.
    expect(red.out).toMatch(/53\.1s vs 28\.3s x 1\.250 {2}set to 42\.5s {2}tests\/u49\.test\.ts/);
    expect(red.out).toMatch(/1 files are over budget on their own\. Make them faster\. When the slowdown is intended, set each slowed unit's entry in scripts\/ci\/lane-time-baseline\.json to its "set to" seconds above, in this PR\./);
    expect(red.out).toMatch(/"set to" is the seconds now \/ 1\.250, the factor the file rule applied/);
    const few = run("mobile", { "playwright-1.xml": playwrightXml({ a: 4, b: 4, c: 9 }) }, { "a.spec.ts › [chromium] a": 4, "a.spec.ts › [chromium] b": 4, "a.spec.ts › [chromium] c": 4 });
    expect(few.code).toBe(0);
    expect(few.out).toMatch(/runner factor 1\.500, assumed: only 3 baselined units take >= 1s, fewer than the 10 needed/);
    expect(few.out).toMatch(/set to 6\.0s {2}a\.spec\.ts › \[chromium\] c/);
  });

  it("DELIBERATE BREAK: on a runner faster than the band, \"set to\" divides by the 0.9 floor the rule applied, never the measured median (PR #2107 review)", () => {
    const base = unitLane();
    const fast = new Map([...scaled(base, 0.8)].map(([k, s]) => [k, k === "tests/u50.test.ts" ? s + 70 : s]));
    const red = run("unit", { "vitest-unit.xml": vitestXml(Object.fromEntries(fast)) }, base);
    expect(red.code).toBe(1);
    // 29.4 x 0.8 + 70 = 93.5 s now: / 0.9 = 103.9 s, where the measured median 0.8 would print 116.9 s.
    expect(red.out).toMatch(/median ratio 0\.800/);
    expect(red.out).toMatch(/93\.5s vs 29\.4s x 0\.900 {2}set to 103\.9s {2}tests\/u50\.test\.ts/);
    expect(red.out).not.toMatch(/set to 116\.9s/);
  });

  it("passes a lane with too few units to measure the runner above 1.5x its baseline, with a notice", () => {
    const base = { "a.spec.ts › [chromium] a": 4, "a.spec.ts › [chromium] b": 4, "a.spec.ts › [chromium] c": 4 };
    const unread = run("mobile", { "playwright-1.xml": playwrightXml({ a: 8, b: 8, c: 40 }) }, base);
    expect(unread.code).toBe(0);
    expect(unread.out).toMatch(/NOT-JUDGED/);
    expect(unread.out).toMatch(/runner not measured: only 3 baselined units take >= 1s, fewer than the 10 needed, and the lane reads 4\.667x its baseline/);
    expect(unread.out).toMatch(/this run is not judged and the step passes/);
  });

  it("says when the lane is at or under its baseline in raw seconds, and lists no file as over", () => {
    const base = dbLane();
    const current = new Map(Object.entries(base).map(([k, s]) => [k, k === "tests/db/h00.db.test.ts" ? s * 1.1 : s * 0.6]));
    const ok = run("db", { "vitest-db.xml": vitestXml(Object.fromEntries(current)) }, base);
    expect(ok.code).toBe(0);
    expect(ok.out).toMatch(/WITHIN-BUDGET/);
    expect(ok.out).toMatch(/the lane is at or under its baseline in raw seconds .*, so nothing in it is over budget/);
    expect(ok.out).toMatch(/0 over/);
  });

  it("passes a runner above the band with a notice instead of a red, and says when a fast runner is judged at the floor", () => {
    const base = unitLane();
    const slow = run("unit", { "vitest-unit.xml": vitestXml(Object.fromEntries(scaled(base, 1.76))) }, base);
    expect(slow.code).toBe(0);
    expect(slow.out).toMatch(/RUNNER-TOO-SLOW/);
    expect(slow.out).toMatch(/runner too slow to judge: factor 1\.760 \(median ratio\), upper quartile 1\.760/);
    expect(slow.out).toMatch(/this run is not judged and the step passes/);
    expect(slow.out).not.toMatch(/set to/);
    expect(slow.summary).toMatch(/RUNNER-TOO-SLOW/);
    const fast = run("unit", { "vitest-unit.xml": vitestXml(Object.fromEntries(scaled(base, 0.7))) }, base);
    expect(fast.code).toBe(0);
    expect(fast.out).toMatch(/runner faster than the band: judged at its floor 0\.9, which is lenient, never stricter/);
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

  it("judges each lane on its own: a run whose other jobs failed still counts for a lane whose job passed (PR #2107 review)", () => {
    const runDir = mkdtempSync(path.join(tmpdir(), "lane-run-"));
    try {
      const put = (artifact: string, file: string, xml: string) => {
        mkdirSync(path.join(runDir, artifact), { recursive: true });
        writeFileSync(path.join(runDir, artifact, file), xml);
      };
      const shardTests = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`t${i}`, 10]));
      put("junit-vitest-unit", "vitest-unit.xml", vitestXml(forty()));
      put("junit-vitest-db", "vitest-db.xml", vitestXml({ "tests/db/a.db.test.ts": 3 }).replace("</testcase>", "<failure/></testcase>"));
      put("junit-playwright-shard-1", "playwright-1.xml", playwrightXml(shardTests));
      put("junit-playwright-shard-2", "playwright-2.xml", playwrightXml({ other: 5 }));
      put("junit-playwright-shard-3", "playwright-3.xml", playwrightXml({ third: 7 }));
      put("junit-playwright-google", "playwright-1.xml", "");
      const jobs: Job[] = [
        { name: "typecheck / lint / build / test / safety gates", conclusion: "failure" },
        { name: "db integration (local supabase)", conclusion: "failure" },
        { name: "browser shard 1 (extended)", conclusion: "failure" },
        { name: "browser shard 2 (extended)", conclusion: "cancelled" },
        { name: "browser e2e (local stack)", conclusion: "failure" },
        { name: "google browser e2e (fake google)", conclusion: "success" },
      ];
      writeFileSync(path.join(runDir, "jobs.json"), JSON.stringify({ jobs }));
      const parsed = generator.readRunDir(runDir, "9");
      expect(Object.keys(parsed.artifacts)).toEqual(["junit-playwright-shard-1", "junit-vitest-unit"]);
      expect(Object.keys(parsed.lanes).sort()).toEqual(["browser", "unit"]);
      expect(parsed.lanes.browser.size).toBe(12);
      const why = Object.fromEntries(parsed.refused.map((r) => [r.artifact, r.why]));
      expect(Object.keys(why)).toEqual(["junit-playwright-google", "junit-playwright-shard-2", "junit-playwright-shard-3", "junit-vitest-db"]);
      expect(why["junit-playwright-google"], "an empty report is refused, not thrown").toMatch(/not a JUnit report/);
      expect(why["junit-playwright-shard-2"]).toBe("its job ended cancelled");
      expect(why["junit-playwright-shard-3"]).toBe("no job in the run produced it");
      expect(why["junit-vitest-db"]).toBe("its JUnit records 1 failed tests");
    } finally {
      rmSync(runDir, { recursive: true, force: true });
    }
  });

  it("refuses a reading whose job was cancelled, timed out or missing, or whose JUnit records a failed test", () => {
    for (const conclusion of ["success", "failure"]) expect(generator.refuseReading({ name: "x", conclusion }, { failures: 0 })).toBeNull();
    for (const conclusion of ["cancelled", "timed_out", "skipped", null]) expect(generator.refuseReading({ name: "x", conclusion }, { failures: 0 })).toMatch(/its job ended/);
    expect(generator.refuseReading(null, { failures: 0 })).toBe("no job in the run produced it");
    expect(generator.refuseReading({ name: "x", conclusion: "success" }, { failures: 2 })).toBe("its JUnit records 2 failed tests");
    // A local run directory with no jobs.json is judged on its JUnit alone.
    expect(generator.refuseReading(undefined, { failures: 0 })).toBeNull();
    expect(generator.refuseReading(undefined, { failures: 1 })).not.toBeNull();
  });

  it("replays each browser shard on its own report, as CI judges it", () => {
    const shard = (n: number, extra = 0) =>
      new Map(Array.from({ length: 12 }, (_, i) => [`s${n}.spec.ts › [chromium] t${i}`, 10 + (i === 0 ? extra : 0)] as [string, number]));
    // +35 s on one of shard 2's tests: +29% of that shard, yet only +14.6% of both shards merged.
    const run = (id: string, extra: number): Run => ({
      id,
      lanes: { browser: new Map([...shard(1), ...shard(2, extra)]) },
      artifacts: { "junit-playwright-shard-1": { lane: "browser", units: shard(1) }, "junit-playwright-shard-2": { lane: "browser", units: shard(2, extra) } },
    });
    const rows = generator.replay([run("3", 0), run("2", 0), run("1", 35)], 10);
    const merged = generator.replay([{ id: "3", lanes: run("3", 0).lanes }, { id: "2", lanes: run("2", 0).lanes }, { id: "1", lanes: run("1", 35).lanes }], 10);
    expect(merged.find((r) => r.run === "1")!.verdict, "merged, the slow shard hides").toBe("within-budget");
    expect(rows.map((r) => [r.run, r.artifact, r.verdict])).toEqual([
      ["3", "junit-playwright-shard-1", "within-budget"],
      ["3", "junit-playwright-shard-2", "within-budget"],
      ["2", "junit-playwright-shard-1", "within-budget"],
      ["2", "junit-playwright-shard-2", "within-budget"],
      ["1", "junit-playwright-shard-1", "within-budget"],
      ["1", "junit-playwright-shard-2", "over-budget"],
    ]);
  });

  it("maps each timing artifact to the ci.yml job that ran its tests", () => {
    const ci = readFileSync(".github/workflows/ci.yml", "utf8");
    const names = [...ci.matchAll(/^ {4}name: (.+)$/gm)].map((m) => m[1].replace(/\$\{\{ matrix\.shard \}\}/, "2").replace(/\$\{\{.*?\}\}/g, "extended"));
    const jobs = names.map((name) => ({ name, conclusion: "success" }));
    const want: Record<string, string> = {
      "junit-vitest-unit": "typecheck / lint / build / test / safety gates",
      "junit-vitest-db": "db integration (local supabase)",
      "junit-playwright-shard-2": "browser shard 2 (extended)",
      "junit-playwright-payment": "payment browser e2e (fake stripe)",
      "junit-playwright-mobile": "mobile completion e2e (chromium iphone-profile)",
      "junit-playwright-google": "google browser e2e (fake google)",
      "junit-playwright-storage-photos": "storage photos (not required)",
      "junit-playwright-webkit": "webkit time inputs (HON-62, not required)",
    };
    expect(new Set(Object.keys(want).map((a) => budget.laneForArtifact(a)))).toEqual(new Set(Object.keys(budget.LANES)));
    for (const [artifact, job] of Object.entries(want)) expect(generator.jobForArtifact(artifact, jobs)?.name, artifact).toBe(job);
    expect(generator.jobForArtifact("junit-playwright-shard-3", [{ name: "browser shard 2 (extended)", conclusion: "success" }])).toBeNull();
  });
});
