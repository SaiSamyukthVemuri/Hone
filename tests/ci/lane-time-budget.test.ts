import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
// @ts-expect-error - .mjs utilities ship without type declarations
import * as untypedBudget from "../../scripts/ci/lane-time-budget.mjs";
// @ts-expect-error - .mjs utilities ship without type declarations
import * as untypedGenerator from "../../scripts/ci/lane-time-budget-baseline.mjs";

type Lane = { artifact: RegExp; minDeltaSeconds: number; unitMinDeltaSeconds: number | null; selectsPerPr: boolean };
type Result = {
  verdict: "within-budget" | "over-budget" | "no-comparable-time" | "unmatched" | "invalid";
  ratio: number | null;
  factor: number;
  measuredFactor: number | null;
  excessSeconds: number;
  matched: number;
  unbaselined: Array<{ key: string; cur: number }>;
  overUnits: Array<{ key: string; cur: number; base: number; excess: number }>;
};
const budget = untypedBudget as {
  POLICY: { threshold: number; floorSeconds: number; minFactorKeys: number; factorBand: [number, number] };
  LANES: Record<string, Lane>;
  BASELINE_PATH: string;
  laneForArtifact(name: string): string | null;
  parseJUnit(xml: string, source?: string): { units: Map<string, number>; testcases: number; skipped: number };
  compareLane(baseline: Record<string, number>, current: Map<string, number>, lane: Omit<Lane, "artifact">): Result;
  main(argv: string[], io: { log: (s: string) => void; error: (s: string) => void; summaryFile?: string }): number;
};
const generator = untypedGenerator as {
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

const LANE = { minDeltaSeconds: 30, unitMinDeltaSeconds: null, selectsPerPr: false };
const forty = () => Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`tests/f${String(i).padStart(2, "0")}.test.ts`, 10]));
/** Adds `fraction` of the lane total to the first `count` units only: a localized slowdown, which the runner factor cannot absorb. */
function localized(base: Record<string, number>, fraction: number, count = 4) {
  const total = Object.values(base).reduce((a, b) => a + b, 0);
  const keys = Object.keys(base);
  return new Map(keys.map((k, i) => [k, base[k] + (i < count ? (fraction * total) / count : 0)]));
}
const scaled = (base: Record<string, number>, f: number) => new Map(Object.entries(base).map(([k, s]) => [k, s * f]));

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

  it("a runner 1.36x slower on every file passes; one file 1.5x slower with the rest unchanged fails (PR #2095 run 47858456760)", () => {
    const unit = budget.LANES.unit;
    const files = { ...forty(), "tests/big.test.ts": 20 };
    expect(budget.compareLane(files, scaled(files, 1.36), unit)).toMatchObject({ verdict: "within-budget", overUnits: [] });
    const oneFile = new Map(Object.entries(files).map(([k, s]) => [k, k === "tests/big.test.ts" ? s * 1.5 : s]));
    const r = budget.compareLane(files, oneFile, unit);
    expect(r.ratio! - 1).toBeLessThan(budget.POLICY.threshold);
    expect(r.verdict).toBe("over-budget");
    expect(r.overUnits.map((u) => u.key)).toEqual(["tests/big.test.ts"]);
    const onSlowRunner = new Map([...scaled(files, 1.36)].map(([k, s]) => [k, k === "tests/big.test.ts" ? s * 1.5 : s]));
    expect(budget.compareLane(files, onSlowRunner, unit).overUnits.map((u) => u.key)).toEqual(["tests/big.test.ts"]);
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
    const at = (fraction: number) => vitestXml(Object.fromEntries(localized(fives, fraction, 16)));
    const red = run("unit", { "vitest-unit.xml": at(0.21) }, fives);
    expect(red.code).toBe(1);
    expect(red.out).toMatch(/OVER-BUDGET/);
    expect(red.out).not.toMatch(/files over/);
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
});
