import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { aggregatorSteps, runAggregatorSteps } from "./helpers/aggregator-steps";

const ROOT = path.resolve(__dirname, "../..");
const CI_PATH = path.join(ROOT, ".github/workflows/ci.yml");
const CI = readFileSync(CI_PATH, "utf8");

const STEPS = aggregatorSteps(CI);
function extractAggregateScript(): string {
  const script = STEPS.map((s) => s.script).join("\n# ---- next step ----\n");
  if (script.length < 500) {
    throw new Error(`extracted aggregate script implausibly short (${script.length} chars)`);
  }
  for (const marker of ["REQUIRED=", "SHARD_RESULT", "browser shard(s) passed"]) {
    if (!script.includes(marker)) {
      throw new Error(`extracted script missing expected marker: ${marker}`);
    }
  }
  return script;
}

const SCRIPT = extractAggregateScript();

type GateEnv = {
  CHANGES_RESULT: string;
  SHARD_RESULT: string;
  BROWSER_RUN: string;
  FULL_MATRIX: string;
  EXTENDED: string;
  SHARDS: string;
};

function runAggregate(over: Partial<GateEnv>): { code: number; out: string } {
  const env: GateEnv = {
    CHANGES_RESULT: "",
    SHARD_RESULT: "",
    BROWSER_RUN: "",
    FULL_MATRIX: "",
    EXTENDED: "",
    SHARDS: "",
    ...over,
  };
  const r = runAggregatorSteps(STEPS, env as unknown as Record<string, string>);
  return { code: r.code, out: r.out };
}

const HEALTHY_EXTENDED: GateEnv = {
  CHANGES_RESULT: "success",
  SHARD_RESULT: "success",
  BROWSER_RUN: "true",
  FULL_MATRIX: "true",
  EXTENDED: "true",
  SHARDS: "[1,2,3,4]",
};

describe("the extracted script is the real one", () => {
  it("comes from the committed workflow and carries the fail-closed guard", () => {
    expect(SCRIPT).toContain("CHANGES_RESULT");
    expect(SCRIPT).toMatch(/if \[ "\$\{CHANGES_RESULT:-\}" != "success" \]/);
    expect(SCRIPT.indexOf("CHANGES_RESULT:-")).toBeLessThan(
      SCRIPT.indexOf('REQUIRED="false"'),
    );
  });

  it("the workflow declares the gate result as step env", () => {
    expect(CI).toMatch(/CHANGES_RESULT: \$\{\{ needs\.changes\.result \}\}/);
  });
});

describe("FAIL CLOSED — a gate that did not succeed can never yield a green required check", () => {
  for (const gate of ["cancelled", "failure", "skipped"]) {
    it(`gate result "${gate}" fails the required check`, () => {
      const r = runAggregate({ CHANGES_RESULT: gate, SHARD_RESULT: "skipped" });
      expect(r.code).not.toBe(0);
      expect(r.out).toContain("changed-path detection did not succeed");
      expect(r.out).toContain(gate);
      expect(r.out).not.toContain("satisfied");
    });
  }

  it("an EMPTY gate result (job never materialised) fails the required check", () => {
    const r = runAggregate({ CHANGES_RESULT: "", SHARD_RESULT: "skipped" });
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("changed-path detection did not succeed");
    expect(r.out).not.toContain("satisfied");
  });

  it("a dead gate fails EVEN WHEN the shard job also reports success", () => {
    const r = runAggregate({
      ...HEALTHY_EXTENDED,
      CHANGES_RESULT: "cancelled",
    });
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("changed-path detection did not succeed");
  });

  it("the exact PR #518 shape — dead gate, empty outputs, skipped shards — fails", () => {
    const r = runAggregate({
      CHANGES_RESULT: "cancelled",
      SHARD_RESULT: "skipped",
      BROWSER_RUN: "",
      FULL_MATRIX: "",
      EXTENDED: "",
      SHARDS: "",
    });
    expect(r.code).toBe(1);
  });
});

describe("gate SUCCESS behaviour is unchanged", () => {
  it("no coverage required + shards skipped → satisfied", () => {
    const r = runAggregate({
      CHANGES_RESULT: "success",
      SHARD_RESULT: "skipped",
      BROWSER_RUN: "false",
      FULL_MATRIX: "false",
      EXTENDED: "false",
      SHARDS: "[1]",
    });
    expect(r.code).toBe(0);
    expect(r.out).toContain("no browser coverage required for this diff");
  });

  it("coverage required + shards succeeded → passes", () => {
    const r = runAggregate({
      CHANGES_RESULT: "success",
      SHARD_RESULT: "success",
      BROWSER_RUN: "true",
      FULL_MATRIX: "false",
      EXTENDED: "false",
      SHARDS: "[1]",
    });
    expect(r.code).toBe(0);
    expect(r.out).toContain("browser shard(s) passed");
  });

  for (const shard of ["skipped", "cancelled", "failure"]) {
    it(`coverage required + shards "${shard}" → fails`, () => {
      const r = runAggregate({
        CHANGES_RESULT: "success",
        SHARD_RESULT: shard,
        BROWSER_RUN: "true",
        FULL_MATRIX: "false",
        EXTENDED: "false",
        SHARDS: "[1]",
      });
      expect(r.code).not.toBe(0);
      expect(r.out).not.toContain("changed-path detection did not succeed");
    });
  }

  it("coverage required + shard result MISSING → fails", () => {
    const r = runAggregate({
      CHANGES_RESULT: "success",
      SHARD_RESULT: "",
      BROWSER_RUN: "true",
      FULL_MATRIX: "false",
      EXTENDED: "false",
      SHARDS: "[1]",
    });
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("MISSING");
  });

  it("no coverage required + shard result MISSING → satisfied", () => {
    const r = runAggregate({
      CHANGES_RESULT: "success",
      SHARD_RESULT: "",
      BROWSER_RUN: "false",
      FULL_MATRIX: "false",
      EXTENDED: "false",
      SHARDS: "[1]",
    });
    expect(r.code).toBe(0);
  });

  it("extended coverage must declare exactly four shards", () => {
    expect(runAggregate(HEALTHY_EXTENDED).code).toBe(0);
    const short = runAggregate({ ...HEALTHY_EXTENDED, SHARDS: "[1]" });
    expect(short.code).not.toBe(0);
    expect(short.out).toContain("exactly 4 shards");
  });

  it("reproduces the healthy attempt-2 verdict of run 31123533948", () => {
    const r = runAggregate(HEALTHY_EXTENDED);
    expect(r.code).toBe(0);
    expect(r.out).toContain("gate result      : success");
    expect(r.out).toContain("browser required : true");
    expect(r.out).toContain("expected shards  : 4");
    expect(r.out).toContain("all 4 browser shard(s) passed");
  });
});
