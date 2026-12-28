import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
// @ts-expect-error - .mjs utilities ship without type declarations
import { createPlan, readShard, replay } from "../../scripts/ci/browser-shard-plan.mjs";

const names = ["a", "b", "c", "d", "e", "f"];
const list = names.map((n) => `[chromium] › ${n}.spec.ts:1:7 › demo`).join("\n") + "\nTotal: 6 tests in 6 files";
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
function report(specs: string, durations: number[]) {
  const suites = [...specs].map((n, i) => `<testsuite hostname="chromium" name="${n}.spec.ts" time="${durations[i]}" tests="1" failures="0" errors="0">
    <testcase name="[chromium] demo" classname="${n}.spec.ts"/>
  </testsuite>`).join("");
  return `<testsuites tests="${specs.length}" failures="0" errors="0">${suites}</testsuites>`;
}
const reports = [report("ab", [6, 5]), report("cd", [4, 3]), report("ef", [2, 1])];

describe("browser timing replay", () => {
  it("freezes one deterministic plan and emits complete disjoint Playwright file lists", () => {
    const plan = createPlan(list, reports);
    expect(createPlan(list, [...reports].reverse())).toBe(plan);
    expect(JSON.parse(plan).workMs).toEqual([7000, 7000, 7000]);
    const files = [1, 2, 3].flatMap((n) => readShard(list, plan, sha(plan), n).trim().split("\n"));
    expect(files.sort()).toEqual(names.map((n) => n + ".spec.ts"));
  });
  it("keeps historical three and six shard cohorts separate", () => {
    const six = names.map(n => report(n, [1]));
    const plan = createPlan(list, six);
    expect(JSON.parse(plan).workMs).toEqual(names.map(() => 1000));
    expect(() => replay(list, plan, sha(plan), reports)).toThrow(/one ordinary/);
    expect(readShard(list, plan, sha(plan), 6)).toBe("f.spec.ts\n");
  });
  it("rejects partial, failed, duplicated or stale timing evidence", () => {
    expect(() => createPlan(list, reports.slice(1))).toThrow(/one ordinary/);
    expect(() => createPlan(list, [reports[0], reports[1], report("e", [1])])).toThrow(/omitted/);
    expect(() => createPlan(list, [reports[0], reports[0], reports[2]])).toThrow(/repeated/);
    expect(() => createPlan(list, reports.map((r) => r.replace('failures="0"', 'failures="1"')))).toThrow(/Failed/);
    expect(() => createPlan(list.replace("demo", "renamed"), reports)).toThrow(/Unexpected/);
    expect(() => createPlan(list.replace("6 tests", "5 tests"), reports)).toThrow(/Incomplete/);
    expect(() => createPlan(list, [report("ab", [NaN, 1]), ...reports.slice(1)])).toThrow(/duration/);
  });
  it("rejects stale discovery, changed plan bytes and invalid coverage even with a matching digest", () => {
    const plan = createPlan(list, reports);
    expect(() => readShard(list, plan + " ", sha(plan), 1)).toThrow(/digest/);
    expect(() => readShard(list.replace("demo", "renamed"), plan, sha(plan), 1)).toThrow(/inventory/);
    expect(() => readShard(list, plan, sha(plan), 0)).toThrow(/Invalid shard/);
    const bad = plan.replace("f.spec.ts", "a.spec.ts");
    expect(() => readShard(list, bad, sha(bad), 1)).toThrow(/repeated/);
  });
  it("shows a slower held-out allocation and rejects replaying the training sample", () => {
    const plan = createPlan(list, reports);
    const fresh = [report("ab", [8, 2]), report("cd", [6, 4]), report("ef", [3, 7])];
    expect(replay(list, plan, sha(plan), fresh)).toEqual({
      originalMs: [10000, 10000, 10000], proposedMs: [15000, 5000, 10000], heaviestDeltaMs: 5000,
    });
    expect(() => replay(list, plan, sha(plan), [...reports].reverse())).toThrow(/Reuse/);
  });
});

describe("frozen browser allocation", () => {
  it("uses just the reviewed snapshot and falls back for a changed tree or width", async () => {
    // @ts-expect-error - .mjs utility ships without type declarations
    const { allocation } = await import("../../scripts/ci/browser-allocation.mjs");
    const { readFileSync } = await import("node:fs");
    const bytes = readFileSync("scripts/ci/browser-plan.json", "utf8");
    const reviewed = "fd9a3fec4798cf904fdb5815e98d40f30994f336346045750766e7224bc137f3";
    expect(allocation(reviewed, 6, bytes)).toBe(sha(bytes));
    expect(allocation(reviewed, 5, bytes)).toBe("native");
    expect(allocation("unknown", 6, bytes)).toBe("native");
    expect(() => allocation(reviewed, 6, bytes + " ")).toThrow(/Unreviewed/);
  });

  it("checks actual discovery against every expected test, including cases in the same file", async () => {
    // @ts-expect-error - .mjs utility ships without type declarations
    const { assertSelection } = await import("../../scripts/ci/browser-shard-plan.mjs");
    const files = "a.spec.ts\nb.spec.ts\nc.spec.ts\n";
    const extra = "[chromium] › a.spec.ts:2:7 › additional\n";
    const full = extra + list.replace("6 tests", "7 tests");
    const subset = list.split("\n").slice(0, 3).join("\n") + "\nTotal: 3 tests in 3 files";
    const correct = extra + subset.replace("3 tests", "4 tests");
    expect(assertSelection(full, files, correct)).toBe(4);
    expect(() => assertSelection(full, files, subset)).toThrow();
    expect(() => assertSelection(full, files, correct.replace("additional", "unexpected"))).toThrow();
    expect(() => assertSelection(full, files, correct.replace("a.spec.ts:2:7", "d.spec.ts:2:7"))).toThrow();
    expect(() => assertSelection(full, files, correct.replace("additional", "demo"))).toThrow(/Duplicate/);
  });
});
