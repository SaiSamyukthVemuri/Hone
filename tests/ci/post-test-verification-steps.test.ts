import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
const ROOT = path.resolve(__dirname, "../..");
const CI_PATH = path.join(ROOT, ".github/workflows/ci.yml");
const CI_BODY = readFileSync(CI_PATH, "utf8");
const NIGHTLY_BODY = readFileSync(path.join(ROOT, ".github/workflows/nightly.yml"), "utf8");
const nodeRequire = createRequire(path.resolve("package.json"));
const yaml = nodeRequire("js-yaml") as { load(src: string): unknown };
type Step = {
  name?: string;
  id?: string;
  run?: string;
  uses?: string;
  if?: string;
  with?: Record<string, unknown>;
};
type Job = { steps?: Step[] };
function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function jobs(body: string): Array<[string, Job]> {
  const doc = yaml.load(body);
  if (!isRecord(doc) || !isRecord(doc.jobs)) return [];
  return Object.entries(doc.jobs).map(([id, j]) => [id, (j ?? {}) as Job]);
}
function isTestStep(s: Step): boolean {
  const run = s.run ?? "";
  return (
    /\bnpm test\b/.test(run) ||
    /\bnpm run test\b/.test(run) ||
    /\bnpm run test:/.test(run) ||
    /\bvitest\b/.test(run) ||
    /\bplaywright test\b/.test(run)
  );
}
function isVerificationStep(s: Step): boolean {
  const run = s.run ?? "";
  if (!run) return false;
  return (
    /\bnpm run (check|verify)/.test(run) ||
    /\bnpm run lint\b/.test(run) ||
    /--check\b/.test(run)
  );
}
function requiresSuccess(normalized: string): boolean {
  return /(?:^|[^!A-Za-z0-9_])success\(\)/.test(normalized);
}
function guardConjuncts(cond: string | undefined): string[] | null {
  if (!cond) return null;
  let expression = cond.trim();
  if (expression.startsWith("${{")) {
    if (!expression.endsWith("}}")) return null;
    expression = expression.slice(3, -2).trim();
  }
  const atoms: string[] = [];
  for (const raw of expression.split("&&")) {
    const atom = raw.trim();
    if (/^(?:!cancelled|always|!?success|!?failure)\(\)$/.test(atom)) {
      atoms.push(atom);
      continue;
    }
    const step = atom.match(
      /^steps\.([A-Za-z0-9_-]+)\.(outcome|conclusion)\s*==\s*(['"])(success|failure|cancelled|skipped)\3$/,
    );
    if (!step) return null;
    atoms.push(`steps.${step[1]}.${step[2]}=='${step[4]}'`);
  }
  return atoms;
}
function survivesFailure(cond: string | undefined): boolean {
  const atoms = guardConjuncts(cond);
  if (!atoms?.some((a) => a === "!cancelled()" || a === "always()")) return false;
  return !atoms.some((a) =>
    requiresSuccess(a) || ["!failure()", "failure()", "!success()"].includes(a),
  );
}
function requiresStepSuccess(cond: string | undefined, id: string): boolean {
  const atoms = guardConjuncts(cond) ?? [];
  const comparisons = atoms.filter((a) => a.startsWith(`steps.${id}.`));
  return comparisons.length > 0 && comparisons.every((a) =>
    a === `steps.${id}.outcome=='success'` || a === `steps.${id}.conclusion=='success'`,
  );
}
function referencedStepIds(cond: string | undefined): string[] {
  if (!cond) return [];
  return [...cond.matchAll(/steps\.([A-Za-z0-9_-]+)\./g)].map((m) => m[1]!);
}
function isEarlierDeclaredStep(job: Job, guarded: Step, id: string): boolean {
  const steps = job.steps ?? [];
  const targets = steps.filter((s) => s.id === id);
  const guardedIndex = steps.indexOf(guarded);
  return targets.length === 1 && guardedIndex >= 0 &&
    steps.indexOf(targets[0]!) < guardedIndex;
}
function gatesOnATestStep(job: Job, cond: string | undefined): boolean {
  const ids = referencedStepIds(cond);
  if (ids.length === 0) return false;
  const steps = job.steps ?? [];
  return ids.some((id) => {
    const target = steps.find((s) => s.id === id);
    return target ? isTestStep(target) : false;
  });
}
function postVerificationTestSteps(body: string): Array<{
  job: string;
  step: string;
  guarded: boolean;
}> {
  const out: Array<{ job: string; step: string; guarded: boolean }> = [];
  for (const [id, job] of jobs(body)) {
    const steps = job.steps ?? [];
    const firstVerification = steps.findIndex(isVerificationStep);
    if (firstVerification < 0) continue;
    for (const s of steps.slice(firstVerification + 1)) {
      if (!isTestStep(s)) continue;
      out.push({
        job: id,
        step: s.name ?? "(unnamed)",
        guarded: survivesFailure(s.if),
      });
    }
  }
  return out;
}
function gatesOnAVerificationStep(job: Job, cond: string | undefined): boolean {
  const steps = job.steps ?? [];
  return referencedStepIds(cond).some((id) => {
    const target = steps.find((s) => s.id === id);
    return target ? isVerificationStep(target) : false;
  });
}
function postTestVerificationSteps(body: string): Array<{
  job: string;
  step: string;
  guarded: boolean;
}> {
  const out: Array<{ job: string; step: string; guarded: boolean }> = [];
  for (const [id, job] of jobs(body)) {
    const steps = job.steps ?? [];
    const firstTest = steps.findIndex(isTestStep);
    if (firstTest < 0) continue;
    for (const s of steps.slice(firstTest + 1)) {
      if (!isVerificationStep(s)) continue;
      out.push({
        job: id,
        step: s.name ?? "(unnamed)",
        guarded: survivesFailure(s.if),
      });
    }
  }
  return out;
}
describe("the instrument works at all", () => {
  it("the YAML parser is present and functioning", () => {
    expect(typeof yaml.load).toBe("function");
    expect(jobs(CI_BODY).length).toBeGreaterThan(5);
  });
  it("finds the post-test verification steps it claims to police", () => {
    const found = postTestVerificationSteps(CI_BODY);
    expect(found.length).toBeGreaterThanOrEqual(4);
  });
  it("CONTROL: an UNGUARDED post-test check is detected", () => {
    const synthetic = [
      "name: synthetic",
      "on: push",
      "jobs:",
      "  demo:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - name: Unit tests",
      "        run: npm run test",
      "      - name: Some later gate",
      "        run: npm run check:something",
      "",
    ].join("\n");
    const found = postTestVerificationSteps(synthetic);
    expect(found).toEqual([
      { job: "demo", step: "Some later gate", guarded: false },
    ]);
  });
  it("CONTROL: `npm test` counts as the test step, not just `npm run test`", () => {
    const npmTest = [
      "name: synthetic",
      "on: push",
      "jobs:",
      "  demo:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - name: Unit tests",
      "        run: npm test",
      "      - name: Later gate",
      "        run: npm run check:something",
      "",
    ].join("\n");
    expect(postTestVerificationSteps(npmTest)).toEqual([
      { job: "demo", step: "Later gate", guarded: false },
    ]);
  });
  it("CONTROL: the same step WITH the condition reads as guarded", () => {
    const guarded = [
      "name: synthetic",
      "on: push",
      "jobs:",
      "  demo:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - name: Unit tests",
      "        run: npm run test",
      "      - name: Some later gate",
      "        if: ${{ !cancelled() }}",
      "        run: npm run check:something",
      "",
    ].join("\n");
    expect(postTestVerificationSteps(guarded)).toEqual([
      { job: "demo", step: "Some later gate", guarded: true },
    ]);
  });
});
describe("ci.yml: no verification step is hidden behind an earlier failure", () => {
  it("standalone checks require checkout and npm checks also require Node setup", () => {
    const steps = jobs(CI_BODY).find(([id]) => id === "validate")?.[1].steps ?? [];
    for (const [command, needsNode] of [
      ["git diff --check HEAD", false],
      ["npm run check:stripe-gates", true],
      ["npm run check:migration-extensions", true],
    ] as const) {
      const step = steps.find((s) => s.run === command);
      expect(step, command).toBeTruthy();
      const required = needsNode ? ["checkout", "node_setup"] : ["checkout"];
      expect(referencedStepIds(step?.if), command).toEqual(required);
      for (const id of required) {
        expect(requiresStepSuccess(step?.if, id), `${command}: ${id}`).toBe(true);
        const prerequisite = steps.find((s) => s.id === id);
        expect(prerequisite?.uses, id).toMatch(
          id === "checkout" ? /^actions\/checkout@/ : /^actions\/setup-node@/,
        );
        expect(steps.indexOf(prerequisite!)).toBeLessThan(steps.indexOf(step!));
      }
    }
  });
  it("CONTROL: failure-only status atoms must not hide checks on success", () => {
    for (const condition of [
      "${{ !cancelled() && failure() }}",
      "${{ always() && failure() }}",
      "${{ !cancelled() && !success() }}",
      "${{ always() && !success() }}",
    ]) {
      expect(survivesFailure(condition), condition).toBe(false);
    }
  });
  it("CONTROL: positive cancelled() is outside the routine-check grammar", () => {
    for (const condition of [
      "${{ always() && cancelled() }}",
      "${{ !cancelled() && cancelled() }}",
    ]) {
      expect(guardConjuncts(condition), condition).toBeNull();
      expect(survivesFailure(condition), condition).toBe(false);
    }
  });
  it("standalone verification checks do not depend on npm ci", () => {
    const steps = jobs(CI_BODY).find(([id]) => id === "validate")?.[1].steps ?? [];
    for (const command of [
      "git diff --check HEAD",
      "npm run check:stripe-gates",
      "npm run check:migration-extensions",
    ]) {
      const step = steps.find((s) => s.run === command);
      expect(step, `standalone check must exist: ${command}`).toBeTruthy();
      expect(survivesFailure(step?.if), command).toBe(true);
      expect(referencedStepIds(step?.if), `${command} needs no installed modules`).not.toContain("deps");
    }
  });
  it("dependency-needed tests retain their actual prerequisite gates", () => {
    for (const [jobId, command, prerequisite, prerequisiteCommand] of [
      ["validate", "npm test", "deps", "npm ci"],
      ["db-integration", "npm run test:db", "db_chain", "db reset --local"],
    ]) {
      const steps = jobs(CI_BODY).find(([id]) => id === jobId)?.[1].steps ?? [];
      const step = steps.find((s) => s.run === command);
      expect(step, `${jobId}: ${command} must exist`).toBeTruthy();
      expect(requiresStepSuccess(step?.if, prerequisite), command).toBe(true);
      expect(steps.find((s) => s.id === prerequisite)?.run).toContain(prerequisiteCommand);
    }
  });
  it("CONTROL: negating failure() hides a check after an earlier failure", () => {
    expect(survivesFailure("${{ !cancelled() && !failure() }}")).toBe(false);
    expect(survivesFailure("${{ always() && !failure() }}")).toBe(false);
  });
  it("CONTROL: prerequisite success cannot be an OR alternative", () => {
    for (const cond of [
      "${{ !cancelled() && (steps.db_chain.outcome == 'success' || failure()) }}",
      "${{ steps.db_chain.outcome == 'success' || always() }}",
      "${{ !cancelled() && !steps.db_chain.outcome == 'success' }}",
    ]) {
      expect(requiresStepSuccess(cond, "db_chain"), cond).toBe(false);
    }
    expect(requiresStepSuccess("${{ always() && steps.db_chain.outcome == 'success' }}", "db_chain")).toBe(true);
    expect(requiresStepSuccess('${{ !cancelled() && steps.db_chain.conclusion == "success" }}', "db_chain")).toBe(true);
    expect(requiresStepSuccess("${{ !cancelled() && steps.db_chain.outcome == 'suc cess' }}", "db_chain")).toBe(false);
  });
  it("EVERY post-test verification step carries a condition that survives failure", () => {
    const unguarded = postTestVerificationSteps(CI_BODY)
      .filter((s) => !s.guarded)
      .map((s) => `${s.job}: ${s.step}`);
    expect(unguarded).toEqual([]);
  });
  it("the drift check in particular is guarded, since it is the step that was unreachable", () => {
    const dbJob = jobs(CI_BODY).find(([id]) => id === "db-integration");
    expect(dbJob, "the db-integration job must exist").toBeTruthy();
    const steps = dbJob?.[1].steps ?? [];
    const drift = steps.find((s) => (s.run ?? "").includes("npm run check:db-types"));
    expect(drift, "the generated-types drift step must exist").toBeTruthy();
    expect(survivesFailure(drift?.if)).toBe(true);
    const testIdx = steps.findIndex(isTestStep);
    const driftIdx = steps.findIndex((s) => (s.run ?? "").includes("npm run check:db-types"));
    expect(testIdx).toBeGreaterThanOrEqual(0);
    expect(driftIdx).toBeGreaterThan(testIdx);
  });
  it("no post-test check is gated on a TEST step's success", () => {
    const offenders: string[] = [];
    for (const [id, job] of jobs(CI_BODY)) {
      const steps = job.steps ?? [];
      const firstTest = steps.findIndex(isTestStep);
      if (firstTest < 0) continue;
      for (const s of steps.slice(firstTest + 1)) {
        if (!isVerificationStep(s)) continue;
        if (gatesOnATestStep(job, s.if)) offenders.push(`${id}: ${s.name}`);
      }
    }
    expect(offenders).toEqual([]);
  });
  it("the drift check requires the migration chain to have applied", () => {
    const dbJob = jobs(CI_BODY).find(([id]) => id === "db-integration")?.[1];
    const steps = dbJob?.steps ?? [];
    const drift = steps.find((s) => (s.run ?? "").includes("npm run check:db-types"));
    const ids = referencedStepIds(drift?.if);
    expect(ids.length, "the drift check must name a prerequisite step").toBeGreaterThan(0);
    const prereqs = ids.map((id) => steps.find((s) => s.id === id));
    expect(prereqs.every(Boolean), `unknown step id in: ${drift?.if}`).toBe(true);
    expect(
      prereqs.some((s) => /db reset --local/.test(s?.run ?? "")),
      "the gate must be the migration-chain step",
    ).toBe(true);
    for (const id of ids) {
      expect(
        requiresStepSuccess(drift?.if, id),
        `steps.${id} must be required to have SUCCEEDED, not merely mentioned: ${drift?.if}`,
      ).toBe(true);
    }
    for (const s of prereqs) {
      expect(isTestStep(s!)).toBe(false);
      expect(isVerificationStep(s!)).toBe(false);
    }
  });
  it("CONTROL: a bare !cancelled() on the drift check is NOT sufficient", () => {
    const bare = [
      "name: synthetic",
      "on: push",
      "jobs:",
      "  db-integration:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - name: Apply full migration chain from scratch",
      "        id: db_chain",
      "        run: supabase db reset --local",
      "      - name: DB/RLS integration tests",
      "        run: npm run test:db",
      "      - name: Generated types drift check",
      "        if: ${{ !cancelled() }}",
      "        run: npm run check:db-types",
      "",
    ].join("\n");
    const steps = jobs(bare).find(([id]) => id === "db-integration")?.[1].steps ?? [];
    const drift = steps.find((s) => (s.run ?? "").includes("check:db-types"));
    expect(survivesFailure(drift?.if)).toBe(true);
    expect(referencedStepIds(drift?.if)).toEqual([]);
  });
  it("MIRROR: no TEST is hidden behind a verification's failure", () => {
    const found = postVerificationTestSteps(CI_BODY);
    expect(found.length, "the mirror sweep must find the test steps it polices").toBeGreaterThanOrEqual(2);
    expect(found.filter((s) => !s.guarded).map((s) => `${s.job}: ${s.step}`)).toEqual([]);
  });
  it("MIRROR: and no test is gated on a verification's success either", () => {
    const offenders: string[] = [];
    for (const [id, job] of jobs(CI_BODY)) {
      const steps = job.steps ?? [];
      const firstVerification = steps.findIndex(isVerificationStep);
      if (firstVerification < 0) continue;
      for (const s of steps.slice(firstVerification + 1)) {
        if (!isTestStep(s)) continue;
        if (gatesOnAVerificationStep(job, s.if)) offenders.push(`${id}: ${s.name}`);
      }
    }
    expect(offenders).toEqual([]);
  });
  it("CONTROL: an unguarded test after a verification IS detected", () => {
    const synthetic = [
      "name: synthetic",
      "on: push",
      "jobs:",
      "  demo:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - name: Some proof",
      "        run: npm run check:fresh-managed",
      "      - name: DB tests",
      "        run: npm run test:db",
      "",
    ].join("\n");
    expect(postVerificationTestSteps(synthetic)).toEqual([
      { job: "demo", step: "DB tests", guarded: false },
    ]);
  });
  it("CONTROL: a test gated on the preceding CHECK is caught as an offender", () => {
    const sneaky = [
      "name: synthetic",
      "on: push",
      "jobs:",
      "  demo:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - name: Some proof",
      "        id: proof",
      "        run: npm run check:fresh-managed",
      "      - name: DB tests",
      "        if: ${{ !cancelled() && steps.proof.outcome == 'success' }}",
      "        run: npm run test:db",
      "",
    ].join("\n");
    const job = jobs(sneaky).find(([id]) => id === "demo")![1];
    const dbTests = (job.steps ?? []).find((s) => s.name === "DB tests");
    expect(survivesFailure(dbTests?.if), "it looks guarded...").toBe(true);
    expect(gatesOnAVerificationStep(job, dbTests?.if), "...but it is not").toBe(true);
  });
  it("CONTROL: prerequisite references resolve to one earlier declaration in their own job", () => {
    const job = jobs(CI_BODY).find(([id]) => id === "validate")![1];
    const steps = job.steps!;
    const unit = steps.find((s) => s.run === "npm test")!;
    expect(unit).toBeTruthy();
    expect(isEarlierDeclaredStep(job, unit, "deps")).toBe(true);
    expect(isEarlierDeclaredStep(job, unit, "dep")).toBe(false);
    expect(isEarlierDeclaredStep(job, unit, "db_chain")).toBe(false);
    const identifiedUnit = { ...unit, id: "unit" };
    const selfJob = { steps: steps.map((s) => s === unit ? identifiedUnit : s) };
    expect(isEarlierDeclaredStep(selfJob, identifiedUnit, "unit")).toBe(false);
    const deps = steps.find((s) => s.id === "deps")!;
    const reordered = { steps: [...steps.filter((s) => s !== deps), deps] };
    expect(isEarlierDeclaredStep(reordered, unit, "deps")).toBe(false);
    const duplicate = { steps: [...steps, { ...deps }] };
    expect(isEarlierDeclaredStep(duplicate, unit, "deps")).toBe(false);
  });
  it("CONTROL: a success atom cannot hide contradictory or non-success comparisons", () => {
    for (const property of ["outcome", "conclusion"]) {
      for (const state of ["failure", "cancelled", "skipped"]) {
        const cond = "${{ !cancelled() && steps.db_chain.outcome == 'success' && " +
          `steps.db_chain.${property} == '${state}' }}`;
        expect(requiresStepSuccess(cond, "db_chain"), cond).toBe(false);
      }
    }
    expect(requiresStepSuccess("${{ !cancelled() && steps.db_chain.outcome == 'success' && steps.db_chain.conclusion == 'success' }}", "db_chain")).toBe(true);
  });
  it("EVERY gated step requires its prerequisite to have SUCCEEDED", () => {
    const offenders: string[] = [];
    for (const [jobId, job] of jobs(CI_BODY)) {
      const steps = job.steps ?? [];
      const firstTest = steps.findIndex(isTestStep);
      for (const s of steps) {
        const isPostTestCheck =
          firstTest >= 0 && steps.indexOf(s) > firstTest && isVerificationStep(s);
        const isGatedTest = isTestStep(s) && s.if;
        if (!isPostTestCheck && !isGatedTest) continue;
        for (const id of referencedStepIds(s.if)) {
          if (!isEarlierDeclaredStep(job, s, id) || !requiresStepSuccess(s.if, id)) {
            offenders.push(`${jobId}: ${s.name} -> steps.${id}`);
          }
        }
      }
    }
    expect(offenders).toEqual([]);
  });
  it("CONTROL: `success() && !cancelled()` is NOT guarded", () => {
    expect(survivesFailure("${{ success() && !cancelled() }}")).toBe(false);
    expect(survivesFailure("${{ !cancelled() && success() }}")).toBe(false);
    expect(survivesFailure("${{ !cancelled() }}")).toBe(true);
    expect(survivesFailure("${{ always() }}")).toBe(true);
    expect(survivesFailure("${{ !cancelled() && steps.db_chain.outcome == 'success' }}")).toBe(true);
    expect(requiresSuccess("!cancelled()&&steps.db_chain.outcome=='success'")).toBe(false);
    expect(requiresSuccess("success()&&!cancelled()")).toBe(true);
  });
  it("CONTROL: an INVERTED prerequisite is rejected", () => {
    const inverted = "${{ !cancelled() && steps.db_chain.outcome == 'failure' }}";
    expect(survivesFailure(inverted), "it does survive a test failure...").toBe(true);
    expect(referencedStepIds(inverted), "...and it does name the step...").toEqual(["db_chain"]);
    expect(requiresStepSuccess(inverted, "db_chain"), "...but it is still rejected").toBe(false);
    expect(
      requiresStepSuccess("${{ !cancelled() && steps.db_chain.outcome == 'success' }}", "db_chain"),
    ).toBe(true);
  });
  it("only the browser matrix retains retry diagnostics after a completed successful job", () => {
    const conds: string[] = [];
    let matrixUploads = 0;
    let egressUploads = 0;
    let proofUploads = 0;
    const timingUploads: Record<string, string> = {};
    let diagnostics = 0;
    let cleanups = 0;
    for (const [jobId, job] of jobs(CI_BODY)) {
      for (const s of job.steps ?? []) {
        const n = (s.name ?? "").toLowerCase();
        if (n.includes("upload")) {
          expect(typeof s.if, `${jobId}: ${s.name} needs an explicit retention condition`).toBe("string");
          if (jobId === "browser-e2e-shard" && s.with?.name === "playwright-traces-shard-${{ matrix.shard }}") {
            matrixUploads++;
            expect(s.if).toBe("${{ !cancelled() }}");
            expect(survivesFailure(s.if)).toBe(true);
            expect(s.uses).toBe("actions/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a");
            expect(s.with).toEqual({ name: "playwright-traces-shard-${{ matrix.shard }}", path: "test-results/", "retention-days": 7 });
          } else if (jobId === "browser-e2e-shard" && s.with?.name === "sentry-egress-shard-${{ matrix.shard }}") {
            egressUploads++;
            expect(s.if).toBe("${{ !cancelled() }}");
            expect(s.uses).toBe("actions/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a");
            expect(s.with).toEqual({
              name: "sentry-egress-shard-${{ matrix.shard }}", path: "/tmp/hone-e2e-sentry-egress/*.jsonl",
              "if-no-files-found": "ignore", "retention-days": 7,
            });
          } else if (jobId === "postmerge-proof") {
            proofUploads++;
            expect(s.if).toBe("always()");
            expect(s.uses).toBe("actions/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a");
            expect(s.with).toEqual({ name: "postmerge-proof", path: "postmerge-proof.json", "retention-days": 30, "if-no-files-found": "warn" });
            expect((s as { env?: unknown }).env).toBeUndefined();
          } else if (n === "upload test timing report (junit)") {
            expect(s.if, `${jobId}: ${s.name}`).toBe("always()");
            expect(s.uses).toBe("actions/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a");
            expect(Object.keys(s.with ?? {}).sort()).toEqual(["if-no-files-found", "name", "path", "retention-days"]);
            expect(s.with).toMatchObject({ path: "junit-results/", "if-no-files-found": "ignore", "retention-days": 14 });
            expect((s as { env?: unknown }).env, `${jobId}: the timing upload takes no env`).toBeUndefined();
            timingUploads[jobId] = String(s.with!.name);
          } else {
            conds.push(s.if!.replace(/\s+/g, ""));
          }
        }
        if (n === "timing diagnostics" || n.startsWith("clean run-scoped fake ledger")) {
          expect(s.if, `${jobId}: ${s.name}`).toBe("always()");
          if (n === "timing diagnostics") diagnostics++;
          else cleanups++;
        }
      }
    }
    expect(matrixUploads).toBe(1);
    expect(egressUploads).toBe(1);
    expect(proofUploads).toBe(1);
    expect(timingUploads).toEqual({
      validate: "junit-vitest-unit",
      "db-integration": "junit-vitest-db",
      "browser-e2e-shard": "junit-playwright-shard-${{ matrix.shard }}",
      "payment-browser-e2e": "junit-playwright-payment",
      "mobile-completion-e2e": "junit-playwright-mobile",
      "google-browser-e2e": "junit-playwright-google",
      "storage-photos": "junit-playwright-storage-photos",
      "webkit-hon-62": "junit-playwright-webkit",
    });
    expect(conds.length).toBeGreaterThan(0);
    for (const c of conds) expect(c).toContain("failure()");
    expect(diagnostics).toBeGreaterThan(0);
    expect(cleanups).toBeGreaterThanOrEqual(3);
  });
});
describe("the JUnit timing reports", () => {
  it("every CI Playwright config writes JUnit beside list and html, and Vitest writes JUnit only when CI is set", () => {
    for (const f of ["playwright.config.ts", "playwright.google.config.ts", "playwright.mobile.config.ts", "playwright.payment.config.ts"]) {
      const src = readFileSync(path.join(ROOT, f), "utf8");
      expect(src, f).toMatch(/process\.env\.CI \? \[\["list"\], \["html", \{ open: "never" \}\], \["junit", \{ outputFile: `junit-results\/playwright-\$\{process\.pid\}\.xml`, includeProjectInTestName: true \}\]\] : "list"/);
    }
    for (const f of ["vitest.config.ts", "vitest.db.config.ts"]) {
      const src = readFileSync(path.join(ROOT, f), "utf8");
      expect(src, f).toMatch(/reporters: process\.env\.CI \? \["default", "junit"\] : "default"/);
      expect(src, f).toMatch(/outputFile: \{ junit: "junit-results\/vitest-(unit|db)\.xml" \}/);
    }
    expect(readFileSync(path.join(ROOT, ".gitignore"), "utf8")).toContain("/junit-results/");
  });
  function reporterOverridesWithoutJunit(body: string): string[] {
    const bad: string[] = [];
    for (const [jobId, job] of jobs(body)) {
      for (const st of job.steps ?? []) {
        const run = String(st.run ?? "");
        for (const m of run.matchAll(/--reporter[= ]([A-Za-z0-9,_-]+)/g)) {
          const list = m[1].split(",");
          const env = (st as { env?: Record<string, string> }).env ?? {};
          if (!list.includes("junit")) bad.push(`${jobId}: ${st.name}: --reporter=${m[1]} has no junit`);
          else if (!/^junit-results\//.test(String(env.PLAYWRIGHT_JUNIT_OUTPUT_FILE ?? ""))) bad.push(`${jobId}: ${st.name}: junit has no PLAYWRIGHT_JUNIT_OUTPUT_FILE under junit-results/`);
        }
      }
    }
    return bad;
  }
  it("every --reporter override in ci.yml includes junit and writes it under junit-results/", () => {
    expect(reporterOverridesWithoutJunit(CI_BODY)).toEqual([]);
    expect(CI_BODY, "non-vacuity: the 3G invocation still names a reporter").toMatch(/--reporter=list,json,junit/);
  });
  it("CONTROL: an override without junit, or junit without an output file, is rejected", () => {
    const wf = (run: string, env = "") => `jobs:\n  j:\n    runs-on: ubuntu-latest\n    steps:\n      - name: s\n        run: ${run}\n${env}`;
    expect(reporterOverridesWithoutJunit(wf("npx playwright test --reporter=list,json"))).toHaveLength(1);
    expect(reporterOverridesWithoutJunit(wf("npx playwright test --reporter=list,junit"))).toHaveLength(1);
    expect(reporterOverridesWithoutJunit(wf("npx playwright test --reporter=list,junit", "        env:\n          PLAYWRIGHT_JUNIT_OUTPUT_FILE: junit-results/x.xml\n"))).toEqual([]);
    expect(reporterOverridesWithoutJunit(wf("npx playwright test --reporter=list,junit", "        env:\n          PLAYWRIGHT_JUNIT_OUTPUT_FILE: elsewhere/x.xml\n"))).toHaveLength(1);
  });
  it("every ci.yml job that runs Playwright is covered by a timing upload", () => {
    const missing: string[] = [];
    for (const [jobId, job] of jobs(CI_BODY)) {
      const runsPlaywright = (job.steps ?? []).some((s) => /playwright test|test:e2e:(payment|mobile|google)/.test(String(s.run ?? "")));
      const hasTiming = (job.steps ?? []).some((s) => (s.name ?? "").toLowerCase() === "upload test timing report (junit)");
      if (runsPlaywright && !hasTiming) missing.push(jobId);
    }
    expect(missing, "a Playwright job without a timing upload").toEqual([]);
  });
});
describe("the nightly JUnit timing upload", () => {
  type Lane = { lane?: string; needs_browsers?: boolean; timing_artifact?: string };
  type MatrixJob = Job & { strategy?: { matrix?: { include?: Lane[] } } };
  const TIMING = "upload test timing report (junit)";
  function nightlyTimingProblems(body: string): string[] {
    const bad: string[] = [];
    const job = jobs(body).find(([id]) => id === "full-matrix")?.[1] as MatrixJob | undefined;
    if (!job) return ["no full-matrix job"];
    const steps = job.steps ?? [];
    const uploads = steps.filter((s) => (s.name ?? "").toLowerCase() === TIMING);
    if (uploads.length !== 1) return [`expected exactly one timing upload, found ${uploads.length}`];
    const s = uploads[0];
    if (s.if !== "always() && matrix.needs_browsers") bad.push(`if: ${s.if}`);
    if (s.uses !== "actions/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a") bad.push(`uses: ${s.uses}`);
    const want = { name: "${{ matrix.timing_artifact }}", path: "junit-results/", "if-no-files-found": "ignore", "retention-days": 14 };
    if (JSON.stringify(Object.entries(s.with ?? {}).sort()) !== JSON.stringify(Object.entries(want).sort())) bad.push(`with: ${JSON.stringify(s.with)}`);
    if ((s as { env?: unknown }).env !== undefined) bad.push("the timing upload takes no env");
    const runAt = steps.findIndex((st) => st.name === "Run lane");
    if (runAt < 0 || steps.indexOf(s) < runAt) bad.push("the timing upload must follow the Run lane step");
    const names = new Set<string>();
    for (const l of job.strategy?.matrix?.include ?? []) {
      if (l.needs_browsers) {
        const n = String(l.timing_artifact ?? "");
        if (!/^junit-nightly-playwright-[a-z0-9-]+$/.test(n)) bad.push(`${l.lane}: timing_artifact ${JSON.stringify(l.timing_artifact)}`);
        else if (names.has(n)) bad.push(`${l.lane}: duplicate timing_artifact ${n}`);
        names.add(n);
      } else if (l.timing_artifact !== undefined) bad.push(`${l.lane}: a non-browser lane names a timing artifact`);
    }
    return bad;
  }
  it("every nightly browser lane uploads its JUnit report under its own name, always, in the report-only shape", () => {
    expect(nightlyTimingProblems(NIGHTLY_BODY)).toEqual([]);
    const lanes = ((jobs(NIGHTLY_BODY).find(([id]) => id === "full-matrix")?.[1] as MatrixJob).strategy?.matrix?.include ?? []);
    expect(Object.fromEntries(lanes.filter((l) => l.needs_browsers).map((l) => [l.lane, l.timing_artifact]))).toEqual({
      "core browser e2e (shard 1/4)": "junit-nightly-playwright-shard-1",
      "core browser e2e (shard 2/4)": "junit-nightly-playwright-shard-2",
      "core browser e2e (shard 3/4)": "junit-nightly-playwright-shard-3",
      "core browser e2e (shard 4/4)": "junit-nightly-playwright-shard-4",
      "payment e2e (fake stripe)": "junit-nightly-playwright-payment",
      "mobile completion e2e": "junit-nightly-playwright-mobile",
      "google e2e (fake google)": "junit-nightly-playwright-google",
    });
    expect(NIGHTLY_BODY).toMatch(/- name: Upload traces on failure\n\s+if: failure\(\) && matrix\.needs_browsers\n/);
  });
  it("CONTROL: a missing, failure-gated, unpinned or unnamed timing upload is rejected", () => {
    const step = "      - name: Upload test timing report (junit)\n        if: always() && matrix.needs_browsers\n";
    expect(NIGHTLY_BODY).toContain(step);
    const mutate = (from: string, to: string) => {
      expect(NIGHTLY_BODY, `anchor: ${from}`).toContain(from);
      return nightlyTimingProblems(NIGHTLY_BODY.replace(from, to));
    };
    expect(mutate(step, "      - name: Upload something else\n        if: always() && matrix.needs_browsers\n")).not.toEqual([]);
    expect(mutate(step, step.replace("always()", "failure()"))).not.toEqual([]);
    expect(mutate(step, step.replace("always() && matrix.needs_browsers", "always()"))).toEqual(["if: always()"]);
    expect(mutate("          name: ${{ matrix.timing_artifact }}\n", "          name: ${{ matrix.timing_artifact }}\n          overwrite: true\n")).not.toEqual([]);
    expect(mutate("          retention-days: 14\n", "          retention-days: 90\n")).not.toEqual([]);
    expect(mutate("            timing_artifact: junit-nightly-playwright-payment\n", "")).toEqual([
      "payment e2e (fake stripe): timing_artifact undefined",
    ]);
    expect(mutate("            timing_artifact: junit-nightly-playwright-google\n", "            timing_artifact: junit-nightly-playwright-mobile\n")).toEqual([
      "google e2e (fake google): duplicate timing_artifact junit-nightly-playwright-mobile",
    ]);
    const pinned = "if: always() && matrix.needs_browsers\n        uses: actions/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a # v7.0.1\n";
    expect(mutate(pinned, pinned.replace(/@[0-9a-f]{40} # v7\.0\.1/, "@v7"))).toEqual(["uses: actions/upload-artifact@v7"]);
  });
});
