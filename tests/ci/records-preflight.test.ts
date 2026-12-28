import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
const yaml = createRequire(path.resolve("package.json"))("js-yaml") as { load(src: string): unknown };
const ROOT = path.resolve(__dirname, "../..");
type Step = {
  id?: string;
  name?: string;
  if?: string;
  run?: string;
  uses?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
  "continue-on-error"?: unknown;
};
type Job = {
  name?: string;
  needs?: string | string[];
  if?: string;
  env?: Record<string, string>;
  outputs?: Record<string, string>;
  strategy?: unknown;
  "continue-on-error"?: unknown;
  steps: Step[];
};
const jobs = (yaml.load(readFileSync(path.join(ROOT, ".github/workflows/ci.yml"), "utf8")) as { jobs: Record<string, Job> }).jobs;
const pre = jobs["records-preflight"];
const workers = ["validate-checks", "validate-build", "validate-unit"];
const unit = jobs["validate-unit"];
const unitCommand = "npm test -- --shard=${{ matrix.shard }}/${{ strategy.job-total }}";
const SUITES = ["tests/docs/canonical-production-facts.test.ts", "tests/ci/pr-release-receipt.test.ts"];
const HEAVY = ["db-integration", "browser-e2e-shard", "payment-browser-e2e", "mobile-completion-e2e", "google-browser-e2e", "storage-photos", "webkit-hon-62"];
describe("CI-COST-02 records pre-flight", () => {
  it("runs exactly the two record suites, with validate's freshness mode and docs-only skip", () => {
    const run = pre.steps.find((s) => s.run?.includes("vitest"))!;
    expect(run.run).toBe(`npx vitest run ${SUITES.join(" ")}`);
    const test = unit.steps.find((s) => s.run === unitCommand)!;
    expect(run.env).toEqual({ CANONICAL_FRESHNESS: test.env!.CANONICAL_FRESHNESS });
    expect(pre.needs).toBe("changes");
    expect(pre.if).toBe(unit.if);
  });
  it("validate still runs both suites, so the gate adds no assertion of its own", () => {
    const cfg = readFileSync(path.join(ROOT, "vitest.config.ts"), "utf8");
    expect(cfg).toContain('include: ["tests/**/*.test.ts"]');
    expect(cfg).toContain('exclude: ["node_modules/**", ".next/**", "tests/db/**"]');
    for (const f of SUITES) expect(readFileSync(path.join(ROOT, f), "utf8").length, f).toBeGreaterThan(0);
  });
  it("is a no-op on push: every step is pull_request-only, so the heavy lanes still run on production", () => {
    expect(pre.steps.length).toBeGreaterThan(0);
    const early = pre.steps.at(-1)!;
    expect(early.run).toBe("node scripts/verify-feedback.mjs --ci-diagnostics --base HEAD^1");
    expect(early.if).toBe("${{ !cancelled() && github.event_name == 'pull_request' && steps.preflight_deps.outcome == 'success' }}");
    expect(pre.steps.find(s => s.id === "preflight_deps")?.run).toBe("npm ci");
    for (const s of pre.steps.slice(0, -1)) expect(s.if, s.name).toBe("${{ github.event_name == 'pull_request' }}");
  });
  it("every heavy lane waits for pre-flight and validation, with the original browser dependencies", () => {
    for (const j of HEAVY) {
      const producers = ["browser-e2e-shard", "storage-photos"].includes(j) ? ["bundle-browser"] :
        ["payment-browser-e2e", "mobile-completion-e2e"].includes(j) ? ["bundle-payment"] : [];
      expect(jobs[j].needs, j).toEqual(["changes", "records-preflight", "validate", ...producers]);
    }
    expect(jobs["canonical-record"].needs).toBe("changes");
    expect(jobs["browser-e2e"].needs).toEqual(["changes", "browser-e2e-shard", "canonical-record"]);
    for (const j of HEAVY) {
      expect(jobs[j].if!.startsWith(`\${{ ${VALIDATE_GATE} && github.event.pull_request.draft != true && ( `), j).toBe(true);
      expect(jobs[j].if!.split(VALIDATE_GATE)[1], j).not.toMatch(/always\(\)|cancelled\(\)|failure\(\)|success\(\)|\.result/);
    }
  });
});
export const VALIDATE_GATE =
  "!cancelled() && needs.changes.result == 'success' && needs.records-preflight.result == 'success' && (github.event_name != 'pull_request' || needs.validate.result == 'success')";
type GateInput = { cancelled?: boolean; event: string; changes: string; preflight: string; validate: string };
function gate(i: GateInput): boolean {
  const js = VALIDATE_GATE
    .replace("!cancelled()", String(!i.cancelled))
    .replace(/needs\.changes\.result == '(\w+)'/, (_, v) => String(i.changes === v))
    .replace(/needs\.records-preflight\.result == '(\w+)'/, (_, v) => String(i.preflight === v))
    .replace(/needs\.validate\.result == '(\w+)'/, (_, v) => String(i.validate === v))
    .replace(/github\.event_name != '(\w+)'/, (_, v) => String(i.event !== v));
  expect(js, "only booleans and operators remain").toMatch(/^[\s()|&!truefals]*$/);
  return Function(`return (${js})`)() as boolean;
}
describe("CI-COST-03 heavy lanes wait for validate", () => {
  const ok = { changes: "success", preflight: "success", validate: "success" };
  it("pull request: runs only when validate passed", () => {
    expect(gate({ event: "pull_request", ...ok })).toBe(true);
    for (const validate of ["failure", "cancelled", "skipped"]) {
      expect(gate({ event: "pull_request", ...ok, validate }), validate).toBe(false);
    }
  });
  it("production push: runs whatever validate concluded", () => {
    for (const validate of ["success", "failure", "cancelled"]) {
      expect(gate({ event: "push", ...ok, validate }), validate).toBe(true);
    }
  });
  it("a failed or skipped pre-flight, or a failed `changes`, skips the lanes on every event", () => {
    for (const event of ["pull_request", "push"]) {
      for (const bad of ["failure", "skipped", "cancelled"]) {
        expect(gate({ event, ...ok, preflight: bad }), `${event} preflight ${bad}`).toBe(false);
        expect(gate({ event, ...ok, changes: bad }), `${event} changes ${bad}`).toBe(false);
      }
    }
  });
  it("a cancelled run starts nothing", () => {
    expect(gate({ cancelled: true, event: "push", ...ok })).toBe(false);
  });
});

describe("parallel validation", () => {
  it.each(workers)("%s runs independently on every non-docs change with the same toolchain and dummy env", (id) => {
    const job = jobs[id];
    expect(job.needs).toBe("changes");
    expect(job.if).toBe("${{ needs.changes.outputs.docs_only != 'true' }}");
    expect(job.env).toEqual(unit.env);
    expect(job.env).toMatchObject({ STRIPE_ALLOW_LIVE_MODE: "false", NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co" });
    expect(job["continue-on-error"]).toBeUndefined();
    expect(job.steps.every((s) => s["continue-on-error"] === undefined)).toBe(true);
    expect(job.steps.slice(0, 3)).toEqual([
      expect.objectContaining({ uses: expect.stringMatching(/^actions\/checkout@/), with: { "persist-credentials": false, "fetch-depth": 0 } }),
      expect.objectContaining({ uses: expect.stringMatching(/^actions\/setup-node@/), with: { "node-version": "24.22.1", cache: "npm" } }),
      expect.objectContaining({ run: "npm ci" }),
    ]);
    for (const step of job.steps.slice(0, 3)) expect(step.if).toBeUndefined();
  });

  it("keeps the full typecheck, lint and offline build mandatory", () => {
    const checks = jobs["validate-checks"].steps;
    const build = jobs["validate-build"].steps;
    expect(checks[3]).toMatchObject({ run: "npm run typecheck", env: { NODE_OPTIONS: "--max-old-space-size=8192" } });
    expect(checks[4].run).toBe("npm run lint");
    expect(build[3]).toMatchObject({
      run: "npm run build",
      env: { NODE_OPTIONS: "--require ./scripts/block-google-fonts.cjs --max-old-space-size=4096" },
    });
    for (const step of [checks[3], checks[4], build[3]]) expect(step.if).toBeUndefined();
  });

  it("runs all three native shards even after a failure and publishes each test outcome separately", () => {
    expect(unit.strategy).toEqual({ "fail-fast": false, matrix: { shard: [1, 2, 3] } });
    expect(unit.steps.find((s) => s.id === "unit")).toMatchObject({
      run: unitCommand, if: "${{ !cancelled() && steps.deps.outcome == 'success' }}",
    });
    for (const shard of [1, 2, 3]) {
      expect(unit.outputs?.[`shard_${shard}`]).toBe(`\${{ matrix.shard == ${shard} && steps.unit.outcome || '' }}`);
    }
  });

  it("keeps the stable check runnable even after a failure and skips only confirmed docs-only diffs", () => {
    expect(jobs.validate.name).toBe("typecheck / lint / build / test / safety gates");
    expect(jobs.validate.needs).toEqual(["changes", ...workers]);
    expect(jobs.validate.if).toBe("${{ always() && (needs.changes.result != 'success' || needs.changes.outputs.docs_only != 'true') }}");
    expect(jobs.validate["continue-on-error"]).toBeUndefined();
    expect(jobs.validate.steps).toHaveLength(1);
    const step = jobs.validate.steps[0];
    expect(step.if).toBeUndefined();
    expect(step["continue-on-error"]).toBeUndefined();
    expect(step.env).toEqual({
      CHANGES: "${{ needs.changes.result }}",
      CHECKS: "${{ needs.validate-checks.result }}",
      BUILD: "${{ needs.validate-build.result }}",
      UNIT: "${{ needs.validate-unit.result }}",
      SHARD_1: "${{ needs.validate-unit.outputs.shard_1 }}",
      SHARD_2: "${{ needs.validate-unit.outputs.shard_2 }}",
      SHARD_3: "${{ needs.validate-unit.outputs.shard_3 }}",
    });
  });

  it("executes the real gate and rejects each missing, failed, cancelled or skipped result even if the matrix is green", () => {
    const step = jobs.validate.steps[0];
    const green = Object.fromEntries(Object.keys(step.env!).map((key) => [key, "success"]));
    const run = (env: Record<string, string>) => spawnSync("bash", ["-e", "-c", step.run!], { env: { ...env, NODE_ENV: "test" } }).status;
    expect(run(green)).toBe(0);
    for (const key of Object.keys(green)) {
      for (const state of ["", "failure", "cancelled", "skipped"]) {
        expect(run({ ...green, [key]: state }), `${key} = ${state}`).toBe(1);
      }
    }
  });
});
