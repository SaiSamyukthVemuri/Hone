import { afterAll, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { makeTmpDir } from "@/tests/helpers/tmp-dir";
vi.setConfig({ testTimeout: 60_000 });
const ROOT = path.resolve(__dirname, "../..");
const CI_YML = readFileSync(path.join(ROOT, ".github/workflows/ci.yml"), "utf8");
const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
function stepScript(name: string): string {
  const start = CI_YML.indexOf(`- name: ${name}`);
  expect(start, `step "${name}" not found in ci.yml`).toBeGreaterThan(-1);
  const body = CI_YML.slice(start);
  const after = body.slice(body.indexOf("run: |") + "run: |".length);
  const kept: string[] = [];
  for (const line of after.split("\n").slice(1)) {
    if (line.trim() !== "" && !line.startsWith(" ".repeat(10))) break;
    kept.push(line.startsWith(" ".repeat(10)) ? line.slice(10) : line);
  }
  return kept.join("\n");
}
function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.invalid",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.invalid",
    },
  }).trim();
}
function write(dir: string, file: string, text: string) {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), text);
}
function repoWithMerge() {
  const dir = makeTmpDir("hone-push-diff-");
  dirs.push(dir);
  git(dir, "init", "-q", "-b", "prod");
  write(dir, "docs/03_SECURITY_AND_PRIVACY.md", "line 1\nline 2\nline 3\nline 4\nline 5\n");
  write(dir, "app/ingest/route.ts", "export const a = 1;\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  git(dir, "checkout", "-q", "-b", "pr");
  write(dir, "app/ingest/route.ts", "export const a = 2;\n");
  write(dir, "docs/03_SECURITY_AND_PRIVACY.md", "line 1 PR\nline 2\nline 3\nline 4\nline 5\n");
  git(dir, "commit", "-q", "-am", "pr: route + doc");
  git(dir, "checkout", "-q", "prod");
  write(dir, "docs/03_SECURITY_AND_PRIVACY.md", "line 1\nline 2\nline 3\nline 4\nline 5 PROD\n");
  git(dir, "commit", "-q", "-am", "prod: doc");
  const before = git(dir, "rev-parse", "HEAD");
  git(dir, "merge", "-q", "--no-ff", "pr", "-m", "Merge pull request #1");
  const sha = git(dir, "rev-parse", "HEAD");
  return { dir, before, sha };
}
function runStep(dir: string, vars: { event: string; sha: string; before: string }): string[] {
  const script = stepScript("Collect changed files")
    .split("${{ github.event_name }}").join(vars.event)
    .split("${{ github.sha }}").join(vars.sha)
    .split("${{ github.event.before }}").join(vars.before)
    .split("${{ github.event.pull_request.base.sha }}").join("")
    .split("${{ github.event.pull_request.head.sha }}").join("");
  expect(script, "every expression was substituted").not.toMatch(/\$\{\{/);
  execFileSync("bash", ["-c", script], { cwd: dir, stdio: "pipe" });
  return readFileSync(path.join(dir, "changed.txt"), "utf8").split("\n").filter(Boolean).sort();
}
// One classifier CLI process costs 1.5-3.5 s here, because it scans every
// test's dependencies at startup. Its answer depends only on the changed-file
// list and this checkout, so tests that hand it byte-identical lists share one
// real run. Each distinct list still runs the CLI exactly as CI's Classify step
// does, with --files-from and --github-output.
const classified = new Map<string, Record<string, string>>();
function classify(dir: string): Record<string, string> {
  const input = readFileSync(path.join(dir, "changed.txt"), "utf8");
  const known = classified.get(input);
  if (known) return { ...known };
  const result = classifyWithCli(dir);
  classified.set(input, result);
  return { ...result };
}
function classifyWithCli(dir: string): Record<string, string> {
  const outFile = path.join(dir, "github-output.txt");
  writeFileSync(outFile, "");
  execFileSync(
    "node",
    [path.join(ROOT, "scripts/classify-changes.mjs"), "--files-from", path.join(dir, "changed.txt"), "--github-output"],
    { cwd: ROOT, encoding: "utf8", env: { ...process.env, GITHUB_OUTPUT: outFile } },
  );
  const out = readFileSync(outFile, "utf8");
  return Object.fromEntries(
    out
      .split("\n")
      .filter((l) => /^[a-z_A-Z]+=/.test(l))
      .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
  );
}
const SHIPPED = ["app/ingest/route.ts", "docs/03_SECURITY_AND_PRIVACY.md"];
describe("merge queue full suite", () => {
  const yaml = createRequire(path.resolve("package.json"))("js-yaml");
  const { on, jobs } = yaml.load(CI_YML) as {
    on: Record<string, unknown>;
    jobs: Record<string, { needs: string[] }>;
  };
  const gate = jobs["merge-group-suite"];
  const run = (checks: object) => spawnSync("bash", ["-c", stepScript("Require full coverage on the queued commit")], {
    env: { ...process.env, CHECKS: JSON.stringify(checks) }, encoding: "utf8",
  });

  it("requests every lane except the docs-only duplicate and push-only shadow", () => {
    expect(on.merge_group).toEqual({ types: ["checks_requested"] });
    const outside = ["canonical-record", "postmerge-proof", "merge-group-suite"];
    expect([...gate.needs].sort()).toEqual(Object.keys(jobs).filter((id) => !outside.includes(id)).sort());
  });

  it("requires passing cases in every tracked file and reports from every invocation", () => {
    const dir = makeTmpDir("queue-junit-");
    git(dir, "init", "-q");
    const report = (file: string, body = "", host = "chromium", skipped = 0) =>
      `<testsuites tests="1" failures="0" errors="0"><testsuite name="${file}" hostname="${host}" tests="1" skipped="${skipped}" failures="0" errors="0">` +
      `<testcase classname="${file}" name="example">${body}</testcase></testsuite></testsuites>`;
    const db = "tests/db/a.db.test.ts";
    const unit = "tests/a.test.ts";
    const spec = "a.spec.ts";
    const native = "machine-create-mode-journey.spec.ts";
    const payment = "quick-checkout-payment.spec.ts";
    for (const file of [db, unit, `e2e/${spec}`, `e2e/${native}`, `e2e-payment/${payment}`, `e2e-google/${spec}`, `e2e-mobile/${spec}`]) {
      write(dir, file, "");
    }
    git(dir, "add", ".");
    git(dir, "commit", "-qm", "candidate");
    const reports = {
      "vitest-unit/vitest-unit.xml": report(unit),
      "vitest-db/vitest-db.xml": report(db),
      "playwright-storage-photos/vitest-db.xml": report(db),
      "playwright-storage-photos/playwright-1.xml": report(spec),
      "playwright-payment/playwright-1.xml": report(payment),
      "playwright-google/playwright-1.xml": report(spec),
      "playwright-mobile/playwright-1.xml": report(spec),
      "playwright-webkit/playwright-1.xml": report(spec, "", "webkit-hon-62"),
      "playwright-webkit/playwright-2.xml": report(payment, "", "webkit-cln-006-payment"),
      "playwright-shard-1/playwright-1.xml": report(spec),
      "playwright-shard-1/playwright-2.xml": report(spec),
      "playwright-shard-1/playwright-native-3g-shard-1.xml": report(native),
    };
    const runProof = () => spawnSync("python3", ["-I", path.join(ROOT, "scripts/check-queue-junit.py"), "reports", "1"], {
      cwd: dir, encoding: "utf8",
    });
    mkdirSync(path.join(dir, "reports"));
    expect(runProof().stderr).toContain("Missing or unexpected JUnit artifact");
    for (const [file, xml] of Object.entries(reports)) write(dir, "reports/junit-" + file, xml);
    expect(runProof().status).toBe(0);
    for (const [file, xml] of Object.entries(reports)) {
      rmSync(path.join(dir, "reports/junit-" + file));
      expect(runProof().status, file).toBe(1);
      write(dir, "reports/junit-" + file, xml);
    }
    for (const xml of [
      "", "<testsuites/>", "<broken", "<!DOCTYPE testsuites>" + report(spec),
      report(spec, "<failure/>"), report(spec, "<error/>"), report(spec, "<skipped/>", "chromium", 1),
      report(spec, "<skipped/>"), report(spec, "", "chromium", 1),
      report(spec).replace("<testcase ", '<testcase status="skipped" '),
      report(spec).replace('tests="1"', 'tests="2"'), report(spec).replace('failures="0"', 'failures="1"'),
    ]) {
      write(dir, "reports/junit-playwright-storage-photos/playwright-1.xml", xml);
      expect(runProof().status, xml).toBe(1);
    }
    write(dir, "reports/junit-playwright-storage-photos/playwright-1.xml", report(spec));
    write(dir, "tests/unreported.test.mts", "");
    git(dir, "add", "tests");
    git(dir, "commit", "-qm", "add an undiscovered test");
    const missing = runProof();
    expect(missing.status).toBe(1);
    expect(missing.stdout).toContain("tests/unreported.test.mts");
  });

  it("ignores a valid diff base and rejects a plan hiding an application change, even with green jobs", () => {
    const { dir, before, sha } = repoWithMerge();
    expect(git(dir, "diff", "--name-only", before, sha)).toContain("app/ingest/route.ts");
    expect(runStep(dir, { event: "merge_group", before, sha })).toEqual([]);
    symlinkSync(path.join(ROOT, "scripts"), path.join(dir, "scripts"));
    const output = path.join(dir, "browser-output");
    execFileSync("bash", ["-c", stepScript("Select browser groups")], {
      cwd: dir, env: { ...process.env, GITHUB_OUTPUT: output },
    });
    const browser = Object.fromEntries(readFileSync(output, "utf8").trim().split("\n").map((line) => line.split("=")));
    const outputs = { ...classify(dir), ...browser };
    const green = Object.fromEntries(gate.needs.map((id) => [id, { result: "success" }]));
    const checks = { ...green, changes: { result: "success", outputs } };
    expect(run(checks).status).toBe(0);
    for (const id of gate.needs) {
      const result = run({ ...checks, [id]: { result: "skipped", outputs } });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(id + " did not pass");
    }
    const failed = run({ ...checks, "storage-photos": { result: "failure" }, "webkit-hon-62": { result: "cancelled" } });
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain("storage-photos did not pass");
    expect(failed.stderr).toContain("webkit-hon-62 did not pass");
    expect(run({ ...checks, validate: undefined }).status).toBe(1);
    const narrowed = (change: Record<string, string>) =>
      run({ ...checks, changes: { result: "success", outputs: { ...outputs, ...change } } });
    expect(narrowed({ browser_shards: "[1,1,3]" }).status).toBe(1);
    expect(narrowed({ browser_extended: "false" }).status).toBe(1);
    writeFileSync(path.join(dir, "changed.txt"), "docs/03_SECURITY_AND_PRIVACY.md\n");
    const hidden = classify(dir);
    expect(hidden.docs_only).toBe("true");
    const refused = narrowed(hidden);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("Merge queue requires the full matrix");
  });
});

describe("push: a production merge lists what it SHIPPED", () => {
  it("CONTROL: the old command lists only the shared doc, which the classifier calls DOCS-ONLY (lanes skipped)", () => {
    const { dir, sha } = repoWithMerge();
    expect(git(dir, "rev-list", "--parents", "-n", "1", sha).split(" ")).toHaveLength(3);
    const combined = git(dir, "show", "--name-only", "--no-renames", "--pretty=format:", sha)
      .split("\n")
      .filter(Boolean);
    expect(combined).toEqual(["docs/03_SECURITY_AND_PRIVACY.md"]);
    writeFileSync(path.join(dir, "changed.txt"), combined.join("\n") + "\n");
    const c = classify(dir);
    expect(c.docs_only).toBe("true");
    expect(c.full_matrix_required).toBe("false");
  });
  it("with `before` = the previous production tip: the merge's full first-parent diff, classified as application", () => {
    const { dir, before, sha } = repoWithMerge();
    expect(runStep(dir, { event: "push", sha, before })).toEqual(SHIPPED);
    const c = classify(dir);
    expect(c.docs_only).toBe("false");
    expect(c.application).toBe("true");
  });
  for (const [label, before] of [
    ["empty (a non-push event)", ""],
    ["all zeros (a new or recreated branch)", "0000000000000000000000000000000000000000"],
    ["not in this clone", "1111111111111111111111111111111111111111"],
  ] as const) {
    it(`with \`before\` ${label}: FAILS CLOSED to an empty list, so the full matrix runs`, () => {
      const { dir, sha } = repoWithMerge();
      expect(runStep(dir, { event: "push", sha, before })).toEqual([]);
      expect(classify(dir).full_matrix_required).toBe("true");
    });
  }
  it("a NEW-BRANCH push of several commits (app code first, docs-only tip) runs the FULL matrix (Codex P2 4305052075)", () => {
    const dir = makeTmpDir("hone-push-diff-newbranch-");
    dirs.push(dir);
    git(dir, "init", "-q", "-b", "feature");
    write(dir, "README.md", "x\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "base");
    write(dir, "app/ingest/route.ts", "export const a = 1;\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "app code");
    write(dir, "docs/03_SECURITY_AND_PRIVACY.md", "doc\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "docs-only tip");
    const sha = git(dir, "rev-parse", "HEAD");
    expect(git(dir, "diff", "--name-only", "--no-renames", `${sha}^1`, sha)).toBe("docs/03_SECURITY_AND_PRIVACY.md");
    expect(runStep(dir, { event: "push", sha, before: "0000000000000000000000000000000000000000" })).toEqual([]);
    expect(classify(dir).full_matrix_required).toBe("true");
  });
  it("a FORCE-PUSH (`before` is a real commit but NOT an ancestor of the pushed sha) runs the FULL matrix", () => {
    const { dir, sha } = repoWithMerge();
    git(dir, "checkout", "-q", "-b", "abandoned", `${sha}^1^1`);
    write(dir, "app/other.ts", "export const b = 1;\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "rewritten history");
    const before = git(dir, "rev-parse", "HEAD");
    expect(() => git(dir, "merge-base", "--is-ancestor", before, sha)).toThrow();
    expect(runStep(dir, { event: "push", sha, before })).toEqual([]);
    expect(classify(dir).full_matrix_required).toBe("true");
  });
  it("a root commit (no parent) yields an EMPTY list, which the classifier fails SAFE to the full matrix", () => {
    const dir = makeTmpDir("hone-push-diff-root-");
    dirs.push(dir);
    git(dir, "init", "-q", "-b", "prod");
    write(dir, "README.md", "x\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "root");
    const sha = git(dir, "rev-parse", "HEAD");
    expect(runStep(dir, { event: "push", sha, before: "" })).toEqual([]);
    expect(classify(dir).full_matrix_required).toBe("true");
  });
  const REAL_MERGES = [
    { sha: "6acea261a8840b4b7ae026f4f181f31b6dc976e6", pr: "#912", shipping: "app/monitoring/route.ts", full: "true" },
    { sha: "62ff27b286ea335605342e57067b0c6a05a1a8e5", pr: "#891", shipping: "lib/observability/sentry-scrub.ts", full: "false" },
  ];
  for (const m of REAL_MERGES) {
    const reachable = (() => {
      try {
        execFileSync("git", ["cat-file", "-e", `${m.sha}^{commit}`], { cwd: ROOT, stdio: "ignore" });
        return true;
      } catch {
        return false;
      }
    })();
    it.skipIf(!reachable)(`REAL production merge ${m.pr} (${m.sha.slice(0, 8)}): old = docs-only, new = application (validate runs)`, () => {
      const dir = makeTmpDir("hone-push-diff-real-");
      dirs.push(dir);
      const gitDir = execFileSync("git", ["rev-parse", "--absolute-git-dir"], { cwd: ROOT, encoding: "utf8" }).trim();
      const before = execFileSync("git", ["rev-parse", `${m.sha}^1`], { cwd: ROOT, encoding: "utf8" }).trim();
      const old = execFileSync("git", ["--git-dir", gitDir, "show", "--name-only", "--no-renames", "--pretty=format:", m.sha], { encoding: "utf8" })
        .split("\n")
        .filter(Boolean);
      expect(old).toEqual(["docs/03_SECURITY_AND_PRIVACY.md"]);
      writeFileSync(path.join(dir, "changed.txt"), old.join("\n") + "\n");
      expect(classify(dir).docs_only).toBe("true");
      const script = stepScript("Collect changed files")
        .split("${{ github.event_name }}").join("push")
        .split("${{ github.sha }}").join(m.sha)
        .split("${{ github.event.before }}").join(before)
        .split("${{ github.event.pull_request.base.sha }}").join("")
        .split("${{ github.event.pull_request.head.sha }}").join("");
      execFileSync("bash", ["-c", script], { cwd: dir, stdio: "pipe", env: { ...process.env, GIT_DIR: gitDir } });
      const shipped = readFileSync(path.join(dir, "changed.txt"), "utf8").split("\n").filter(Boolean);
      expect(shipped).toContain(m.shipping);
      expect(shipped).toContain("docs/03_SECURITY_AND_PRIVACY.md");
      const c = classify(dir);
      expect(c.docs_only).toBe("false");
      expect(c.application).toBe("true");
      expect(c.full_matrix_required).toBe(m.full);
    });
  }
  it("(d) required checks are preserved: every job id and stable name is still present", () => {
    for (const [id, name] of [
      ["changes", "changed-path detection"],
      ["validate", "typecheck / lint / build / test / safety gates"],
      ["canonical-record", "canonical production record (docs-only)"],
      ["db-integration", "db integration (local supabase)"],
      ["browser-e2e", "browser e2e (local stack)"],
      ["payment-browser-e2e", "payment browser e2e (fake stripe)"],
      ["mobile-completion-e2e", "mobile completion e2e (chromium iphone-profile)"],
      ["google-browser-e2e", "google browser e2e (fake google)"],
    ]) {
      expect(CI_YML, `job ${id}`).toMatch(new RegExp(`\\n  ${id}:\\n`));
      expect(CI_YML, `name ${name}`).toContain(`    name: ${name}\n`);
    }
  });
  it("the pull_request branch is unchanged (merge-base..head), and no executable line uses git show", () => {
    const step = stepScript("Collect changed files");
    expect(step).toContain('MB="$(git merge-base "$BASE" "$HEAD_SHA" 2>/dev/null || echo "$BASE")"');
    expect(step).toContain('git diff --name-only --no-renames "$MB" "$HEAD_SHA" > changed.txt || true');
    const executable = CI_YML.split("\n").filter((l) => !l.trim().startsWith("#"));
    expect(executable.join("\n")).not.toMatch(/git show --name-only/);
  });
});
