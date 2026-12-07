import { describe, expect, it, vi } from "vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
vi.setConfig({ testTimeout: 60_000 });
const CI = readFileSync(".github/workflows/ci.yml", "utf8");
const NIGHTLY = readFileSync(".github/workflows/nightly.yml", "utf8");
const WORKFLOW_DIR = ".github/workflows";
type Workflow = readonly [name: string, body: string];
function readWorkflowDir(dir: string = WORKFLOW_DIR): Workflow[] {
  return readdirSync(dir)
    .filter((name) => /\.ya?ml$/.test(name))
    .filter((name) => statSync(path.join(dir, name)).isFile())
    .sort()
    .map((name): Workflow => [name, readFileSync(path.join(dir, name), "utf8")]);
}
const nodeRequire = createRequire(path.resolve("package.json"));
const yaml = nodeRequire("js-yaml") as { load(src: string): unknown };
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
type ParsedWorkflow = { file: string; body: string; doc: unknown; error: string | null };
function parseAll(sources: readonly Workflow[]): ParsedWorkflow[] {
  return sources.map(({ 0: file, 1: body }) => {
    try {
      return { file, body, doc: yaml.load(body), error: null };
    } catch (e) {
      return { file, body, doc: null, error: e instanceof Error ? e.message : String(e) };
    }
  });
}
type UseSite = {
  file: string;
  where: string;
  value: string;
  with: Record<string, unknown> | null;
};
function executableUses(file: string, doc: unknown): UseSite[] {
  const out: UseSite[] = [];
  if (!isRecord(doc) || !isRecord(doc.jobs)) return out;
  for (const [job, node] of Object.entries(doc.jobs)) {
    if (!isRecord(node)) continue;
    const inputs = (n: Record<string, unknown>) => (isRecord(n.with) ? n.with : null);
    if (typeof node.uses === "string") {
      out.push({ file, where: `jobs.${job}.uses`, value: node.uses, with: inputs(node) });
    }
    if (!Array.isArray(node.steps)) continue;
    node.steps.forEach((step: unknown, i: number) => {
      if (!isRecord(step) || typeof step.uses !== "string") return;
      out.push({
        file,
        where: `jobs.${job}.steps[${i}].uses`,
        value: step.uses,
        with: inputs(step),
      });
    });
  }
  return out;
}
const allUses = (sources: readonly Workflow[]): UseSite[] =>
  parseAll(sources).flatMap(({ file, doc }) => executableUses(file, doc));
function canonicalActionIdentity(value: string): string | null {
  if (value.startsWith("./") || value.startsWith("../")) return null;
  const at = value.lastIndexOf("@");
  const target = at > 0 ? value.slice(0, at) : value;
  if (!/^[\w.-]+\/[\w./-]+$/.test(target)) return null;
  return target.toLowerCase();
}
function isImmutableRef(value: string): boolean {
  if (value.startsWith("./")) return true;
  const at = value.lastIndexOf("@");
  if (at <= 0) return false;
  return /^[0-9a-f]{40}$/.test(value.slice(at + 1)) && /^[\w.-]+\/[\w./-]+$/.test(value.slice(0, at));
}
type UsesLine = { file: string; line: number; value: string; annotation: string | null };
function usesLines(file: string, body: string): UsesLine[] {
  const out: UsesLine[] = [];
  body.split("\n").forEach((raw, i) => {
    if (/^\s*#/.test(raw)) return;
    const m = /^\s*(?:-\s+)?(?:uses|"uses"|'uses')\s*:\s*(.*)$/.exec(raw);
    if (!m) return;
    out.push({ file, line: i + 1, ...splitScalarAndComment(m[1]) });
  });
  return out;
}
function splitScalarAndComment(rest: string): { value: string; annotation: string | null } {
  const s = rest.trim();
  for (const q of ['"', "'"]) {
    if (!s.startsWith(q)) continue;
    const end = s.indexOf(q, 1);
    if (end === -1) break;
    const after = s.slice(end + 1).trim();
    return { value: s.slice(1, end), annotation: after.startsWith("#") ? after.slice(1).trim() : null };
  }
  const hash = s.indexOf(" #");
  if (hash === -1) return { value: s, annotation: null };
  return { value: s.slice(0, hash).trim(), annotation: s.slice(hash + 1).replace(/^#/, "").trim() };
}
type TaggedString = { key: string | null; value: string };
function taggedStrings(node: unknown, key: string | null = null, out: TaggedString[] = []): TaggedString[] {
  if (typeof node === "string") out.push({ key, value: node });
  else if (Array.isArray(node)) for (const v of node) taggedStrings(v, key, out);
  else if (isRecord(node)) {
    for (const [k, v] of Object.entries(node)) {
      out.push({ key: null, value: k });
      taggedStrings(v, k, out);
    }
  }
  return out;
}
type ExpressionScan = { expressions: string[]; unterminated: string[] };
function extractGithubExpressions(text: string): ExpressionScan {
  const expressions: string[] = [];
  const unterminated: string[] = [];
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf("${{", i);
    if (open === -1) break;
    let j = open + 3;
    let quote: string | null = null;
    let closed = -1;
    while (j < text.length) {
      const c = text[j];
      if (quote !== null) {
        if (c === quote) {
          if (text[j + 1] === quote) {
            j += 2;
            continue;
          }
          quote = null;
        }
        j++;
        continue;
      }
      if (c === "'" || c === '"') {
        quote = c;
        j++;
        continue;
      }
      if (c === "}" && text[j + 1] === "}") {
        closed = j;
        break;
      }
      j++;
    }
    if (closed === -1) {
      unterminated.push(text.slice(open));
      break;
    }
    expressions.push(text.slice(open + 3, closed));
    i = closed + 2;
  }
  return { expressions, unterminated };
}
function stripExpressionLiterals(expr: string): string {
  let out = "";
  let i = 0;
  while (i < expr.length) {
    const c = expr[i];
    if (c !== "'" && c !== '"') {
      out += c;
      i++;
      continue;
    }
    i++;
    while (i < expr.length) {
      if (expr[i] === c) {
        if (expr[i + 1] === c) {
          i += 2;
          continue;
        }
        i++;
        break;
      }
      i++;
    }
    out += c + c;
  }
  return out;
}
function expressionReferencesSecrets(expr: string): boolean {
  const code = stripExpressionLiterals(expr);
  return /(?<![A-Za-z0-9_.-])secrets(?![A-Za-z0-9_-])/i.test(code);
}
function jobNames(yaml: string): string[] {
  const lines = yaml.split("\n");
  const start = lines.findIndex((l) => l === "jobs:");
  if (start === -1) return [];
  const out: string[] = [];
  for (const l of lines.slice(start + 1)) {
    if (/^\S/.test(l) && l.trim()) break;
    const m = /^ {2}([a-z0-9][a-z0-9-]*):\s*$/.exec(l);
    if (m) out.push(m[1]);
  }
  return out;
}
function shardTimeoutBudgets(): { extended: number; targeted: number } {
  const doc = yaml.load(CI) as { jobs: Record<string, Record<string, unknown>> };
  const expression = String(doc.jobs["browser-e2e-shard"]["timeout-minutes"]);
  const m = /&&\s*(\d+)\s*\|\|\s*(\d+)\s*\}\}$/.exec(expression);
  if (!m) throw new Error("browser shard finite timeout branches missing in ci.yml");
  return { extended: Number(m[1]), targeted: Number(m[2]) };
}
describe("PR CI — path-aware lane selection", () => {
  const jobs = jobNames(CI);
  it("has a changed-path detection job that runs first", () => {
    expect(jobs).toContain("changes");
    expect(CI).toMatch(/id: classify/);
    expect(CI).toMatch(/scripts\/classify-changes\.mjs/);
  });
  it("diffs against the PR merge base, not merely the previous commit", () => {
    expect(CI).toMatch(/pull_request\.base\.sha/);
    expect(CI).toMatch(/git merge-base/);
    expect(CI).toMatch(/fetch-depth: 0/);
  });
  it("emits every documented boolean output", () => {
    for (const k of [
      "docs_only",
      "application",
      "database",
      "security",
      "payment",
      "google_calendar",
      "browser_core",
      "mobile",
      "ci_workflows",
      "full_matrix_required",
      "docs_consistency",
      "docs_reader_tests",
    ]) {
      expect(CI, `${k} must be a job output`).toMatch(
        new RegExp(`${k}: \\$\\{\\{ steps\\.classify\\.outputs\\.${k} \\}\\}`),
      );
    }
  });
  it("preserves the existing required-check names", () => {
    for (const name of [
      "typecheck / lint / build / test / safety gates",
      "db integration (local supabase)",
      "browser e2e (local stack)",
      "payment browser e2e (fake stripe)",
      "mobile completion e2e (chromium iphone-profile)",
      "google browser e2e (fake google)",
    ]) {
      expect(CI, `required check "${name}" must still exist`).toContain(name);
    }
  });
  it("every expensive lane is gated on the classifier", () => {
    for (const job of [
      "validate",
      "db-integration",
      "browser-e2e-shard",
      "browser-e2e",
      "payment-browser-e2e",
      "mobile-completion-e2e",
      "google-browser-e2e",
    ]) {
      expect(jobs, `${job} must still exist`).toContain(job);
    }
    expect((CI.match(/^ {4}needs: changes$/gm) ?? []).length).toBe(4);
    expect((CI.match(/^ {4}if: \$\{\{ github\.event_name == 'push' && needs\.changes\.result == 'success' && needs\.changes\.outputs\.docs_only != 'true' \}\}$/gm) ?? []).length).toBe(1);
    expect((CI.match(/^ {4}needs: \[changes, records-preflight, validate\]$/gm) ?? []).length).toBe(7);
    expect((CI.match(/^ {4}if: \$\{\{ needs\.changes\.outputs\./gm) ?? []).length).toBe(3);
    expect((CI.match(/^ {4}if: \$\{\{ !cancelled\(\) && [^\n]*? && github\.event\.pull_request\.draft != true && \( needs\.changes\.outputs\./gm) ?? []).length).toBe(7);
  });
  it("the required browser check is a STABLE aggregator, not a dynamic shard name", () => {
    expect(CI).toMatch(/ {2}browser-e2e:\n {4}name: browser e2e \(local stack\)/);
    expect(CI).toMatch(/needs: \[changes, browser-e2e-shard, canonical-record\]/);
    expect(CI).toMatch(/if: always\(\)/);
  });
  it("the aggregator fails on a failed or cancelled shard and passes on a legitimate skip", () => {
    expect(CI).toMatch(/needs\.browser-e2e-shard\.result/);
    expect(CI).toMatch(/skipped\)/);
    expect(CI).toMatch(/browser_run.*= "true".*exit 1|exit 1/s);
    expect(CI).toMatch(/browser shard\(s\) passed/);
  });
  it("extended coverage creates exactly FOUR shards", () => {
    expect(CI).toContain("const shardTotal = m.browserShardTotal({ extended, specCount: specs ? specs.length : 0 });");
    expect(CI).toMatch(/--shard=\$\{\{ matrix\.shard \}\}\/4/);
    expect(CI).toMatch(/fromJson\(needs\.changes\.outputs\.browser_shards\)/);
  });
  it("targeted coverage is split across THREE shards (four past 75 specs)", () => {
    expect(CI).toContain("m.browserShardTotal({ extended, specCount: specs ? specs.length : 0 })");
    expect(CI).toMatch(/browser_specs \}\}\s+--shard=\$\{\{ matrix\.shard \}\}\/\$\{SHARD_TOTAL\}/);
    // That the split loses nothing, and that no group can out-shard its files,
    // is proved by test IDENTITY and by enumeration over every group rather
    // than by a regex over this file: tests/ci/browser-shard-coverage.test.ts.
  });
  it("the aggregator requires all four extended shards", () => {
    expect(CI).toMatch(/EXPECTED=\$\(node -e/);
    expect(CI).toMatch(/must run exactly 4 shards/);
  });
  it("a CANCELLED shard fails the aggregator", () => {
    expect(CI).toMatch(/cancelled\)/);
    expect(CI).toMatch(/were CANCELLED[\s\S]{0,80}treated as failure/);
    const seg = CI.slice(CI.indexOf("cancelled)"), CI.indexOf("cancelled)") + 400);
    expect(seg).toMatch(/exit 1/);
  });
  it("a MISSING shard result fails the aggregator when coverage was required", () => {
    expect(CI).toMatch(/shard result is MISSING while browser coverage was required/);
    expect(CI).toMatch(/if \[ -z "\$\{SHARD_RESULT:-\}" \]/);
  });
  it("the shard hard timeouts EXCEED their performance targets", () => {
    const b = shardTimeoutBudgets();
    expect(b.targeted, "targeted hard timeout").toBe(19);
    expect(b.extended, "augmented native proof hard timeout").toBe(35);
    expect(CI).toMatch(/hard timeout 19 min/i);
    expect(CI).toMatch(/extended\s+: target <10 min per shard, hard timeout 35 min/i);
    expect(CI).not.toMatch(/extended\s+: target <10 min per shard, hard timeout 25 min/i);
    expect(CI).toMatch(/target <10 min per shard/i);
    expect(CI).toMatch(/FAILURE CEILING, not a performance target/i);
  });
  it("the ceiling clears SETUP plus tests, not just tests", () => {
    expect(CI).toMatch(/before the first test executes/i);
    expect(CI).toMatch(/508s/);
    expect(CI).toMatch(/266s/);
    expect(CI).toMatch(/straddled the ceiling/i);
  });
  it("records the evidence for the extended-ceiling correction", () => {
    expect(CI).toMatch(/31852791688/);
    expect(CI).toMatch(/60 of 81/);
    expect(CI).toMatch(/ALL 60 passed/);
    expect(CI).toMatch(/9m11s/);
  });
  it("records the evidence for the targeted-ceiling correction", () => {
    expect(CI).toMatch(/30814919019/);
    expect(CI).toMatch(/101\/105/);
    expect(CI).toMatch(/95\/105/);
    expect(CI).toMatch(/ZERO recorded test failures/i);
  });
  it("shard traces are uploaded independently", () => {
    expect(CI).toMatch(/playwright-traces-shard-\$\{\{ matrix\.shard \}\}/);
  });
  it("EVERY browser-driving job caches Playwright browsers", () => {
    const caches = CI.match(/path: ~\/\.cache\/ms-playwright/g) ?? [];
    expect(caches.length, "all five browser jobs must cache").toBe(5);
    expect((CI.match(/uses: actions\/cache@/g) ?? []).length).toBeGreaterThanOrEqual(4);
  });
  it("the cache key is bound to runner OS and the exact Playwright version", () => {
    expect(CI).toMatch(
      /key: playwright-\$\{\{ runner\.os \}\}-\$\{\{ steps\.pw\.outputs\.version \}\}-\$\{\{ hashFiles\('package-lock\.json'\) \}\}/,
    );
    expect(CI).toMatch(/require\('@playwright\/test\/package\.json'\)\.version/);
  });
  it("a cache HIT skips the browser download; the system packages are installed either way", () => {
    expect((CI.match(/if: steps\.pw-cache\.outputs\.cache-hit != 'true'/g) ?? []).length).toBe(5);
    expect((CI.match(/run: npx playwright install chromium$/gm) ?? []).length).toBe(5);
    expect((CI.match(/run: bash scripts\/ci\/playwright-system-deps\.sh$/gm) ?? []).length).toBe(5);
  });
  it("no browser download runs unconditionally", () => {
    const lines = CI.split("\n");
    const unguarded: number[] = [];
    lines.forEach((l, i) => {
      if (l.includes("npx playwright install chromium")) {
        const ctx = lines.slice(Math.max(0, i - 4), i).join("\n");
        if (!ctx.includes("cache-hit != 'true'")) unguarded.push(i + 1);
      }
    });
    expect(unguarded, "every browser download must be behind a cache-miss guard").toEqual([]);
  });
  const PLAYWRIGHT_JOBS = ["browser-e2e-shard", "payment-browser-e2e", "mobile-completion-e2e", "google-browser-e2e"];
  type PwStep = { name?: string; id?: string; if?: string; uses?: string; run?: string; with?: Record<string, string>; "timeout-minutes"?: number };
  const pwSteps = (job: string): PwStep[] =>
    ((yaml.load(CI) as { jobs: Record<string, { steps: PwStep[] }> }).jobs[job]?.steps ?? []);
  const DEB_KEY = "pw-debs-${{ steps.img.outputs.id }}-${{ steps.pw.outputs.version }}";
  it.each(PLAYWRIGHT_JOBS)("%s: Playwright system .debs are restored and saved, keyed on runner image + Playwright version", (job) => {
    const steps = pwSteps(job);
    const at = (pred: (s: PwStep) => boolean) => steps.findIndex(pred);
    const img = at((s) => s.id === "img");
    const restore = at((s) => s.id === "deb-cache");
    const deps = at((s) => (s.run ?? "").includes("scripts/ci/playwright-system-deps.sh"));
    const save = at((s) => (s.uses ?? "").startsWith("actions/cache/save@"));
    expect([img, restore, deps, save].every((i) => i >= 0), `${job}: image id, restore, install and save steps`).toBe(true);
    expect(img < restore && restore < deps && deps < save, `${job}: resolve image -> restore -> install -> save`).toBe(true);
    expect(steps[img].run).toContain("ImageOS");
    expect(steps[img].run).toContain("ImageVersion");
    expect(steps[restore].uses).toMatch(/^actions\/cache\/restore@[0-9a-f]{40}$/);
    expect(steps[save].uses).toMatch(/^actions\/cache\/save@[0-9a-f]{40}$/);
    for (const ref of [steps[restore].uses, steps[save].uses]) {
      expect(CI, `${ref} carries its # vX.Y.Z comment`).toMatch(new RegExp(`uses: ${ref!.replace(/[/.]/g, "\\$&")} # v\\d+\\.\\d+\\.\\d+\\n`));
    }
    expect(steps[restore].with).toMatchObject({ path: "~/apt-debs", key: DEB_KEY });
    expect(steps[save].with).toMatchObject({ path: "~/apt-debs", key: DEB_KEY });
    expect(steps[save].if).toBe("steps.deb-cache.outputs.cache-hit != 'true'");
    expect(save).toBe(deps + 1);
  });
  it.each(PLAYWRIGHT_JOBS)("%s: the system-deps install always runs, bounded, through the script", (job) => {
    const steps = pwSteps(job);
    const deps = steps.filter((s) => (s.run ?? "").includes("scripts/ci/playwright-system-deps.sh"));
    expect(deps).toHaveLength(1);
    expect(deps[0].if).toBeUndefined();
    expect(deps[0]["timeout-minutes"], "the install step's ceiling").toBe(6);
    const miss = steps.find((s) => s.if === "steps.pw-cache.outputs.cache-hit != 'true'");
    expect(miss?.run).toBe("npx playwright install chromium");
  });
  it("no unbounded apt install remains in ci.yml", () => {
    expect(CI).not.toMatch(/playwright install --with-deps/);
    expect(CI).not.toMatch(/npx playwright install-deps/);
  });
  function unboundedPlaywrightInstalls(workflows: readonly Workflow[]): string[] {
    const faults: string[] = [];
    for (const [file, body] of workflows) {
      const code = body.split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");
      if (/playwright install --with-deps/.test(code)) faults.push(`${file}: an unbounded \`playwright install --with-deps\``);
      if (/playwright install-deps/.test(code)) faults.push(`${file}: an unbounded \`playwright install-deps\``);
      if (/npx playwright install(?![-\w])/.test(code) && !code.includes("bash scripts/ci/playwright-system-deps.sh")) {
        faults.push(`${file}: installs a Playwright browser but never runs the bounded system-deps script`);
      }
    }
    return faults;
  }
  it("NO workflow runs an unbounded Playwright apt install", () => {
    expect(unboundedPlaywrightInstalls(readWorkflowDir())).toEqual([]);
  });
  it("the all-workflows guard is not vacuous (fixture controls)", () => {
    expect(unboundedPlaywrightInstalls([["x.yml", "      - run: npx playwright install-deps chromium\n"]])).toEqual([
      "x.yml: an unbounded `playwright install-deps`",
    ]);
    expect(unboundedPlaywrightInstalls([["y.yaml", "      - run: npx playwright install --with-deps chromium\n"]])).toEqual([
      "y.yaml: an unbounded `playwright install --with-deps`",
      "y.yaml: installs a Playwright browser but never runs the bounded system-deps script",
    ]);
    expect(unboundedPlaywrightInstalls([["z.yml", "      # npx playwright install-deps chromium (prose)\n"]])).toEqual([]);
  });
  it("nightly.yml: browser lanes restore -> bounded install -> save, gated on matrix.needs_browsers", () => {
    type Step = PwStep;
    const doc = yaml.load(NIGHTLY) as { jobs: Record<string, { steps?: Step[] }> };
    const job = Object.values(doc.jobs).find((j) => (j.steps ?? []).some((s) => s.id === "pw-cache"));
    expect(job, "the nightly job that drives browsers").toBeDefined();
    const steps = job!.steps!;
    const at = (pred: (s: Step) => boolean) => steps.findIndex(pred);
    const img = at((s) => s.id === "img");
    const restore = at((s) => s.id === "deb-cache");
    const deps = at((s) => (s.run ?? "").includes("scripts/ci/playwright-system-deps.sh"));
    const save = at((s) => (s.uses ?? "").startsWith("actions/cache/save@"));
    expect([img, restore, deps, save].every((i) => i >= 0)).toBe(true);
    expect(img < restore && restore < deps && save === deps + 1).toBe(true);
    for (const i of [img, restore, deps]) expect(steps[i].if, steps[i].name).toBe("matrix.needs_browsers");
    expect(steps[save].if).toBe("matrix.needs_browsers && steps.deb-cache.outputs.cache-hit != 'true'");
    expect(steps[restore].with).toMatchObject({ path: "~/apt-debs", key: DEB_KEY });
    expect(steps[save].with).toMatchObject({ path: "~/apt-debs", key: DEB_KEY });
    expect(steps[deps]["timeout-minutes"]).toBe(6);
    const miss = steps.find((s) => s.id !== "pw-cache" && (s.if ?? "").includes("steps.pw-cache.outputs.cache-hit != 'true'"));
    expect(miss?.run).toBe("npx playwright install chromium");
  });
  const DEPS_SCRIPT = "scripts/ci/playwright-system-deps.sh";
  function scriptWorstCaseSeconds(script: string): number {
    const def = (name: string) => {
      const m = new RegExp(`^${name}="\\$\\{[A-Z_]+:-(\\d+)\\}"$`, "m").exec(script);
      expect(m, `${DEPS_SCRIPT} defines ${name} with a numeric default`).not.toBeNull();
      return Number(m![1]);
    };
    const [first, retry, kill, settle, repair] = ["FIRST", "RETRY", "KILL_AFTER", "SETTLE", "REPAIR"].map(def);
    return first + kill + settle + repair + kill + retry + kill;
  }
  const SCRIPT_OVERHEAD_S = 30;
  it("the arithmetic is the script's: every bound it applies is one of the constants summed", () => {
    const script = readFileSync(DEPS_SCRIPT, "utf8");
    expect(script).toMatch(/timeout --kill-after="\$KILL_AFTER" "\$1" npx playwright install-deps "\$BROWSER"/);
    expect(script).toMatch(/sudo timeout --kill-after="\$KILL_AFTER" "\$REPAIR" dpkg --configure -a/);
    expect(script).toMatch(/while \[ -n "\$busy" \] && \[ "\$waited" -lt "\$SETTLE" \]/);
    expect(script.match(/timeout --kill-after=/g)).toHaveLength(2);
  });
  it("EVERY workflow step running the script has timeout-minutes above its worst case", () => {
    const worst = scriptWorstCaseSeconds(readFileSync(DEPS_SCRIPT, "utf8")) + SCRIPT_OVERHEAD_S;
    const offenders: string[] = [];
    let seen = 0;
    for (const [file, body] of readWorkflowDir()) {
      const doc = yaml.load(body) as { jobs?: Record<string, { steps?: PwStep[] }> };
      for (const [job, def] of Object.entries(doc.jobs ?? {})) {
        for (const step of def.steps ?? []) {
          if (!(step.run ?? "").includes(DEPS_SCRIPT)) continue;
          seen += 1;
          const t = step["timeout-minutes"];
          if (typeof t !== "number" || t * 60 <= worst) offenders.push(`${file} ${job}: timeout-minutes ${t} (${(t ?? 0) * 60}s) <= ${worst}s`);
        }
      }
    }
    expect(seen, "ci.yml x6 (incl. storage-photos and webkit-hon-62) + nightly.yml x1").toBe(7);
    expect(offenders).toEqual([]);
  });
  it("each Playwright job's hard timeout clears measured no-stall time + the install step's ceiling + 1 min", () => {
    const P90 = { targeted: 11.2, extended: 14.5, payment: 10.3, mobile: 5.8, google: 6.7 };
    const stepCeiling = (job: string) => pwSteps(job).find((s) => (s.run ?? "").includes(DEPS_SCRIPT))!["timeout-minutes"]!;
    const need = (p90: number, job: string) => p90 + stepCeiling(job) + 1;
    const b = shardTimeoutBudgets();
    const jobBudget = (job: string) => Number(new RegExp(`  ${job}:\\n(?:.*\\n)*?    timeout-minutes: (\\d+)`).exec(CI)![1]);
    expect(b.targeted, "targeted").toBeGreaterThanOrEqual(need(P90.targeted, "browser-e2e-shard"));
    expect(b.extended, "extended").toBeGreaterThanOrEqual(need(P90.extended, "browser-e2e-shard"));
    expect(jobBudget("payment-browser-e2e")).toBeGreaterThanOrEqual(need(P90.payment, "payment-browser-e2e"));
    expect(jobBudget("mobile-completion-e2e")).toBeGreaterThanOrEqual(need(P90.mobile, "mobile-completion-e2e"));
    expect(jobBudget("google-browser-e2e")).toBeGreaterThanOrEqual(need(P90.google, "google-browser-e2e"));
  });
  it("the four nightly core browser shards and the nightly payment lane clear measured non-test time + tests + the install step's ceiling + 1 min", () => {
    const PROJECTED_NIGHTLY_SHARD = 28;
    const doc = yaml.load(NIGHTLY) as { jobs: Record<string, { strategy?: { matrix?: { include?: { lane: string; timeout: number }[] } } }> };
    const lanes = Object.values(doc.jobs).flatMap((j) => j.strategy?.matrix?.include ?? []);
    const shards = lanes.filter((l) => /^core browser e2e \(shard \d\/4\)$/.test(l.lane));
    expect(shards.map((l) => l.lane), "all four nightly core shards exist").toHaveLength(4);
    const job = Object.values(doc.jobs).find((j) => (j as { steps?: PwStep[] }).steps?.some((s) => s.id === "pw-cache")) as { steps: PwStep[] };
    const ceiling = job.steps.find((s) => (s.run ?? "").includes(DEPS_SCRIPT))!["timeout-minutes"]!;
    for (const l of shards) {
      expect(l.timeout, l.lane).toBeGreaterThanOrEqual(PROJECTED_NIGHTLY_SHARD + ceiling + 1);
      expect(l.timeout, l.lane).toBe(35);
    }
    expect(lanes.find((l) => /^mobile completion e2e/.test(l.lane))!.timeout, "nightly mobile").toBe(15);
    expect(lanes.find((l) => /^google e2e/.test(l.lane))!.timeout, "nightly google").toBe(18);
    expect(NIGHTLY).toMatch(/CORE SHARDS 25 -> 35 and PAYMENT 18 -> 23/);
    expect(NIGHTLY).toMatch(/44344780024/);
    expect(NIGHTLY).toMatch(/44565261584/);
    const pay = lanes.find((l) => /^payment e2e/.test(l.lane))!;
    expect(pay.timeout, "nightly payment").toBe(23);
    expect(pay.timeout).toBeGreaterThanOrEqual(15.8 + ceiling + 1);
  });
  function installCommentDrift(sources: ReadonlyArray<readonly [string, string]>, script: string): string[] {
    const def = (name: string) => Number(new RegExp(`^${name}="\\$\\{[A-Z_]+:-(\\d+)\\}"$`, "m").exec(script)?.[1]);
    const allowed = new Set([...["FIRST", "RETRY", "KILL_AFTER", "SETTLE", "REPAIR"].map(def), scriptWorstCaseSeconds(script)]);
    const ABOUT_INSTALL = /archive\.ubuntu\.com|playwright-system-deps|system[- ]packages?|bounded install|apt stall/i;
    const faults: string[] = [];
    for (const [file, body] of sources) {
      const isMarkdown = file.endsWith(".md");
      const blocks: { text: string; line: number }[] = [];
      let cur: string[] = [];
      let start = 0;
      body.split("\n").forEach((l, i) => {
        const inBlock = isMarkdown ? l.trim() !== "" : /^\s*#/.test(l);
        if (inBlock) {
          if (cur.length === 0) start = i + 1;
          cur.push(l);
        } else if (cur.length) {
          blocks.push({ text: cur.join("\n"), line: start });
          cur = [];
        }
      });
      if (cur.length) blocks.push({ text: cur.join("\n"), line: start });
      for (const { text, line } of blocks) {
        if (!ABOUT_INSTALL.test(text)) continue;
        const flat = text.replace(/^\s*#\s?/gm, "").replace(/\s+/g, " ");
        for (const sentence of flat.split(/(?<=[.;])\s+/)) {
          if (!/(install|apt|archive\.ubuntu\.com|system-deps)/i.test(sentence)) continue;
          if (!/(stall|cut|retr|bound|attempt|worst case|limit)/i.test(sentence)) continue;
          for (const m of sentence.matchAll(/(?<![\d.])(\d+)\s*s\b/g)) {
            if (!allowed.has(Number(m[1]))) faults.push(`${file}:${line}: states ${m[1]} s, which is not one of the script's bounds (${[...allowed].join(", ")})`);
          }
          for (const m of sentence.matchAll(/\d+\s*\+\s*\d+\s*min/g)) faults.push(`${file}:${line}: states the bound as "${m[0]}"; name the script's constants instead`);
        }
      }
    }
    return faults;
  }
  it("no workflow comment or CLAUDE.md paragraph states install bounds that differ from the script's constants", () => {
    const script = readFileSync(DEPS_SCRIPT, "utf8");
    const sources = [...readWorkflowDir(), ["CLAUDE.md", readFileSync("CLAUDE.md", "utf8")] as const];
    expect(installCommentDrift(sources, script)).toEqual([]);
  });
  it("the ci.yml install blocks name the script's bounds instead of restating them", () => {
    const blocks = CI.split("      # System packages: CACHED").slice(1).map((b) => b.split("      - name:")[0]);
    expect(blocks).toHaveLength(4);
    for (const b of blocks) {
      expect(b).toMatch(/\bFIRST\b/);
      expect(b).toMatch(/\bRETRY\b/);
      expect(b).toContain("scripts/ci/playwright-system-deps.sh");
    }
  });
  it("the comment-drift guard is not vacuous (fixture controls)", () => {
    const script = readFileSync(DEPS_SCRIPT, "utf8");
    const yml = (c: string) => [["x.yml", `jobs:\n${c}\n      - name: y\n`]] as const;
    expect(installCommentDrift(yml("      # cuts a stalled install off at 180 s and retries on archive.ubuntu.com (300 s)"), script)).toEqual([
      "x.yml:2: states 180 s, which is not one of the script's bounds (90, 150, 10, 45, 325)",
      "x.yml:2: states 300 s, which is not one of the script's bounds (90, 150, 10, 45, 325)",
    ]);
    expect(installCommentDrift(yml("      # the bounded install (3 + 5 min worst case)"), script)).toEqual([
      'x.yml:2: states the bound as "3 + 5 min"; name the script\'s constants instead',
    ]);
    expect(installCommentDrift(yml("      # cuts a stalled install off at 90 s and retries on archive.ubuntu.com (150 s)"), script)).toEqual([]);
    expect(installCommentDrift(yml("      # npm ci took 300 s on a slow runner"), script), "unrelated blocks are not judged").toEqual([]);
  });
  it("the script bounds the install, retries once on another mirror, and round-trips the .deb cache", () => {
    const script = readFileSync("scripts/ci/playwright-system-deps.sh", "utf8");
    expect(script).toMatch(/sudo env "PATH=\$PATH" timeout --kill-after="\$KILL_AFTER" "\$1" npx playwright install-deps "\$BROWSER"/);
    expect(script).toMatch(/install_deps "\$FIRST"/);
    expect(script).toMatch(/install_deps "\$RETRY"/);
    const unprivileged = script.split("\n").filter((l) => /^\s*timeout\b.*playwright install-deps/.test(l));
    expect(unprivileged, "no install-deps under a timeout that runs outside sudo").toEqual([]);
    for (const lock of ["/var/lib/dpkg/lock-frontend", "/var/lib/apt/lists/lock", "/var/cache/apt/archives/lock"]) expect(script).toContain(lock);
    expect(script).toMatch(/sudo fuser "\$lock"/);
    expect(script).toMatch(/pgrep -a -x apt-get/);
    expect(script).toMatch(/pgrep -a -x dpkg/);
    expect(script).toMatch(/::error::apt is still busy/);
    const repair = script.indexOf('sudo timeout --kill-after="$KILL_AFTER" "$REPAIR" dpkg --configure -a');
    expect(repair, "dpkg is repaired as root, under its own bound").toBeGreaterThan(script.indexOf("::error::apt is still busy"));
    expect(repair).toBeLessThan(script.indexOf('install_deps "$RETRY"'));
    expect(script).toMatch(/FIRST="\$\{PW_DEPS_FIRST_TIMEOUT:-90\}"/);
    expect(script).toMatch(/sed -i -E '[^']*archive\\\.ubuntu\\\.com[^']*archive\.ubuntu\.com/);
    expect(script).toContain('APT::Get::Upgrade "false"');
  });
  it("emits timing diagnostics including a timeout hint", () => {
    expect(CI).toMatch(/Timing diagnostics/);
    expect(CI).toMatch(/test duration \(s\)/);
    expect(CI).toMatch(/exceeded its timeout budget/);
  });
  it("docs-only skips the build/unit lane", () => {
    expect(CI).toMatch(/if: \$\{\{ needs\.changes\.outputs\.docs_only != 'true' \}\}/);
  });
  it("full_matrix_required can still force every lane", () => {
    const forced = CI.match(/needs\.changes\.outputs\.full_matrix_required == 'true'/g) ?? [];
    expect(forced.length).toBeGreaterThanOrEqual(5);
  });
  type GhCtx = { event_name: string; sha: string; ref: string; event: { pull_request?: { number: number } } };
  const concurrencyOf = (yaml: string) => {
    const block = /^concurrency:\n((?:[ \t]+.*\n)+)/m.exec(yaml)?.[1] ?? "";
    const pick = (k: string) => new RegExp(`^[ \\t]+${k}:\\s*(.+)$`, "m").exec(block)?.[1].trim() ?? "";
    return { group: pick("group"), cancel: pick("cancel-in-progress") };
  };
  const evalExpr = (raw: string, github: GhCtx): unknown => {
    const run = (expr: string): unknown => {
      const js = expr.replace(/\bformat\(/g, "__format(").replace(/\bgithub(?:\.\w+)+/g, (m) => m.replace(/\./g, "?."));
      const __format = (t: string, ...a: unknown[]) => t.replace(/\{(\d+)\}/g, (_x, i) => String(a[Number(i)]));
      // eslint-disable-next-line no-new-func
      return new Function("github", "__format", `return (${js});`)(github, __format);
    };
    const whole = /^\$\{\{\s*(.*?)\s*\}\}$/.exec(raw);
    if (whole && !whole[1].includes("}}")) return run(whole[1]);
    if (raw.includes("${{")) return raw.replace(/\$\{\{\s*(.*?)\s*\}\}/g, (_m, e) => String(run(e)));
    return raw === "true" ? true : raw === "false" ? false : raw;
  };
  const ctx = (event: "push" | "pull_request", sha: string, pr?: number): GhCtx => ({
    event_name: event,
    sha,
    ref: "refs/heads/claude/build-hone-saas-hOex7",
    event: pr ? { pull_request: { number: pr } } : {},
  });
  const concurrencyProblems = (yaml: string): string[] => {
    const { group, cancel } = concurrencyOf(yaml);
    const problems: string[] = [];
    const g = (c: GhCtx) => String(evalExpr(group, c));
    const x = (c: GhCtx) => evalExpr(cancel, c);
    const p1 = ctx("push", "a".repeat(40));
    const p2 = ctx("push", "b".repeat(40));
    if (g(p1) === g(p2)) problems.push("two pushes share a group: GitHub keeps one pending run per group, so a newer merge replaces an older one");
    if (x(p1) !== false) problems.push("a push run is cancelled when another run in its group starts");
    if (x(p2) !== false) problems.push("a second push run is cancelled when another run in its group starts");
    const a = ctx("pull_request", "c".repeat(40), 77);
    const b = ctx("pull_request", "d".repeat(40), 77);
    if (g(a) !== g(b)) problems.push("two heads of the same PR do not share a group, so a superseded head is not cancelled");
    if (x(a) !== true) problems.push("a PR run no longer cancels its superseded head");
    if (g(a) === g(ctx("pull_request", "e".repeat(40), 78))) problems.push("two different PRs share a group");
    if (g(a) === g(p1)) problems.push("a PR run and a push run share a group");
    return problems;
  };
  const OLD_CONCURRENCY = [
    "concurrency:",
    "  group: hone-pr-ci-${{ github.event.pull_request.number || github.ref }}",
    "  cancel-in-progress: true",
    "",
  ].join("\n");
  it("PR runs cancel a superseded head of the same PR; push runs on production never cancel or replace each other", () => {
    expect(concurrencyProblems(CI)).toEqual([]);
    const { group, cancel } = concurrencyOf(CI);
    expect(group).toContain("github.sha");
    expect(group).not.toContain("github.ref");
    expect(cancel).toBe("${{ github.event_name == 'pull_request' }}");
    expect(CI).not.toMatch(/cancel-in-progress:\s*true/);
  });
  it("NEGATIVE CONTROL: the previous rule (one group per ref, cancel always) is reported as breaking push runs", () => {
    const problems = concurrencyProblems(OLD_CONCURRENCY);
    expect(problems.some((p) => /two pushes share a group/.test(p))).toBe(true);
    expect(problems.some((p) => /push run is cancelled/.test(p))).toBe(true);
    expect(problems.some((p) => /superseded head|different PRs|PR run/.test(p))).toBe(false);
  });
  it("NEGATIVE CONTROL: each half of the fix is needed (a per-ref group with cancel off, and a per-sha group with cancel on, both fail)", () => {
    const cancelOffSharedGroup = OLD_CONCURRENCY.replace("cancel-in-progress: true", "cancel-in-progress: ${{ github.event_name == 'pull_request' }}");
    expect(concurrencyProblems(cancelOffSharedGroup).join("|")).toMatch(/two pushes share a group/);
    expect(concurrencyProblems(cancelOffSharedGroup).join("|")).not.toMatch(/push run is cancelled/);
    const { group } = concurrencyOf(CI);
    const perShaCancelOn = `concurrency:\n  group: ${group}\n  cancel-in-progress: true\n`;
    expect(concurrencyProblems(perShaCancelOn).join("|")).toMatch(/push run is cancelled/);
    const noPrCancel = `concurrency:\n  group: ${group}\n  cancel-in-progress: false\n`;
    expect(concurrencyProblems(noPrCancel).join("|")).toMatch(/no longer cancels its superseded head/);
  });
  it("honours the documented latency budgets", () => {
    const budget = (job: string): number => {
      const m = new RegExp(`  ${job}:\\n(?:.*\\n)*?    timeout-minutes: (\\d+)`).exec(CI);
      return m ? Number(m[1]) : -1;
    };
    expect(budget("changes")).toBeLessThanOrEqual(2);
    expect(budget("validate")).toBeGreaterThan(8);
    expect(budget("validate")).toBeLessThanOrEqual(25);
    expect(budget("db-integration")).toBeGreaterThan(12);
    expect(budget("db-integration")).toBeLessThanOrEqual(20);
    expect(budget("payment-browser-e2e")).toBeGreaterThan(14);
    expect(budget("payment-browser-e2e")).toBe(23);
    expect(budget("payment-browser-e2e")).toBeGreaterThanOrEqual(15.8 + 6 + 1);
    expect(budget("google-browser-e2e")).toBeGreaterThan(10);
    expect(budget("google-browser-e2e")).toBeLessThanOrEqual(15);
    expect(budget("mobile-completion-e2e")).toBeGreaterThan(10);
    expect(budget("mobile-completion-e2e")).toBe(15);
    const b = shardTimeoutBudgets();
    expect(b.targeted).toBeGreaterThan(10);
    expect(b.extended).toBeGreaterThan(10);
    expect(b.targeted).toBeLessThanOrEqual(19);
    expect(b.extended).toBeGreaterThan(25);
    expect(b.extended).toBeLessThanOrEqual(35);
  });
  it("every job declares an explicit timeout", () => {
    const jobCount = jobNames(CI).length;
    const timeouts = (CI.match(/^ {4}timeout-minutes:/gm) ?? []).length;
    expect(timeouts).toBe(jobCount);
  });
  it("exposes the browser selection as job outputs", () => {
    for (const k of ["browser_run", "browser_extended", "browser_specs", "browser_shards", "browser_reason"]) {
      expect(CI, `${k} must be a job output`).toMatch(new RegExp(`${k}: \\$\\{\\{ steps\\.browser\\.outputs\\.${k} \\}\\}`));
    }
  });
});
describe("D7b: Supabase-starting jobs pull ghcr.io images authenticated, read-only", () => {
  it.each([["ci.yml", () => CI], ["nightly.yml", () => NIGHTLY]])("%s holds the ghcr.io login ONLY across a direct Supabase CLI start", (_n, body) => {
    const steps = body().split(/\n(?=      - )/);
    const setups = steps.map((s, i) => [s, i] as const).filter(([s]) => /uses: supabase\/setup-cli@/.test(s));
    const isLogin = (s: string) => /uses: docker\/login-action@/.test(s);
    expect(setups.length).toBeGreaterThan(0);
    for (const [setup, i] of setups) {
      const at = steps.findIndex((s, j) => j > i && isLogin(s));
      expect(at, "every setup-cli is followed by its login").toBeGreaterThan(i);
      const login = steps[at];
      expect(login).toMatch(/uses: docker\/login-action@dbcb813823bdd20940b903addbd779551569679f # v4\.6\.0\n\s+with:\n\s+registry: ghcr\.io/);
      let first = at - 1;
      while (first >= 0 && !/^    steps:\s*$/m.test(steps[first])) first -= 1;
      const runsRepoCode = (s: string) => {
        const code = s.replace(/^\s*#.*$/gm, "");
        const run = code.match(/\n        run: ?([\s\S]*)$/);
        return run !== null && /\b(npm|npx|node|yarn|pnpm)\b|scripts\//.test(run[1]);
      };
      const before = steps.slice(first + 1, at);
      expect(before.length, "the job's pre-login steps were found").toBeGreaterThan(0);
      expect(before.filter(runsRepoCode).map((s) => s.match(/- name: ([^\n]+)/)?.[1]), "steps running repo code before the login").toEqual([]);
      const conds = (s: string) => s.match(/^\s+if:.*$/gm) ?? [];
      expect(conds(login)).toEqual(conds(setup));
      expect(conds(login)).toEqual(_n === "ci.yml" ? [] : ["        if: matrix.needs_supabase"]);
      expect(steps[at + 1]).toMatch(/^      - name: Pre-pull Supabase images \(bounded back-off; ghcr, then ECR or Docker Hub, by digest\)\n/);
      const start = steps[at + 2];
      expect(start).toMatch(/^      - name: (Start local Supabase|Bring up the database)/);
      expect(start).toMatch(/\n        id: sb_start\n/);
      expect(start).toMatch(/\n        continue-on-error: true\n        shell: bash\n        run: supabase start\b[^\n]* 2>&1 \| tee "\$RUNNER_TEMP\/supabase-start\.log"\n/);
      expect(start.replace(/^\s*#.*$/gm, "")).not.toMatch(/scripts\/|\bbash scripts|\bnpm |\bnode |\.sh\b/);
      const cond = _n === "ci.yml" ? "always()" : "always() && matrix.needs_supabase";
      expect(steps[at + 3]).toMatch(new RegExp(`^      - name: Log out of ghcr\\.io \\(D7b\\)\\n        if: ${cond.replace(/[()&.]/g, "\\$&")}\\n        run: docker logout ghcr\\.io\\n`));
      const retryIf = _n === "ci.yml" ? "steps.sb_start.outcome == 'failure'" : "matrix.needs_supabase && steps.sb_start.outcome == 'failure'";
      expect(steps[at + 4]).toContain(`      - name: Retry Supabase start once on a port-bind collision (no credential)\n        if: ${retryIf}\n        run: bash scripts/ci/supabase-start-bind-retry.sh --after-failed-start "$RUNNER_TEMP/supabase-start.log" supabase start`);
    }
    expect((body().match(/uses: docker\/login-action@/g) ?? []).length).toBe(setups.length);
    expect((body().match(/run: docker logout ghcr\.io/g) ?? []).length).toBe(setups.length);
    expect(body()).not.toMatch(/SUPABASE_INTERNAL_IMAGE_REGISTRY/);
  });
});
describe("CI-REGISTRY: every Supabase-starting job pre-pulls its images BY DIGEST with a bounded back-off and a verified registry fallback", () => {
  const stepsOf = (body: string) => body.split(/\n(?=      - )/);
  const NAME = /^      - name: Pre-pull Supabase images \(bounded back-off; ghcr, then ECR or Docker Hub, by digest\)\n/;
  const prepulls = (body: string) => stepsOf(body).filter((s) => NAME.test(s));
  const code = (s: string) => s.replace(/^\s*#.*$/gm, "");
  const excludeOf = (s: string) => s.match(/\n          EXCLUDE='([^']*)'\n/)?.[1];
  const startExclude = (s: string) => s.match(/\n        run: supabase start(?: -x ([^ \n]+))? 2>&1/)?.[1] ?? "";
  const TABLE = JSON.parse(readFileSync(".github/supabase-image-digests.json", "utf8")) as {
    cli: string; images: Record<string, string>; no_fallback: string[]; verified_equal_on: Record<string, string[]>;
  };
  const FIXTURE = readFileSync("tests/ci/fixtures/supabase-cli-2.102.0-embedded-images.txt", "utf8").trim().split("\n");
  function violations(step: string): string[] {
    const v: string[] = [];
    const c = code(step);
    if (!/\n        continue-on-error: true\n        timeout-minutes: 20\n        shell: bash\n        run: \|\n/.test(step)) v.push("not non-fatal/bounded (continue-on-error + 20 min + bash)");
    if (!c.includes("set +e")) v.push("missing set +e");
    const pulls = c.split("\n").filter((l) => /\bdocker pull\b/.test(l));
    if (pulls.length !== 2) v.push(`expected exactly 2 pull sites (primary, fallback), found ${pulls.length}`);
    for (const l of pulls) if (!/@\$D"/.test(l)) v.push(`pull not by digest: ${l.trim()}`);
    if (!c.includes(`D="$(jq -r --arg k "$IMG" '.images[$k] // empty' "$TABLE")"`)) v.push("digest not read from the table");
    if (!c.includes("is not in the digest table; left to the stack start")) v.push("an image missing from the table is not left to the start");
    if (!c.includes(`docker image inspect --format '{{json .RepoDigests}}' "$base@$D" 2> /dev/null | grep -q "@$D"`)) v.push("no digest comparison of the fallback");
    if (!c.includes('docker rmi "$base@$D"')) v.push("a mismatching fallback is not removed");
    const tags = c.match(/\bdocker tag\b/g) ?? [];
    if (tags.length !== 1) v.push(`expected exactly 1 docker tag, found ${tags.length}`);
    if (!c.includes('if [ -n "$ref" ] && docker tag "$ref" "ghcr.io/supabase/$IMG"; then')) v.push("the tag is not guarded by a verified reference");
    if (c.indexOf("docker tag") < c.indexOf(`grep -q "@$D"`)) v.push("tag before the digest comparison");
    const src = c.match(/for base in ([^;]+); do/)?.[1];
    if (src !== "public.ecr.aws/supabase/$NAME docker.io/supabase/$NAME ${ORIG:+docker.io/${ORIG%%:*}}") v.push(`unexpected fallback sources: ${src}`);
    if (!c.includes('vector|logflare) echo "no fallback for $NAME')) v.push("vector/logflare are not excluded from the fallback");
    if (!c.includes(`[ "$cli_v" != "$(jq -r '.cli' "$TABLE")" ]`)) v.push("no CLI version check against the table");
    if (/scripts\/|\bbash scripts|\bnpm |\bnpx |\bnode |\.sh\b|docker login|secrets\.|GITHUB_TOKEN/.test(c)) v.push("repo code or a credential reference in a credential-holding step");
    return v;
  }
  const real = [...prepulls(CI), ...prepulls(NIGHTLY)];
  it.each([["ci.yml", () => CI, 7], ["nightly.yml", () => NIGHTLY, 1]])("%s: one pre-pull per setup-cli, directly after the login, with the same exclusions as the start that follows it", (_n, body, count) => {
    const all = stepsOf(body());
    const pre = prepulls(body());
    expect(pre.length).toBe(count);
    expect(pre.length).toBe(all.filter((s) => /uses: supabase\/setup-cli@/.test(s)).length);
    for (const p of pre) {
      const at = all.indexOf(p);
      expect(all[at - 1], "directly after the login").toMatch(/uses: docker\/login-action@/);
      expect(excludeOf(p), "EXCLUDE equals the following start's -x list").toBe(startExclude(all[at + 1]));
    }
  });
  it("the pre-pull bodies are identical across jobs except the exclusion list (and nightly's condition)", () => {
    const norm = (s: string) => s.replace(/EXCLUDE='[^']*'/, "EXCLUDE='…'").replace(/\n        if: matrix\.needs_supabase/, "");
    expect(new Set(real.map(norm)).size).toBe(1);
  });
  it("every real pre-pull satisfies the supply-chain contract", () => {
    expect(real.length).toBe(8);
    for (const s of real) expect(violations(s)).toEqual([]);
  });
  describe("negative controls: each weakening of the contract is caught", () => {
    const base = real[0];
    const mutate = (from: string, to: string) => {
      expect(base, `fixture anchor present: ${from}`).toContain(from);
      return base.replace(from, to);
    };
    it.each([
      ["a fallback pull by mutable tag", () => mutate('docker pull -q "$base@$D"', 'docker pull -q "$base:${IMG#*:}"')],
      ["no digest comparison before tagging", () => mutate('2> /dev/null | grep -q "@$D"; then ref=', "2> /dev/null | cat; then ref=")],
      ["a mismatching fallback is kept", () => mutate('docker rmi "$base@$D"', "true")],
      ["an unconditional re-tag", () => mutate('if [ -n "$ref" ] && docker tag "$ref" "ghcr.io/supabase/$IMG"; then', 'if docker tag "$base" "ghcr.io/supabase/$IMG"; then')],
      ["an extra, unreviewed source", () => mutate("${ORIG:+docker.io/${ORIG%%:*}}", "${ORIG:+docker.io/${ORIG%%:*}} registry.example/evil/$NAME")],
      ["a cross-publisher source in a different form", () => mutate("docker.io/supabase/$NAME ${ORIG", "docker.io/supabase/$NAME docker.io/$ORIG ${ORIG")],
      ["vector/logflare allowed a fallback", () => mutate('vector|logflare) echo "no fallback for $NAME', 'nothing) echo "no fallback for $NAME')],
      ["no check that the table matches the CLI", () => mutate(`[ "$cli_v" != "$(jq -r '.cli' "$TABLE")" ]`, "false")],
      ["a digest not read from the table", () => mutate(`D="$(jq -r --arg k "$IMG" '.images[$k] // empty' "$TABLE")"`, `D="$IMG"`)],
      ["a checked-out script in the credential-holding step", () => mutate("set +e", "set +e\n          bash scripts/ci/x.sh")],
    ])("%s", (_label, make) => {
      expect(violations(make()).length).toBeGreaterThan(0);
    });
  });
  describe("the digest table", () => {
    it("is valid, for the pinned CLI, lists exactly the images the CLI's embedded list names, and every digest is a sha256", () => {
      const keys = FIXTURE.map((l) => {
        const m = l.match(/^FROM (\S+) AS (\w+)$/);
        expect(m, l).not.toBeNull();
        return m![1].split("/").pop()!;
      }).sort();
      expect(Object.keys(TABLE.images).sort()).toEqual(keys);
      for (const [k, d] of Object.entries(TABLE.images)) expect(d, k).toMatch(/^sha256:[0-9a-f]{64}$/);
      expect(TABLE.cli).toBe("2.102.0");
      for (const body of [CI, NIGHTLY]) {
        const versions = [...body.matchAll(/uses: supabase\/setup-cli@[^\n]*\n        with:\n(?:\s+#[^\n]*\n)*\s+version: ([0-9.]+)/g)].map((m) => m[1]);
        expect(versions.length).toBeGreaterThan(0);
        for (const ver of versions) expect(ver, "setup-cli version equals the table's CLI").toBe(TABLE.cli);
      }
    });
    it("the workflow's alias list equals the aliases of the CLI's embedded list (drift check)", () => {
      const fixtureAliases = FIXTURE.map((l) => l.match(/ AS (\w+)$/)![1]).sort();
      for (const s of real) {
        const alt = code(s).match(/AS \(([a-z|]+)\)\$'/)?.[1].split("|").sort();
        expect(alt).toEqual(fixtureAliases);
      }
    });
    it("vector and logflare are listed as never-fallback, matching the step", () => {
      expect([...TABLE.no_fallback].sort()).toEqual(["logflare", "vector"]);
      for (const s of real) expect(code(s)).toContain('vector|logflare) echo "no fallback for $NAME');
    });
    it("every image that may use a fallback has at least one independent source recorded as byte-identical", () => {
      for (const [k, srcs] of Object.entries(TABLE.verified_equal_on)) {
        if (TABLE.no_fallback.includes(k.split(":")[0])) continue;
        expect(srcs.length, k).toBeGreaterThanOrEqual(1);
      }
    });
  });
  it("the bind-retry step, the logout and the direct start are unchanged", () => {
    for (const body of [CI, NIGHTLY]) {
      const n = (body.match(/uses: supabase\/setup-cli@/g) ?? []).length;
      expect((body.match(/run: docker logout ghcr\.io/g) ?? []).length).toBe(n);
      expect((body.match(/scripts\/ci\/supabase-start-bind-retry\.sh --after-failed-start/g) ?? []).length).toBe(n);
    }
  });
});
describe("HON-62: the WebKit time-input job is separate, scoped and never required", () => {
  type Step = { name?: string; id?: string; if?: string; uses?: string; run?: string; with?: Record<string, string>; env?: Record<string, string>; "timeout-minutes"?: number };
  type Job = { name?: string; needs?: string | string[]; if?: string; "timeout-minutes"?: number; steps: Step[] };
  const jobs = (yaml.load(CI) as { jobs: Record<string, Job> }).jobs;
  const job = jobs["webkit-hon-62"];
  const CONFIG = readFileSync("playwright.config.ts", "utf8");
  it("exists, and neither the aggregator nor any other job depends on it", () => {
    expect(job, "webkit-hon-62 job").toBeDefined();
    expect(job.name).toMatch(/not required/);
    for (const [name, other] of Object.entries(jobs)) {
      const needs = [other.needs ?? []].flat();
      expect(needs, `${name} must not need webkit-hon-62`).not.toContain("webkit-hon-62");
    }
  });
  it("runs when the HON-62 spec is selected, and on extended / full-matrix runs", () => {
    expect(job.needs).toEqual(["changes", "records-preflight", "validate"]);
    expect(job.if).toContain("contains(needs.changes.outputs.browser_specs, 'e2e/availability-hours-editor.spec.ts')");
    expect(job.if).toContain("needs.changes.outputs.browser_extended == 'true'");
    expect(job.if).toContain("needs.changes.outputs.full_matrix_required == 'true'");
  });
  it("runs for a payment-spec-only change (Codex P2: browser groups map only e2e/ specs), and not for an unrelated path", async () => {
    // @ts-expect-error - .mjs utility ships without type declarations
    const { classify } = await import("../../scripts/classify-changes.mjs");
    const paymentSpec = classify(["e2e-payment/quick-checkout-payment.spec.ts"]) as Record<string, unknown>;
    expect(paymentSpec.payment).toBe(true);
    expect(paymentSpec.webkit_surface).toBe(true);
    expect(paymentSpec.full_matrix_required).toBe(false);
    expect(job.if).toContain("needs.changes.outputs.webkit_surface == 'true'");
    expect(job.if).not.toContain("needs.changes.outputs.payment == 'true'");
    expect((classify(["lib/billing/stripe-webhook.ts"]) as Record<string, unknown>).webkit_surface).toBe(false);
    const unrelated = classify(["docs/README.md"]) as Record<string, unknown>;
    expect(unrelated.payment).toBe(false);
    expect(unrelated.full_matrix_required).toBe(false);
    expect(CI).toMatch(/payment: \$\{\{ steps\.classify\.outputs\.payment \}\}/);
    expect(CI).toMatch(/webkit_surface: \$\{\{ steps\.classify\.outputs\.webkit_surface \}\}/);
  });
  it("runs only the scoped WebKit projects, which exist only under HONE_E2E_WEBKIT=1", () => {
    const e2e = job.steps.filter((st) => /npx playwright test\b/.test(st.run ?? ""));
    expect(e2e).toHaveLength(2);
    expect(e2e[0].run).toBe("npx playwright test e2e/availability-hours-editor.spec.ts e2e/webkit-time-input-key-probe.spec.ts e2e/finish-appointment-mobile.spec.ts e2e/fett-photos-touch-floor.spec.ts --project=webkit-hon-62 --project=webkit-cln-006");
    expect(e2e[1].run).toBe("npx playwright test --config playwright.payment.config.ts e2e-payment/quick-checkout-payment.spec.ts --project=webkit-cln-006-payment --output=test-results-payment");
    expect(e2e[1].if).toBe("${{ !cancelled() }}");
    for (const st of e2e) expect(st.env?.HONE_E2E_WEBKIT).toBe("1");
    expect(JSON.stringify(e2e[1].env)).not.toMatch(/STRIPE|RUN_ID/);
    const code = CI.split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");
    expect((code.match(/HONE_E2E_WEBKIT/g) ?? []).length).toBe(2);
    expect(NIGHTLY).not.toMatch(/HONE_E2E_WEBKIT/);
    expect(CONFIG).toContain('{ name: "chromium", use: { ...devices["Desktop Chrome"] } },');
    expect(CONFIG).toContain('use: { ...devices["Desktop Safari"], bypassCSP: true },');
    expect(CONFIG).toMatch(/process\.env\.HONE_E2E_WEBKIT === "1"\s*\?\s*\[\s*\{\s*name: "webkit-hon-62",\s*testMatch: \/\(availability-hours-editor\|webkit-time-input-key-probe\)\\\.spec\\\.ts\$\/,/);
    expect(CONFIG).toContain('name: "webkit-cln-006",');
    expect(CONFIG).toContain("testMatch: /(finish-appointment-mobile|fett-photos-touch-floor)\\.spec\\.ts$/,");
    expect(CONFIG).toContain("grep: /aftercare warning keyboard stays contained|every photo control measures at least 44px/,");
    const PAY = readFileSync("playwright.payment.config.ts", "utf8");
    expect(PAY).toMatch(/\.\.\.\(process\.env\.HONE_E2E_WEBKIT === "1"\s*\?\s*\{\s*projects: \[[\s\S]*?\]\s*,?\s*\}\s*:\s*\{\}\)/);
    expect((PAY.match(/projects:/g) ?? []).length).toBe(1);
    expect(PAY).toContain('name: "webkit-cln-006-payment",');
    expect(PAY).toContain("grep: /keyboard reaches native details and wraps/,");
  });
  it("the shared WebKit helper is used only on the WebKit path, and its handler is the availability spec's, byte for byte", () => {
    const HELPER = readFileSync("e2e/helpers/webkit-localhost.ts", "utf8");
    const SPEC = readFileSync("e2e/availability-hours-editor.spec.ts", "utf8");
    const fn = (text: string) => text.slice(text.indexOf("async function withoutHttpsUpgrade("), text.indexOf("\n}\n", text.indexOf("async function withoutHttpsUpgrade(")) + 3);
    expect(fn(HELPER).length).toBeGreaterThan(300);
    expect(fn(HELPER)).toBe(fn(SPEC));
    const FLOWS = readFileSync("e2e/helpers/flows.ts", "utf8");
    expect(FLOWS).toContain("const webkit = isWebKit(page);\n  if (webkit) await installWebkitLocalhostFix(page.context());\n  await page.goto(\"/login\");");
    expect(FLOWS).toContain("if (webkit) await followMagicLinkWebkit(page, link);\n  else await page.goto(link);");
    expect(HELPER).toContain('page.context().browser()?.browserType().name() === "webkit"');
    expect(HELPER).toContain("await page.context().request.get(link);");
    expect(HELPER).not.toMatch(/page\.goto\(link\)/);
  });
  it("the CLN-006 cases the WebKit projects select exist on production and still carry the keyboard assertions", () => {
    const finish = readFileSync("e2e/finish-appointment-mobile.spec.ts", "utf8");
    const touch = readFileSync("e2e/fett-photos-touch-floor.spec.ts", "utf8");
    const pay = readFileSync("e2e-payment/quick-checkout-payment.spec.ts", "utf8");
    expect(finish).toContain("aftercare warning keyboard stays contained and Escape restores opener without side effects");
    expect(touch).toContain("every photo control measures at least 44px, upload panel through preview");
    expect(pay).toContain("keyboard reaches native details and wraps");
    for (const src of [finish, touch, pay]) expect(src).toContain("focusOutsideDialog(");
  });
  it("installs WebKit's system packages through the bounded script, under its own .deb key", () => {
    const deps = job.steps.filter((st) => (st.run ?? "").includes("scripts/ci/playwright-system-deps.sh"));
    expect(deps).toHaveLength(1);
    expect(deps[0].run).toBe("bash scripts/ci/playwright-system-deps.sh webkit");
    expect(deps[0]["timeout-minutes"]).toBe(6);
    expect(job.steps.some((st) => st.run === "npx playwright install webkit")).toBe(true);
    const keys = job.steps.filter((st) => st.with?.path === "~/apt-debs").map((st) => st.with?.key);
    expect(keys).toEqual([
      "pw-webkit-debs-${{ steps.img.outputs.id }}-${{ steps.pw.outputs.version }}",
      "pw-webkit-debs-${{ steps.img.outputs.id }}-${{ steps.pw.outputs.version }}",
    ]);
    expect(job.steps.some((st) => st.with?.path === "~/.cache/ms-playwright")).toBe(false);
  });
  it("the spec strips the https-upgrade headers in WebKit only, never fetches auth hops, and continues redirects", () => {
    const SPEC = readFileSync("e2e/availability-hours-editor.spec.ts", "utf8");
    expect(SPEC).toMatch(/test\.beforeEach\(async \(\{ context, browserName \}\) => \{\s*if \(browserName !== "webkit"\) return;\s*await context\.route\("\*\*\/\*", withoutHttpsUpgrade\);/);
    expect((SPEC.match(/context\.route\(/g) ?? []).length).toBe(1);
    expect(SPEC).toContain('if (request.resourceType() !== "document" || request.method() !== "GET") return route.fallback();');
    expect(SPEC).toContain('if (url.origin !== APP_ORIGIN || url.pathname.startsWith("/auth/")) return route.fallback();');
    expect(SPEC).toContain("route.fetch({ maxRedirects: 0 })");
    expect(SPEC).toContain("if (response.status() >= 300 && response.status() < 400) return route.continue();");
    expect(SPEC).not.toContain("route.fulfill({ response })");
    expect(SPEC).toContain('if (browserName !== "webkit") return loginAsOwner(page, seed);');
    expect(SPEC).toContain("await page.context().request.get(link);");
    expect(SPEC).not.toMatch(/page\.goto\(link\)/);
    expect((SPEC.match(/await signIn\(page, browserName\);/g) ?? []).length).toBe(7);
    expect((SPEC.match(/loginAsOwner\(/g) ?? []).length).toBe(1);
    expect(SPEC).toContain(
      [
        "async function typeMondayChromium(page: Page, opens: Locator, closes: Locator) {",
        "  // Keyboard only: focus the field and type into its segments (en-US hh mm",
        "  // AM/PM in both Chromium and WebKit).",
        "  await opens.focus();",
        '  await page.keyboard.type("0830AM");',
        "  await closes.focus();",
        '  await page.keyboard.type("0445PM");',
        '  await expect(opens).toHaveValue("08:30");',
        '  await expect(closes).toHaveValue("16:45");',
        "}",
      ].join("\n"),
    );
    expect(SPEC).toContain('await (browserName === "webkit" ? enterMondayWebKit(opens, closes) : typeMondayChromium(page, opens, closes));');
    const webkitEntry = SPEC.slice(SPEC.indexOf("async function enterMondayWebKit("), SPEC.indexOf("\n}\n", SPEC.indexOf("async function enterMondayWebKit(")));
    expect(webkitEntry).toContain('type: "engine-limit"');
    expect(webkitEntry).toMatch(/opens\.fill\("08:30"\);[\s\S]*closes\.fill\("16:45"\);/);
    expect(webkitEntry).not.toMatch(/keyboard\./);
    expect(SPEC).not.toMatch(/test\.(fixme|skip)\(/);
    expect(SPEC.slice(SPEC.indexOf("enterMondayWebKit(opens, closes) : typeMondayChromium"))).toContain('getByRole("button", { name: /^Save$/ })');
  });
  it("the key-delivery probe keeps running in the WebKit project, is WebKit-only and asserts delivery, never engine behaviour", () => {
    const probe = readFileSync("e2e/webkit-time-input-key-probe.spec.ts", "utf8");
    expect(probe).toMatch(/test\.skip\(\(\{ browserName \}\) => browserName !== "webkit"/);
    expect(probe).not.toMatch(/toHaveValue|toBe\("0[78]:/);
    expect(probe).toContain('console.log("HON62-PROBE "');
    expect(CONFIG).toMatch(/testMatch: \/\(availability-hours-editor\|webkit-time-input-key-probe\)\\\.spec\\\.ts\$\//);
  });
  it("no required check is weakened or renamed: the aggregator's name and needs are exactly production's, and only webkit-hon-62 is a new job", () => {
    const agg = jobs["browser-e2e"] as Job;
    expect(agg.name).toBe("browser e2e (local stack)");
    expect(agg.needs).toEqual(["changes", "browser-e2e-shard", "canonical-record"]);
    expect(Object.keys(jobs).sort()).toEqual(
      ["browser-e2e", "browser-e2e-shard", "canonical-record", "changes", "db-integration", "google-browser-e2e", "mobile-completion-e2e", "payment-browser-e2e", "postmerge-proof", "records-preflight", "storage-photos", "validate", "webkit-hon-62"].sort(),
    );
    for (const [name, def] of Object.entries(jobs)) {
      const needs = ([] as string[]).concat((def as Job).needs ?? []);
      expect(needs, `${name} must not need webkit-hon-62`).not.toContain("webkit-hon-62");
    }
  });
  it("its hard timeout exceeds the ~10 min target plus the bounded 6 min install", () => {
    expect(job["timeout-minutes"]).toBeGreaterThan(10 + 6);
  });
});
describe("E-GAPS: the storage photo job is separate, storage-backed and never required", () => {
  const STORAGE_SPECS = [
    "e2e/fett-photos-thumbnail-recovery.spec.ts",
    "e2e/treatment-image-upload-formats.spec.ts",
    "e2e/fett-client-portrait.spec.ts",
    "e2e/fett-photo-labels.spec.ts",
    "e2e/fett-photo-privacy.spec.ts",
    "e2e/fett-photo-upload-retry.spec.ts",
  ];
  const DB_FILE = "tests/db/treatment-image-signed-url-route.db.test.ts";
  const start = CI.indexOf("\n  storage-photos:\n");
  const rest = CI.slice(start + 1);
  const next = rest.slice(1).search(/^ {2}[a-z0-9_-]+:$/m);
  const JOB = next === -1 ? rest : rest.slice(0, next + 1);
  const code = (text: string) => text.split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");
  it("exists, is named not required, and no job (the aggregator included) needs it", () => {
    expect(start, "storage-photos job").toBeGreaterThan(-1);
    expect(JOB).toContain("    name: storage photos (not required)\n");
    expect(CI).not.toMatch(/needs:[^\n]*storage-photos/);
    expect(CI).not.toMatch(/^ {6}- storage-photos$/m);
    expect(code(CI.replace(JOB, ""))).not.toMatch(/storage-photos/);
  });
  it("starts Supabase WITH storage-api, and every other start still excludes it", () => {
    const starts = code(CI).match(/supabase start -x [a-z,-]+/g) ?? [];
    const own = code(JOB).match(/supabase start -x [a-z,-]+/g) ?? [];
    expect(own).toEqual([
      "supabase start -x studio,imgproxy,realtime,edge-runtime,logflare,vector",
      "supabase start -x studio,imgproxy,realtime,edge-runtime,logflare,vector",
    ]);
    expect(starts.filter((x) => !x.endsWith(",storage-api"))).toHaveLength(own.length);
  });
  it("fails on a missing storage-api before the DB file or the specs could self-skip", () => {
    const pre = JOB.indexOf("curl -fsS http://127.0.0.1:54321/storage/v1/version");
    expect(pre).toBeGreaterThan(-1);
    expect(pre).toBeLessThan(JOB.indexOf("npx vitest run"));
    expect(pre).toBeLessThan(JOB.indexOf("npx playwright test"));
  });
  it("runs exactly the storage-dependent DB file and the storage specs, each spec bypassing CSP in the test browser only", () => {
    expect(code(JOB).match(/npx vitest run[^\n]*/g) ?? []).toEqual([
      `npx vitest run --config vitest.db.config.ts ${DB_FILE}`,
    ]);
    expect(readFileSync(DB_FILE, "utf8")).toMatch(/describe\.skipIf\(!STORAGE_UP\)/);
    const runs = code(JOB).match(/npx playwright test[^\n]*/g) ?? [];
    expect(runs).toEqual([`npx playwright test ${STORAGE_SPECS.join(" ")} --project=chromium`]);
    for (const spec of STORAGE_SPECS) {
      expect(readFileSync(spec, "utf8"), spec).toMatch(/test\.use\(\{ bypassCSP: true\b/);
    }
  });
  it("Playwright is fully prepared before the fallible DB step, and neither test step hides the other (Codex P2 4368722781)", () => {
    const steps = JOB.split(/\n(?=      - )/);
    const at = (needle: string) => steps.findIndex((s) => s.includes(needle));
    const db = at("npx vitest run");
    const e2e = at("npx playwright test");
    for (const prep of [
      "require('@playwright/test/package.json').version",
      "path: ~/.cache/ms-playwright",
      "run: npx playwright install chromium",
      "run: bash scripts/ci/playwright-system-deps.sh",
    ]) {
      expect(at(prep), prep).toBeGreaterThan(-1);
      expect(at(prep), `${prep} runs before the DB step`).toBeLessThan(db);
    }
    expect(steps[at("run: bash scripts/ci/playwright-system-deps.sh")]).toMatch(/^ {8}id: pw_sys$/m);
    expect(db).toBeLessThan(e2e);
    expect(steps[db]).toMatch(/^ {8}if: \$\{\{ !cancelled\(\) && steps\.storage_up\.outcome == 'success' \}\}$/m);
    expect(steps[e2e]).toMatch(
      /^ {8}if: \$\{\{ !cancelled\(\) && steps\.storage_up\.outcome == 'success' && steps\.pw_sys\.outcome == 'success' \}\}$/m,
    );
  });
  it("its hard timeout exceeds the ~10 min target", () => {
    const t = Number(/^ {4}timeout-minutes: (\d+)$/m.exec(JOB)?.[1]);
    expect(t).toBeGreaterThan(10);
  });
});
describe("nightly / manual full matrix", () => {
  it("runs on a schedule and on demand", () => {
    expect(NIGHTLY).toMatch(/schedule:/);
    expect(NIGHTLY).toMatch(/cron: "0 7 \* \* \*"/);
    expect(NIGHTLY).toMatch(/workflow_dispatch:/);
  });
  it("covers every lane PR CI may skip", () => {
    for (const lane of [
      "typecheck / lint / build / unit / safety gates",
      "full migration chain + db/rls integration",
      "core browser e2e",
      "payment e2e (fake stripe)",
      "mobile completion e2e",
      "google e2e (fake google)",
    ]) {
      expect(NIGHTLY, `nightly must cover: ${lane}`).toContain(lane);
    }
  });
  it("does not fail fast — one broken lane must not hide the others", () => {
    expect(NIGHTLY).toMatch(/fail-fast: false/);
  });
  it("cancels superseded nightly runs", () => {
    expect(NIGHTLY).toMatch(/cancel-in-progress: true/);
  });
  it("only starts Supabase and browsers for lanes that need them", () => {
    expect(NIGHTLY).toMatch(/if: matrix\.needs_supabase/);
    expect(NIGHTLY).toMatch(/if: matrix\.needs_browsers/);
    expect(NIGHTLY).toMatch(/needs_supabase: false/);
  });
  it("caches Playwright browsers and uploads traces only on failure", () => {
    expect(NIGHTLY).toMatch(/Cache Playwright browsers/);
    expect(NIGHTLY).toMatch(/if: failure\(\) && matrix\.needs_browsers/);
  });
  it("pins the Supabase CLI to the grants-parity version", () => {
    expect(NIGHTLY).toMatch(/version: 2\.102\.0/);
  });
});
describe("canonical migration state", () => {
  const state = JSON.parse(
    execFileSync("node", ["scripts/migration-state.mjs", "--json"], { encoding: "utf8" }),
  );
  it("derives the repository max from filenames", () => {
    expect(state.repo_migration_max).toMatch(/^\d{4}$/);
    expect(state.repo_migration_max_number).toBe(Number(state.repo_migration_max));
  });
  it("derives the next free number, skipping permanently-skipped slots", () => {
    expect(state.next_free_migration_number).toBe(state.repo_migration_max_number + 1);
    expect(state.permanently_skipped).toContain("0158");
    expect(state.versions).not.toContain("0158");
  });
  it("declares hosted state in exactly one canonical record", () => {
    expect(existsSync("docs/production/migration-state.json")).toBe(true);
    const rec = JSON.parse(readFileSync("docs/production/migration-state.json", "utf8"));
    expect(rec.hosted_migration_max).toMatch(/^\d{4}$/);
    expect(state.hosted_migration_max).toBe(rec.hosted_migration_max);
  });
  it("no test hard-codes a repository migration max any more", () => {
    const offenders = execFileSync(
      "bash",
      [
        "-lc",
        String.raw`grep -rlE 'expect\((nums\[nums\.length - 1\]|maxNum)\)\.toBe\(' tests/ 2>/dev/null | grep -v 'tests/ci/ci-config.test.ts' || true`,
      ],
      { encoding: "utf8" },
    )
      .split("\n")
      .filter(Boolean);
    expect(
      offenders,
      "import isRepoMax/versionsAbove from tests/migrations/helpers/migration-state instead",
    ).toEqual([]);
  });
  it("no test carries a hand-maintained 'trip on the next migration' regex", () => {
    const offenders = execFileSync(
      "bash",
      [
        "-lc",
        String.raw`grep -rlE '\^01\(6\[[0-9]-9\]' tests/ 2>/dev/null | grep -v 'tests/ci/ci-config.test.ts' || true`,
      ],
      { encoding: "utf8" },
    )
      .split("\n")
      .filter(Boolean);
    expect(offenders).toEqual([]);
  });
});
describe("pre-push verification", () => {
  const SCRIPT = readFileSync("scripts/verify-prepush.mjs", "utf8");
  it("is wired as an npm script", () => {
    const pkg = JSON.parse(readFileSync("package.json", "utf8"));
    expect(pkg.scripts["verify:prepush"]).toBe("node scripts/verify-prepush.mjs");
  });
  it("checks every required condition", () => {
    expect(SCRIPT).toMatch(/status", "--porcelain/);
    expect(SCRIPT).toMatch(/diff", "HEAD"/);
    expect(SCRIPT).toMatch(/diff", "--check"/);
    expect(SCRIPT).toMatch(/conflict markers/i);
    expect(SCRIPT).toMatch(/NOT in the commit/);
  });
  it("installs no global Git hook", () => {
    expect(SCRIPT).not.toMatch(/core\.hooksPath|\.git\/hooks|husky/);
  });
  it("is documented in the contributor instructions", () => {
    const claude = readFileSync("CLAUDE.md", "utf8");
    expect(claude).toMatch(/verify:prepush/);
    expect(claude).toMatch(/git diff HEAD --exit-code/);
    expect(claude).toMatch(/git add -A/);
  });
});
describe("CI-HARDEN-01B — supply chain and least privilege", () => {
  const WORKFLOWS: readonly Workflow[] = readWorkflowDir();
  const CHECKOUT_ACTION = "actions/checkout";
  const checkoutCount = (sources: readonly Workflow[]) =>
    allUses(sources).filter((u) => canonicalActionIdentity(u.value) === CHECKOUT_ACTION).length;
  it("the YAML parser is present and functioning", () => {
    const doc = yaml.load('jobs:\n  j:\n    steps:\n      - "uses" : a/b@c\n');
    expect(executableUses("probe", doc).map((u) => u.value)).toEqual(["a/b@c"]);
  });
  it("every workflow parses as YAML", () => {
    expect(parseAll(WORKFLOWS).filter((w) => w.error).map((w) => `${w.file}: ${w.error}`)).toEqual([]);
  });
  function unpinnedRefViolations(sources: readonly Workflow[]): string[] {
    return allUses(sources)
      .filter((u) => !isImmutableRef(u.value))
      .map((u) => `${u.file} ${u.where}: ${u.value} is not pinned to a 40-character SHA`);
  }
  it("every action reference is pinned to a commit SHA", () => {
    expect(allUses(WORKFLOWS).length, "no workflow declares an action at all").toBeGreaterThan(0);
    expect(unpinnedRefViolations(WORKFLOWS)).toEqual([]);
  });
  function annotationViolations(sources: readonly Workflow[]): string[] {
    const bad: string[] = [];
    for (const { file, body, doc } of parseAll(sources)) {
      const semantic = executableUses(file, doc).map((u) => u.value).sort();
      const lines = usesLines(file, body);
      const textual = lines.map((l) => l.value).sort();
      if (JSON.stringify(semantic) !== JSON.stringify(textual)) {
        bad.push(
          `${file}: the annotation scan sees ${JSON.stringify(textual)} but the parser executes ` +
            `${JSON.stringify(semantic)} — the text scan cannot be trusted to carry the annotation check`,
        );
        continue;
      }
      for (const l of lines) {
        if (l.value.startsWith("./")) continue;
        if (!/^v\d+\.\d+\.\d+$/.test(l.annotation ?? "")) {
          bad.push(`${file}:${l.line}: ${l.value} has no # vX.Y.Z annotation`);
        }
      }
    }
    return bad;
  }
  it("every pinned ref carries a trailing version comment", () => {
    expect(allUses(WORKFLOWS).length, "no workflow declares an action at all").toBeGreaterThan(0);
    expect(annotationViolations(WORKFLOWS)).toEqual([]);
  });
  function persistCredentialViolations(sources: readonly Workflow[]): string[] {
    const bad: string[] = [];
    for (const u of allUses(sources)) {
      if (canonicalActionIdentity(u.value) !== CHECKOUT_ACTION) continue;
      if (u.with === null || !("persist-credentials" in u.with)) {
        bad.push(
          `${u.file} ${u.where}: checkout sets no persist-credentials input, so the token is persisted by default`,
        );
        continue;
      }
      const v = u.with["persist-credentials"];
      if (v !== false) {
        bad.push(
          `${u.file} ${u.where}: persist-credentials is ${JSON.stringify(v)}, not the boolean false`,
        );
      }
    }
    return bad;
  }
  it("every checkout refuses to persist the token", () => {
    expect(checkoutCount(WORKFLOWS), "no checkout was found to judge").toBeGreaterThan(0);
    expect(persistCredentialViolations(WORKFLOWS)).toEqual([]);
  });
  function permissionViolations(sources: readonly Workflow[]): string[] {
    const bad: string[] = [];
    for (const { file, doc } of parseAll(sources)) {
      if (!isRecord(doc)) {
        bad.push(`${file}: is not a YAML mapping`);
        continue;
      }
      const top = doc.permissions;
      if (!isRecord(top) || Object.keys(top).length !== 1 || top.contents !== "read") {
        bad.push(
          `${file}: top-level permissions is ${JSON.stringify(top ?? null)}, not exactly { contents: read }`,
        );
      }
      const blocks: [string, unknown][] = [["permissions", doc.permissions]];
      if (isRecord(doc.jobs)) {
        for (const [job, node] of Object.entries(doc.jobs)) {
          if (isRecord(node) && node.permissions !== undefined) {
            blocks.push([`jobs.${job}.permissions`, node.permissions]);
          }
        }
      }
      for (const [where, block] of blocks) {
        if (typeof block === "string" && block !== "read-all") {
          bad.push(`${file} ${where}: grants a write scope — ${block}`);
        } else if (isRecord(block)) {
          for (const [scope, level] of Object.entries(block)) {
            if (level === "write") bad.push(`${file} ${where}: grants a write scope — ${scope}: write`);
          }
        }
      }
    }
    return bad;
  }
  it("every workflow declares contents: read and grants nothing wider", () => {
    expect(permissionViolations(WORKFLOWS)).toEqual([]);
  });
  const SANCTIONED_LOGIN = "docker/login-action@dbcb813823bdd20940b903addbd779551569679f";
  function isSanctionedGhcrLogin(job: unknown, step: unknown): boolean {
    if (!isRecord(job) || !isRecord(step) || !isRecord(step.with)) return false;
    const perms = job.permissions;
    if (!isRecord(perms) || Object.keys(perms).sort().join(",") !== "contents,packages") return false;
    if (perms.contents !== "read" || perms.packages !== "read") return false;
    if (step.uses !== SANCTIONED_LOGIN) return false;
    if (Object.keys(step).some((k) => !["name", "if", "uses", "with"].includes(k))) return false;
    const w = step.with;
    return Object.keys(w).sort().join(",") === "password,registry,username" &&
      w.registry === "ghcr.io" && w.username === "${{ github.actor }}" && w.password === "${{ secrets.GITHUB_TOKEN }}";
  }
  const PROOF_IF = "${{ github.event_name == 'push' && needs.changes.result == 'success' && needs.changes.outputs.docs_only != 'true' }}";
  function isSanctionedProofStep(job: unknown, step: unknown): boolean {
    if (!isRecord(job) || !isRecord(step) || !isRecord(step.env)) return false;
    const perms = job.permissions;
    if (!isRecord(perms) || Object.keys(perms).sort().join(",") !== "actions,contents,pull-requests") return false;
    if (perms.contents !== "read" || perms.actions !== "read" || perms["pull-requests"] !== "read") return false;
    if (job.if !== PROOF_IF) return false;
    const steps = Array.isArray(job.steps) ? job.steps : [];
    if (steps.some((s) => isRecord(s) && typeof s.uses === "string" && !s.uses.startsWith("actions/upload-artifact@"))) return false;
    if (Object.keys(step).some((k) => !["name", "id", "continue-on-error", "env", "run"].includes(k))) return false;
    if (step.env.PROOF_READ_TOKEN !== "${{ github.token }}") return false;
    const others = Object.entries(step.env).filter(([k]) => k !== "PROOF_READ_TOKEN").map(([, v]) => String(v)).join("\n");
    if (/token/i.test(others)) return false;
    const run = typeof step.run === "string" ? step.run : "";
    return !/\bmethod\b/i.test(run) && !/\b(POST|PUT|PATCH|DELETE)\b/.test(run);
  }
  function withoutSanctionedLogins(doc: unknown): unknown {
    if (!isRecord(doc) || !isRecord(doc.jobs)) return doc;
    const jobs: Record<string, unknown> = {};
    for (const [k, job] of Object.entries(doc.jobs)) {
      jobs[k] = isRecord(job) && Array.isArray(job.steps)
        ? { ...job, steps: job.steps.map((s) => isSanctionedGhcrLogin(job, s) && isRecord(s) && isRecord(s.with)
            ? { ...s, with: { ...s.with, password: "<sanctioned ghcr.io token>" } }
            : isSanctionedProofStep(job, s) && isRecord(s) && isRecord(s.env)
              ? { ...s, env: { ...s.env, PROOF_READ_TOKEN: "<sanctioned post-merge proof token>" } }
              : s) }
        : job;
    }
    return { ...doc, jobs };
  }
  function writeCredentialViolations(sources: readonly Workflow[]): string[] {
    const bad: string[] = [];
    for (const { file, doc: parsed } of parseAll(sources)) {
      const doc = withoutSanctionedLogins(parsed);
      const strings = taggedStrings(doc);
      const text = strings.map((s) => s.value).join("\n");
      if (/GITHUB_TOKEN/.test(text)) bad.push(`${file}: uses GITHUB_TOKEN`);
      if (/\bgithub\s*\.\s*token\b|\bgithub\s*\[\s*['"]token['"]\s*\]/i.test(text)) bad.push(`${file}: uses github.token outside the sanctioned post-merge proof step`);
      if (/\bgit (push|tag)\b/.test(text)) bad.push(`${file}: pushes`);
      if (/\bgh (pr|release|issue|api)\b/.test(text)) bad.push(`${file}: calls a gh write`);
      const found = new Set<string>();
      for (const { key, value } of strings) {
        const scan = extractGithubExpressions(value);
        for (const partial of scan.unterminated) {
          bad.push(`${file}: unterminated GitHub expression — ${partial.trim()}`);
        }
        const bodies = scan.expressions;
        if (key === "if" && bodies.length === 0 && scan.unterminated.length === 0) bodies.push(value);
        for (const expr of bodies) {
          if (expressionReferencesSecrets(expr)) found.add(expr.trim());
        }
      }
      for (const expr of [...found].sort()) {
        bad.push(`${file}: references the secrets context — ${expr}`);
      }
      if (isRecord(doc) && isRecord(doc.jobs)) {
        for (const [job, node] of Object.entries(doc.jobs)) {
          if (isRecord(node) && node.secrets !== undefined) {
            bad.push(`${file} jobs.${job}.secrets: passes secrets to a called workflow`);
          }
        }
      }
    }
    return bad;
  }
  it("no workflow writes to GitHub, which is what makes the opt-out safe", () => {
    expect(writeCredentialViolations(WORKFLOWS)).toEqual([]);
  });
  it("D7b: the sanctioned ghcr.io login is exempt only in its exact shape", () => {
    const LOGIN = [
      "      - name: login",
      `        uses: ${SANCTIONED_LOGIN} # v4.6.0`,
      "        with:",
      "          registry: ghcr.io",
      "          username: ${{ github.actor }}",
      "          password: ${{ secrets.GITHUB_TOKEN }}",
    ];
    const wf = (perms: string[], login: string[]): Workflow => [
      "probe.yml",
      ["permissions:", "  contents: read", "jobs:", "  j:", "    runs-on: ubuntu-latest", ...perms,
        "    steps:", ...login].join("\n"),
    ];
    const READ_PKGS = ["    permissions:", "      contents: read", "      packages: read"];
    expect(JSON.stringify(parseAll([wf(READ_PKGS, LOGIN)])[0].doc)).toContain("secrets.GITHUB_TOKEN");
    expect(writeCredentialViolations([wf(READ_PKGS, LOGIN)])).toEqual([]);
    expect(writeCredentialViolations([wf([], LOGIN)]).length).toBeGreaterThan(0);
    expect(writeCredentialViolations([wf([...READ_PKGS, "      pull-requests: read"], LOGIN)]).length).toBeGreaterThan(0);
    expect(writeCredentialViolations([wf(READ_PKGS, LOGIN.map((l) => l.replace("secrets.GITHUB_TOKEN", "secrets.DEPLOY_PAT")))]).length).toBeGreaterThan(0);
    expect(writeCredentialViolations([wf(READ_PKGS, LOGIN.map((l) => l.replace("registry: ghcr.io", "registry: docker.io")))]).length).toBeGreaterThan(0);
    expect(writeCredentialViolations([wf(READ_PKGS, LOGIN.map((l) => l.replace(SANCTIONED_LOGIN, "docker/login-action@0000000000000000000000000000000000000000")))]).length).toBeGreaterThan(0);
    expect(writeCredentialViolations([wf(READ_PKGS, [...LOGIN, "        env:", "          X: ${{ secrets.GITHUB_TOKEN }}"])]).length).toBeGreaterThan(0);
    const withIf = [LOGIN[0], "        if: secrets.DEPLOY_PAT != ''", ...LOGIN.slice(1)];
    expect(writeCredentialViolations([wf(READ_PKGS, withIf)]).join("\n")).toMatch(/DEPLOY_PAT/);
    const withName = [LOGIN[0].replace("login", "login ${{ secrets.DEPLOY_PAT }}"), ...LOGIN.slice(1)];
    expect(writeCredentialViolations([wf(READ_PKGS, withName)]).join("\n")).toMatch(/DEPLOY_PAT/);
  });
  it("HON-73: the post-merge proof token is exempt only in its exact shape", () => {
    const STEP = [
      "      - name: proof",
      "        id: proof",
      "        continue-on-error: true",
      "        env:",
      "          PROOF_READ_TOKEN: ${{ github.token }}",
      "          PROOF_SHA: ${{ github.sha }}",
      "        run: node --input-type=module -e 1",
    ];
    const PERMS = ["    permissions:", "      contents: read", "      actions: read", "      pull-requests: read"];
    const IF = [`    if: ${PROOF_IF}`];
    const wf = (head: string[], steps: string[]): Workflow => [
      "probe.yml",
      ["permissions:", "  contents: read", "jobs:", "  j:", "    runs-on: ubuntu-latest", ...head, "    steps:", ...steps].join("\n"),
    ];
    expect(writeCredentialViolations([wf([...IF, ...PERMS], STEP)])).toEqual([]);
    expect(writeCredentialViolations([wf(PERMS, STEP)]).join("\n"), "on every event").toMatch(/github\.token/);
    expect(writeCredentialViolations([wf(IF, STEP)]).join("\n"), "no job-level scopes").toMatch(/github\.token/);
    expect(writeCredentialViolations([wf([...IF, ...PERMS, "      checks: read"], STEP)]).join("\n"), "a fourth scope").toMatch(/github\.token/);
    expect(writeCredentialViolations([wf([...IF, ...PERMS.map((l) => l.replace("actions: read", "packages: read"))], STEP)]).join("\n"), "another scope").toMatch(/github\.token/);
    expect(writeCredentialViolations([wf([...IF, ...PERMS], STEP.map((l) => l.replace("node --input-type=module -e 1", "curl -X POST https://api.github.com/x")))]).join("\n"), "a write verb").toMatch(/github\.token/);
    expect(writeCredentialViolations([wf([...IF, ...PERMS], [...STEP, "        with:", "          x: y"])]).join("\n"), "an extra step key").toMatch(/github\.token/);
    expect(writeCredentialViolations([wf([...IF, ...PERMS], ["      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1", "        with:", "          persist-credentials: false", ...STEP])]).join("\n"), "a checkout in the job").toMatch(/github\.token/);
    expect(writeCredentialViolations([wf([...IF, ...PERMS], STEP.map((l) => l.replace("PROOF_READ_TOKEN", "OTHER")))]).join("\n"), "another env name").toMatch(/github\.token/);
    expect(writeCredentialViolations([wf([...IF, ...PERMS], [...STEP, "      - name: second", "        env:", "          T: ${{ github.token }}", "        run: true"])]).join("\n"), "a second step").toMatch(/github\.token/);
    expect(writeCredentialViolations([wf([], ["      - run: echo ${{ github['token'] }}"])]).join("\n"), "index spelling").toMatch(/github\.token/);
  });
  const SETUP_CLI_SHA = "ab058987d8d6c725971f6cf9d0b5c98467e30bd1";
  const SETUP_CLI_TAG = "v1.7.1";
  const SETUP_CLI_VERSION = "2.102.0";
  const SETUP_CLI_USES = 9;
  const SETUP_CLI_ACTION = "supabase/setup-cli";
  function setupCliViolations(sources: readonly Workflow[]): string[] {
    const bad: string[] = [];
    const uses = allUses(sources).filter((u) => canonicalActionIdentity(u.value) === SETUP_CLI_ACTION);
    if (uses.length !== SETUP_CLI_USES) {
      bad.push(`${uses.length} setup-cli uses, expected ${SETUP_CLI_USES}`);
    }
    for (const u of uses) {
      const ref = u.value.slice(u.value.lastIndexOf("@") + 1);
      if (ref !== SETUP_CLI_SHA) {
        bad.push(`${u.file} ${u.where}: ref ${ref} is not the vetted ${SETUP_CLI_TAG} commit`);
      }
      const version = u.with?.["version"];
      if (version !== SETUP_CLI_VERSION) {
        const shown =
          version === undefined ? "(absent)" : typeof version === "string" ? version : JSON.stringify(version);
        bad.push(
          `${u.file} ${u.where}: CLI version ${shown} is not the grants-parity pin ${SETUP_CLI_VERSION}`,
        );
      }
    }
    for (const { file, body, doc } of parseAll(sources)) {
      const executed = executableUses(file, doc).filter(
        (u) => canonicalActionIdentity(u.value) === SETUP_CLI_ACTION,
      ).length;
      const lines = usesLines(file, body).filter((l) => canonicalActionIdentity(l.value) === SETUP_CLI_ACTION);
      if (lines.length !== executed) {
        bad.push(
          `${file}: ${lines.length} setup-cli lines but ${executed} executed — the text scan cannot be ` +
            `trusted to carry the annotation check`,
        );
        continue;
      }
      for (const l of lines) {
        if (l.annotation !== SETUP_CLI_TAG) {
          bad.push(
            `${file}:${l.line}: annotation ${JSON.stringify(l.annotation ?? "(none)")} does not report ${SETUP_CLI_TAG}`,
          );
        }
      }
    }
    return bad;
  }
  it("every supabase/setup-cli use is the vetted v1.7.1 commit on the grants-parity CLI", () => {
    expect(setupCliViolations(WORKFLOWS)).toEqual([]);
  });
  const withMutatedCi = (from: string, to: string): Workflow[] => {
    const out = WORKFLOWS.map(([name, body]): Workflow =>
      name === "ci.yml" ? [name, body.replace(from, to)] : [name, body],
    );
    expect(
      out.map(([, body]) => body).join("\n"),
      `negative control needs "${from}" in ci.yml`,
    ).not.toEqual(WORKFLOWS.map(([, body]) => body).join("\n"));
    return out;
  };
  const UNAPPROVED_SHA = "0123456789abcdef0123456789abcdef01234567";
  it("RED: a setup-cli ref moved off the vetted commit is refused", () => {
    const violations = setupCliViolations(
      withMutatedCi(`setup-cli@${SETUP_CLI_SHA}`, `setup-cli@${UNAPPROVED_SHA}`),
    );
    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatch(/is not the vetted v1\.7\.1 commit/);
  });
  it("RED: a setup-cli annotation claiming another major is refused", () => {
    const violations = setupCliViolations(
      withMutatedCi(`${SETUP_CLI_SHA} # ${SETUP_CLI_TAG}`, `${SETUP_CLI_SHA} # v3.0.0`),
    );
    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatch(/annotation "v3\.0\.0" does not report v1\.7\.1/);
  });
  it("RED: a setup-cli step on another CLI version is refused", () => {
    const violations = setupCliViolations(
      withMutatedCi(`version: ${SETUP_CLI_VERSION}`, "version: 2.103.0"),
    );
    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatch(/CLI version 2\.103\.0 is not the grants-parity pin/);
  });
  it("the checkout count across the workflow directory is the reviewed one", () => {
    expect(
      checkoutCount(WORKFLOWS),
      "9 in ci.yml (the aggregator has none; canonical-record added by #825 6215529089; storage-photos by E-GAPS; webkit-hon-62 by HON-62; records-preflight by CI-COST-02) + 1 in nightly.yml + 1 in restore-drill.yml (DR-01A)",
    ).toBe(13);
  });
  function supplyChainViolations(sources: readonly Workflow[]): string[] {
    return [
      ...unpinnedRefViolations(sources),
      ...annotationViolations(sources),
      ...persistCredentialViolations(sources),
      ...permissionViolations(sources),
      ...writeCredentialViolations(sources),
      ...setupCliViolations(sources),
    ];
  }
  const COMPLIANT = [
    "name: Future",
    "on: push",
    "permissions:",
    "  contents: read",
    "jobs:",
    "  scan:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1",
    "        with:",
    "          persist-credentials: false",
  ];
  const synthetic = (name: string, lines: string[]): Workflow => [name, lines.join("\n") + "\n"];
  const variant = (name: string, from: string, to: string): Workflow => {
    const lines = COMPLIANT.map((l) => l.replace(from, to));
    expect(lines, `control needs "${from}" in the compliant baseline`).not.toEqual(COMPLIANT);
    return synthetic(name, lines);
  };
  it("control 4: the real workflow directory alone is GREEN", () => {
    expect(supplyChainViolations(WORKFLOWS)).toEqual([]);
  });
  it("the compliant baseline is GREEN, so each RED below is attributable", () => {
    expect(supplyChainViolations([...WORKFLOWS, synthetic("future.yaml", COMPLIANT)])).toEqual([]);
  });
  it("control 1 RED: a future security.yaml with a floating actions/checkout@v4", () => {
    const hostile = variant(
      "security.yaml",
      "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1",
      "actions/checkout@v4",
    );
    expect(supplyChainViolations([...WORKFLOWS, hostile])).toContain(
      "security.yaml jobs.scan.steps[0].uses: actions/checkout@v4 is not pinned to a 40-character SHA",
    );
  });
  it("control 2 RED: a future .yaml file with persist-credentials: true", () => {
    const hostile = variant("future.yaml", "persist-credentials: false", "persist-credentials: true");
    expect(supplyChainViolations([...WORKFLOWS, hostile])).toContain(
      "future.yaml jobs.scan.steps[0].uses: persist-credentials is true, not the boolean false",
    );
  });
  it("control 3 RED: a future workflow granting contents: write", () => {
    const hostile = variant("wide.yml", "  contents: read", "  contents: write");
    const violations = supplyChainViolations([...WORKFLOWS, hostile]);
    expect(violations).toContain("wide.yml permissions: grants a write scope — contents: write");
    expect(violations.join("\n")).toMatch(/wide\.yml: top-level permissions is .* not exactly \{ contents: read \}/);
  });
  it("controls 5 and 6: the enumeration takes every .yml and .yaml, and nothing else", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "hone-workflow-universe-"));
    try {
      writeFileSync(path.join(dir, "b.yml"), "name: B\n", "utf8");
      writeFileSync(path.join(dir, "a.yaml"), "name: A\n", "utf8");
      writeFileSync(path.join(dir, "README.md"), "# not a workflow\n", "utf8");
      writeFileSync(path.join(dir, "notes.txt"), "not a workflow\n", "utf8");
      writeFileSync(path.join(dir, "ci.yml.bak"), "name: stale\n", "utf8");
      mkdirSync(path.join(dir, "nested.yml"));
      const found = readWorkflowDir(dir);
      expect(found).toEqual([
        ["a.yaml", "name: A\n"],
        ["b.yml", "name: B\n"],
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("a workflow is enrolled in every guard merely by existing in the directory", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "hone-workflow-enrol-"));
    try {
      for (const [name, body] of WORKFLOWS) writeFileSync(path.join(dir, name), body, "utf8");
      expect(supplyChainViolations(readWorkflowDir(dir)), "the copy must start GREEN").toEqual([]);
      writeFileSync(
        path.join(dir, "security.yaml"),
        [
          "name: Security",
          "on: push",
          "permissions:",
          "  contents: write",
          "jobs:",
          "  scan:",
          "    runs-on: ubuntu-latest",
          "    steps:",
          "      - uses: actions/checkout@v4",
          "        with:",
          "          persist-credentials: true",
          "      - run: git push origin HEAD",
        ].join("\n") + "\n",
        "utf8",
      );
      const enrolled = readWorkflowDir(dir);
      expect(enrolled.map(([name]) => name)).toContain("security.yaml");
      const violations = supplyChainViolations(enrolled);
      const reported = violations.filter((v) => v.startsWith("security.yaml"));
      expect(reported.join("\n")).toMatch(/is not pinned to a 40-character SHA/);
      expect(reported.join("\n")).toMatch(/persist-credentials is true, not the boolean false/);
      expect(reported.join("\n")).toMatch(/grants a write scope/);
      expect(reported.join("\n")).toMatch(/top-level permissions is .* not exactly \{ contents: read \}/);
      expect(reported.join("\n")).toMatch(/pushes/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  const PINNED_CHECKOUT = "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1";
  const USES_LINE = `      - uses: ${PINNED_CHECKOUT}`;
  const withUsesLine = (name: string, replacement: string): Workflow => {
    expect(COMPLIANT.filter((l) => l === USES_LINE), "baseline holds exactly one uses line").toHaveLength(1);
    return synthetic(name, COMPLIANT.map((l) => (l === USES_LINE ? replacement : l)));
  };
  const KEY_SHAPES: [string, string][] = [
    ["uses:", "uses:"],
    ["uses : (space before the colon)", "uses :"],
    ['"uses": (double-quoted key)', '"uses":'],
    ["'uses': (single-quoted key)", "'uses':"],
  ];
  it("the text regex this replaced was blind to three of the four key shapes", () => {
    const LEGACY = /uses: \S+/;
    const blind = KEY_SHAPES.filter(([, key]) => !LEGACY.test(`      - ${key} actions/checkout@v4`));
    expect(blind.map(([label]) => label)).toEqual([
      "uses : (space before the colon)",
      '"uses": (double-quoted key)',
      "'uses': (single-quoted key)",
    ]);
    for (const [, key] of KEY_SHAPES) {
      const doc = yaml.load(["jobs:", "  j:", "    steps:", `      - ${key} actions/checkout@v4`].join("\n"));
      expect(executableUses("probe", doc).map((u) => u.value)).toEqual(["actions/checkout@v4"]);
    }
  });
  for (const [label, key] of KEY_SHAPES) {
    it(`control A4 GREEN: a correctly pinned ref written as ${label}`, () => {
      const ok = withUsesLine("future.yaml", `      - ${key} ${PINNED_CHECKOUT}`);
      expect(supplyChainViolations([...WORKFLOWS, ok])).toEqual([]);
    });
    it(`control A1-A3 RED: a mutable actions/checkout@v4 written as ${label}`, () => {
      const hostile = withUsesLine("security.yaml", `      - ${key} actions/checkout@v4`);
      expect(supplyChainViolations([...WORKFLOWS, hostile])).toContain(
        "security.yaml jobs.scan.steps[0].uses: actions/checkout@v4 is not pinned to a 40-character SHA",
      );
    });
  }
  it("a `uses` that is only input DATA is not treated as an executable action", () => {
    const doc = yaml.load(
      ["jobs:", "  j:", "    steps:", `      - uses: ${PINNED_CHECKOUT.split(" ")[0]}`,
       "        with:", "          uses: not-an-action@v1"].join("\n"),
    );
    expect(executableUses("probe", doc).map((u) => u.value)).toEqual([PINNED_CHECKOUT.split(" ")[0]]);
  });
  const checkoutWorkflow = (...steps: string[][]): string[] => [
    "name: Future",
    "on: push",
    "permissions:",
    "  contents: read",
    "jobs:",
    "  scan:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    ...steps.flat(),
  ];
  const OPTED_OUT = [`      - uses: ${PINNED_CHECKOUT}`, "        with:", "          persist-credentials: false"];
  const MASKED = [`      - uses: ${PINNED_CHECKOUT}`, "        # persist-credentials: false"];
  const NO_OPT_OUT = "masked.yaml jobs.scan.steps[0].uses: checkout sets no persist-credentials input, so the token is persisted by default";
  it("the count comparison this replaced was satisfied by the COMMENT alone", () => {
    const [, body] = synthetic("masked.yaml", checkoutWorkflow(MASKED));
    const checkouts = (body.match(/uses: actions\/checkout@/g) ?? []).length;
    const optOuts = (body.match(/persist-credentials: false/g) ?? []).length;
    expect(checkouts).toBe(1);
    expect(optOuts, "the comment supplied the count").toBe(1);
    expect(checkouts === optOuts, "so the legacy guard read GREEN").toBe(true);
    expect(persistCredentialViolations([synthetic("masked.yaml", checkoutWorkflow(MASKED))])).toEqual([
      NO_OPT_OUT,
    ]);
  });
  it("control B1 GREEN: a checkout with persist-credentials: false", () => {
    expect(supplyChainViolations([...WORKFLOWS, synthetic("future.yaml", checkoutWorkflow(OPTED_OUT))])).toEqual([]);
  });
  it("control B2 RED: a checkout missing the input, with a comment naming it", () => {
    expect(supplyChainViolations([...WORKFLOWS, synthetic("masked.yaml", checkoutWorkflow(MASKED))])).toContain(
      NO_OPT_OUT,
    );
  });
  it("control B3 RED: two checkouts, one opted out and one not", () => {
    const mixed = synthetic("mixed.yaml", checkoutWorkflow(OPTED_OUT, [`      - uses: ${PINNED_CHECKOUT}`]));
    const violations = persistCredentialViolations([mixed]);
    expect(violations).toEqual([
      "mixed.yaml jobs.scan.steps[1].uses: checkout sets no persist-credentials input, so the token is persisted by default",
    ]);
  });
  it("control B4 RED: every value that is not the boolean false", () => {
    const cases: [string, string][] = [
      ["true", "true"],
      ['"true"', '"true"'],
      ['"false"', '"false"'],
      ["(empty)", ""],
      ["null", "null"],
      ["no", "no"],
    ];
    for (const [label, value] of cases) {
      const wf = synthetic(
        "value.yaml",
        checkoutWorkflow([`      - uses: ${PINNED_CHECKOUT}`, "        with:", `          persist-credentials: ${value}`]),
      );
      expect(persistCredentialViolations([wf]), `persist-credentials: ${label} must be refused`).toHaveLength(1);
    }
    for (const value of ["false", "False", "FALSE"]) {
      const wf = synthetic(
        "value.yaml",
        checkoutWorkflow([`      - uses: ${PINNED_CHECKOUT}`, "        with:", `          persist-credentials: ${value}`]),
      );
      expect(persistCredentialViolations([wf]), `persist-credentials: ${value} is the opt-out`).toEqual([]);
    }
  });
  it("the property-access regex this replaced saw only one of the three spellings", () => {
    const LEGACY = /secrets\.[A-Z_]/;
    const spellings = ["secrets.DEPLOY_PAT", "secrets['DEPLOY_PAT']", 'secrets["DEPLOY_PAT"]'];
    expect(spellings.filter((e) => LEGACY.test(e))).toEqual(["secrets.DEPLOY_PAT"]);
    expect(spellings.filter(expressionReferencesSecrets)).toEqual(spellings);
  });
  it("spacing and casing do not change which context is referenced", () => {
    for (const expr of [
      "secrets.DEPLOY_PAT",
      "secrets . DEPLOY_PAT",
      "secrets['DEPLOY_PAT']",
      'secrets[ "DEPLOY_PAT" ]',
      "SECRETS.DEPLOY_PAT",
      "toJSON(secrets)",
    ]) {
      expect(expressionReferencesSecrets(expr), expr).toBe(true);
    }
  });
  it("something that merely shares the name is NOT the context", () => {
    for (const expr of [
      " needs.build.outputs.secrets ", // a property, reached through a dot
      " env.MY_SECRETS ", // a longer identifier
      " format('no secrets here') ", // a string literal
      " github.sha ", // control 6: an ordinary expression
    ]) {
      expect(expressionReferencesSecrets(expr), expr).toBe(false);
    }
  });
  const SECRET_SITES: [string, string[]][] = [
    ["control 1 — env, dot access", ["        env:", "          TOKEN: ${{ secrets.DEPLOY_PAT }}"]],
    ["control 2 — env, single-quoted bracket", ["        env:", "          TOKEN: ${{ secrets['DEPLOY_PAT'] }}"]],
    ["control 3 — with, double-quoted bracket", ['          token: ${{ secrets["DEPLOY_PAT"] }}']],
    ["an if: condition, which needs no braces at all", ["        if: secrets.DEPLOY_PAT != ''"]],
    [
      "control 4 — a SHA-PINNED third-party action handed the secret",
      [
        "      - uses: owner/action@1111111111111111111111111111111111111111 # v1.0.0",
        "        with:",
        "          token: ${{ secrets.DEPLOY_PAT }}",
      ],
    ],
  ];
  for (const [label, extra] of SECRET_SITES) {
    it(`RED: a secrets reference in ${label}`, () => {
      const hostile = synthetic("leaky.yaml", [...COMPLIANT, ...extra]);
      const violations = supplyChainViolations([...WORKFLOWS, hostile]);
      expect(violations.join("\n")).toMatch(/leaky\.yaml: references the secrets context/);
      expect(unpinnedRefViolations([hostile]), "the refs are pinned").toEqual([]);
      expect(annotationViolations([hostile]), "the refs are annotated").toEqual([]);
      expect(permissionViolations([hostile]), "the token is read-only").toEqual([]);
    });
  }
  it("control 5 GREEN: a COMMENT naming the secrets context is not a reference", () => {
    const commented = synthetic("commented.yaml", [
      ...COMPLIANT,
      "        # never use ${{ secrets.DEPLOY_PAT }} here",
    ]);
    expect(supplyChainViolations([...WORKFLOWS, commented])).toEqual([]);
    expect(CI + NIGHTLY, "the real workflows mention secrets in prose").toMatch(/No secrets/);
  });
  it("control 6 GREEN: an ordinary expression is untouched", () => {
    const ordinary = synthetic("ordinary.yaml", [
      ...COMPLIANT,
      "        env:",
      "          SHA: ${{ github.sha }}",
      "        if: github.ref == 'refs/heads/main'",
    ]);
    expect(supplyChainViolations([...WORKFLOWS, ordinary])).toEqual([]);
  });
  it("RED: `secrets: inherit` hands every secret on without an expression", () => {
    const inheriting = synthetic("inherit.yaml", [
      "name: Caller",
      "on: push",
      "permissions:",
      "  contents: read",
      "jobs:",
      "  call:",
      "    uses: owner/repo/.github/workflows/x.yml@1111111111111111111111111111111111111111 # v1.0.0",
      "    secrets: inherit",
    ]);
    expect(supplyChainViolations([...WORKFLOWS, inheriting])).toContain(
      "inherit.yaml jobs.call.secrets: passes secrets to a called workflow",
    );
  });
  it("control 7: a future .yaml with a secrets reference is refused by existing", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "hone-workflow-secret-"));
    try {
      for (const [name, body] of WORKFLOWS) writeFileSync(path.join(dir, name), body, "utf8");
      expect(supplyChainViolations(readWorkflowDir(dir)), "the copy must start GREEN").toEqual([]);
      writeFileSync(
        path.join(dir, "deploy.yaml"),
        [...COMPLIANT, "        env:", "          TOKEN: ${{ secrets['DEPLOY_PAT'] }}"].join("\n") + "\n",
        "utf8",
      );
      expect(supplyChainViolations(readWorkflowDir(dir)).join("\n")).toMatch(
        /deploy\.yaml: references the secrets context/,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  const APPROVED_CHECKOUT_SHA = "3d3c42e5aac5ba805825da76410c181273ba90b1";
  const oneStep = (ref: string, rest: string[] = []): string[] => [
    "name: Future",
    "on: push",
    "permissions:",
    "  contents: read",
    "jobs:",
    "  scan:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    `      - uses: ${ref} # v7.0.1`,
    ...rest,
  ];
  const OPT_OUT = ["        with:", "          persist-credentials: false"];
  it("identity control 4: canonicalActionIdentity folds the identifier, and only the identifier", () => {
    for (const written of [
      `Actions/checkout@${APPROVED_CHECKOUT_SHA}`,
      `actions/CHECKOUT@${APPROVED_CHECKOUT_SHA}`,
      `ACTIONS/CHECKOUT@${APPROVED_CHECKOUT_SHA}`,
    ]) {
      expect(canonicalActionIdentity(written), written).toBe(CHECKOUT_ACTION);
    }
    expect(canonicalActionIdentity(`Supabase/Setup-Cli@${SETUP_CLI_SHA}`)).toBe(SETUP_CLI_ACTION);
    expect(canonicalActionIdentity("./.github/actions/Foo")).toBeNull();
    expect(canonicalActionIdentity("../Shared/Action")).toBeNull();
    expect(canonicalActionIdentity("docker://Alpine:3")).toBeNull();
    expect(isImmutableRef(`actions/checkout@${APPROVED_CHECKOUT_SHA.toUpperCase()}`)).toBe(false);
  });
  it("the case-preserving comparison this replaced did not see a mixed-case checkout", () => {
    const legacyActionOf = (v: string) => v.slice(0, v.lastIndexOf("@") + 1 || undefined).replace(/@$/, "");
    const ref = `Actions/checkout@${APPROVED_CHECKOUT_SHA}`;
    expect(legacyActionOf(ref) === CHECKOUT_ACTION, "the old comparison saw no checkout").toBe(false);
    expect(canonicalActionIdentity(ref)).toBe(CHECKOUT_ACTION);
  });
  it("identity control 1 RED: Actions/checkout with no persist-credentials", () => {
    const hostile = synthetic("cased.yaml", oneStep(`Actions/checkout@${APPROVED_CHECKOUT_SHA}`));
    expect(persistCredentialViolations([hostile])).toEqual([
      "cased.yaml jobs.scan.steps[0].uses: checkout sets no persist-credentials input, so the token is persisted by default",
    ]);
  });
  it("identity control 2: ACTIONS/CHECKOUT is recognised as a checkout and counted", () => {
    const shouty = synthetic("shouty.yaml", oneStep(`ACTIONS/CHECKOUT@${APPROVED_CHECKOUT_SHA}`, OPT_OUT));
    expect(checkoutCount([shouty]), "it reaches the reviewed checkout total").toBe(1);
    expect(persistCredentialViolations([shouty]), "and its opt-out is honoured").toEqual([]);
    expect(supplyChainViolations([...WORKFLOWS, shouty])).toEqual([]);
  });
  it("identity control 3: Supabase/Setup-Cli is held to the vetted v1.7.1 / 2.102.0 contract", () => {
    const cased = synthetic(
      "cli.yaml",
      oneStep(`Supabase/Setup-Cli@${SETUP_CLI_SHA}`, ["        with:", "          version: 2.103.0"]),
    );
    const violations = setupCliViolations([...WORKFLOWS, cased]).join("\n");
    expect(violations).toMatch(/10 setup-cli uses, expected 9/);
    expect(violations).toMatch(/cli\.yaml jobs\.scan\.steps\[0\]\.uses: CLI version 2\.103\.0 is not the grants-parity pin 2\.102\.0/);
  });
  it("extractGithubExpressions does not end an expression at a }} inside a literal", () => {
    expect(extractGithubExpressions("${{ format('}}', secrets.DEPLOY_PAT) }}").expressions).toEqual([
      " format('}}', secrets.DEPLOY_PAT) ",
    ]);
    expect(extractGithubExpressions('${{ format("}}", secrets.DEPLOY_PAT) }}').expressions).toEqual([
      ' format("}}", secrets.DEPLOY_PAT) ',
    ]);
    expect(extractGithubExpressions("${{ format('it''s }}', secrets.X) }}").expressions).toEqual([
      " format('it''s }}', secrets.X) ",
    ]);
    expect(extractGithubExpressions("a ${{ github.sha }} b ${{ github.ref }}").expressions).toEqual([
      " github.sha ",
      " github.ref ",
    ]);
  });
  it("the non-greedy match this replaced truncated before the credential", () => {
    const LEGACY = /\$\{\{([\s\S]*?)\}\}/;
    const adversarial = "${{ format('}}', secrets.DEPLOY_PAT) }}";
    expect(LEGACY.exec(adversarial)?.[1], "it stopped at the } inside the literal").toBe(" format('");
    expect(expressionReferencesSecrets(" format('")).toBe(false);
    expect(extractGithubExpressions(adversarial).expressions.some(expressionReferencesSecrets)).toBe(true);
  });
  it("expression control 7: an unterminated expression is reported, never partly inspected", () => {
    const scan = extractGithubExpressions("${{ secrets.DEPLOY_PAT");
    expect(scan.expressions).toEqual([]);
    expect(scan.unterminated).toEqual(["${{ secrets.DEPLOY_PAT"]);
    const broken = synthetic("broken.yaml", [...COMPLIANT, "        env:", '          TOKEN: "${{ secrets.DEPLOY_PAT"']);
    expect(supplyChainViolations([...WORKFLOWS, broken])).toContain(
      "broken.yaml: unterminated GitHub expression — ${{ secrets.DEPLOY_PAT",
    );
  });
  it("expression control 5 GREEN: a string literal naming the context is not a reference", () => {
    expect(expressionReferencesSecrets(" format('secrets.DEPLOY_PAT') ")).toBe(false);
    expect(expressionReferencesSecrets(" format('}}', secrets.DEPLOY_PAT) ")).toBe(true);
    const quoted = synthetic("quoted.yaml", [
      ...COMPLIANT,
      "        env:",
      "          NOTE: \"${{ format('secrets.DEPLOY_PAT') }}\"",
    ]);
    expect(supplyChainViolations([...WORKFLOWS, quoted])).toEqual([]);
  });
  const ADVERSARIAL: [string, string][] = [
    ["expression control 3 — a single-quoted literal holding the delimiter", "${{ format('}}', secrets.DEPLOY_PAT) }}"],
    ["expression control 4 — a double-quoted literal holding the delimiter", '${{ format("}}", secrets.DEPLOY_PAT) }}'],
  ];
  for (const [label, expr] of ADVERSARIAL) {
    it(`RED: ${label}`, () => {
      const hostile = synthetic("leaky.yaml", [...COMPLIANT, "        env:", `          TOKEN: ${JSON.stringify(expr)}`]);
      expect(supplyChainViolations([...WORKFLOWS, hostile]).join("\n")).toMatch(
        /leaky\.yaml: references the secrets context/,
      );
    });
  }
  it("expression control 8: the adversarial form is refused in a future .yaml by existing", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "hone-workflow-adversarial-"));
    try {
      for (const [name, body] of WORKFLOWS) writeFileSync(path.join(dir, name), body, "utf8");
      expect(supplyChainViolations(readWorkflowDir(dir)), "the copy must start GREEN").toEqual([]);
      writeFileSync(
        path.join(dir, "ship.yaml"),
        [...COMPLIANT, "        env:", "          TOKEN: \"${{ format('}}', secrets.DEPLOY_PAT) }}\""].join("\n") + "\n",
        "utf8",
      );
      expect(supplyChainViolations(readWorkflowDir(dir)).join("\n")).toMatch(
        /ship\.yaml: references the secrets context/,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("the guarded universe IS the workflow directory, not a list in this file", () => {
    const onDisk = readdirSync(WORKFLOW_DIR)
      .filter((name) => /\.ya?ml$/.test(name))
      .sort();
    expect(onDisk.length, "the workflow directory is empty").toBeGreaterThan(0);
    expect(WORKFLOWS.map(([name]) => name)).toEqual(onDisk);
    expect(onDisk).toEqual(expect.arrayContaining(["ci.yml", "nightly.yml"]));
  });
});
describe("browser timing diagnostic truthfulness", () => {
  function diagnostic() {
    const doc = yaml.load(CI) as { jobs: Record<string, { steps: Array<{ name?: string; if?: string; run?: string; env?: Record<string, string> }> }> };
    const step = doc.jobs["browser-e2e-shard"].steps.find(s => s.name === "Timing diagnostics");
    expect(step).toBeDefined();
    return step!;
  }
  it("keeps job status separate and binds timestamp/outcome as environment data", () => {
    const step = diagnostic();
    expect(step.if).toBe("always()");
    expect(step.env).toEqual({
      SETUP_END: "${{ steps.setup_done.outputs.at }}",
      E2E_OUTCOME: "${{ steps.e2e.outcome }}",
      JOB_STATUS: "${{ job.status }}",
    });
  });
  function runTiming(timestamp: string, outcome: string, status: string) {
    const script = diagnostic().run!.replace(/\$\{\{[\s\S]*?\}\}/g, "synthetic-fixture");
    return execFileSync("bash", ["-euo", "pipefail", "-c", 'date() { printf "1700000000\\n"; };\n' + script], {
      encoding: "utf8", env: { ...process.env, SETUP_END: timestamp, E2E_OUTCOME: outcome, JOB_STATUS: status },
    });
  }
  it.each(["", "not-a-number", "0", "-1", "0123", "1700000001", "999999999999999999999999", "1+1", "$(exit 9)"])("does not invent elapsed seconds for invalid setup timestamp %j", timestamp => {
    const output = runTiming(timestamp, "skipped", "failure");
    expect(output).toContain("test duration (s)  : unavailable");
    expect(output).not.toMatch(/test duration \(s\)  : \d/);
    expect(output).toContain("job status at timing: failure");
    expect(output).toContain("browser step outcome: skipped");
  });
  it.each(["success", "failure", "cancelled"])("retains numeric elapsed time for an executed %s browser step", outcome => {
    const output = runTiming("1699999970", outcome, outcome);
    expect(output).toContain("test duration (s)  : 30");
    expect(output).toContain(`job status at timing: ${outcome}`);
    expect(output).toContain(`browser step outcome: ${outcome}`);
    expect(output.includes("exceeded its timeout budget")).toBe(outcome === "cancelled");
  });
  it("does not report test duration when a valid setup timestamp precedes an unrun browser step", () => {
    expect(runTiming("1699999970", "skipped", "failure")).toContain("test duration (s)  : unavailable");
  });
  it.each(["", "malformed", "1700000001", "999999999999999999999999"])("rejects invalid timestamp %j even when a browser outcome exists", timestamp => {
    expect(runTiming(timestamp, "failure", "failure")).toContain("test duration (s)  : unavailable");
  });
});
describe("HON-18 existing browser job executes guarded native proof", () => {
  const doc = yaml.load(CI) as { env?: Record<string, string>; jobs: Record<string, { env?: Record<string, string>; steps: Array<Record<string, unknown>>; "timeout-minutes": string }> };
  const job = doc.jobs["browser-e2e-shard"];
  const native = job.steps.find((step) => step.id === "native3g") ?? {};
  it("keeps the synthetic gate step-local and only supplements the ordinary pass", () => {
    expect(doc.env?.HONE_SYNTHETIC_MACHINE_PROFILE).toBeUndefined();
    expect(job.env?.HONE_SYNTHETIC_MACHINE_PROFILE).toBeUndefined();
    expect((native.env as Record<string, string>).HONE_SYNTHETIC_MACHINE_PROFILE).toBe("1");
    expect(job.steps.findIndex((step) => step.id === "e2e")).toBeLessThan(job.steps.indexOf(native));
    expect(native.if).toBe("needs.changes.outputs.browser_extended == 'true' || contains(needs.changes.outputs.browser_specs, 'machine-create-mode-journey.spec.ts')");
    const budget = job["timeout-minutes"].replace(/\s+/g, "");
    expect(budget).toBe("${{(" + String(native.if).replace(/\s+/g, "") + ")&&35||19}}");
    expect(native.run).toContain("--workers=1");
    expect(native.run).toContain("--fully-parallel");
    expect(native.run).toContain("--retries=0");
    expect(native.run).toContain("--shard=${{ matrix.shard }}/${SHARD_TOTAL}");
    expect(native.run).toContain('SHARD_TOTAL="${{ needs.changes.outputs.browser_shard_total }}"');
  });
  it("reuses the ordinary pass's build only in the native step, and nowhere else", () => {
    const setters = Object.entries(doc.jobs).flatMap(([name, j]) =>
      (j.steps ?? []).filter((step) => (step.env as Record<string, string> | undefined)?.HONE_E2E_REUSE_BUILD !== undefined).map((step) => `${name}/${String(step.id)}`),
    );
    expect(setters).toEqual(["browser-e2e-shard/native3g"]);
    expect(doc.env?.HONE_E2E_REUSE_BUILD).toBeUndefined();
    expect(job.env?.HONE_E2E_REUSE_BUILD).toBeUndefined();
    expect(CI.match(/HONE_E2E_REUSE_BUILD/g)?.length).toBe(1);
    expect((native.env as Record<string, string>).HONE_E2E_REUSE_BUILD).toBe("1");
    const config = readFileSync(path.join(process.cwd(), "playwright.config.ts"), "utf8");
    expect(config).toContain('command: process.env.HONE_E2E_REUSE_BUILD === "1" ? "npm run start" : "npm run e2e:server",');
    expect(readFileSync(path.join(process.cwd(), "e2e/helpers/local-env.ts"), "utf8")).not.toContain("HONE_E2E_REUSE_BUILD");
  });
  const verification = String(native.run).match(/node --input-type=module <<'NODE'\n([\s\S]*?)\nNODE/)!;
  function check(report: unknown): string {
    if (!verification) throw new Error("native verification program missing");
    const dir = mkdtempSync(path.join(tmpdir(), "hone-native-report-"));
    const file = path.join(dir, "results.json");
    try {
      writeFileSync(file, JSON.stringify(report));
      return execFileSync(process.execPath, ["--input-type=module", "-e", verification[1]], {
        encoding: "utf8", env: { ...process.env, PLAYWRIGHT_JSON_OUTPUT_FILE: file }, stdio: "pipe",
      });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  const report = (results: Array<{ status: string }>, errors: unknown[] = []) => ({
    suites: [{ suites: [{ specs: [{ tests: [{ expectedStatus: "passed", results }] }] }] }], errors,
  });
  it("accepts a real nested passing case", () => {
    expect(check(report([{ status: "passed" }]))).toContain("1 actual passes, zero skips/retries");
  });
  const annotated = (annotations: Array<{ type: string }>, tests = 1) => ({
    suites: [{ suites: [{ specs: [{ tests: Array.from({ length: tests }, (_, i) => ({
      expectedStatus: "passed", results: [{ status: "passed" }], annotations: i === 0 ? annotations : [],
    })) }] }] }], errors: [],
  });
  it("prints how many passing cases needed an upstream reset retry, and never changes the pass condition", () => {
    expect(check(report([{ status: "passed" }]))).toContain("zero skips/retries; upstream resets retried: 0");
    expect(check(annotated([{ type: "upstream-econnreset-retry" }], 3))).toContain("3 actual passes, zero skips/retries; upstream resets retried: 1");
    expect(check(annotated([{ type: "other" }, { type: "upstream-econnreset-retry" }, { type: "upstream-econnreset-retry" }], 2)))
      .toContain("upstream resets retried: 1");
    expect(check(annotated([{ type: "other" }], 2))).toContain("upstream resets retried: 0");
    expect(() => check(report([{ status: "failed" }, { status: "passed" }]))).toThrow();
    expect(() => check(report([{ status: "passed" }, { status: "passed" }]))).toThrow();
    const failing = { suites: [{ specs: [{ tests: [{ expectedStatus: "passed", results: [{ status: "failed" }], annotations: [{ type: "upstream-econnreset-retry" }] }] }] }], errors: [] };
    expect(() => check(failing)).toThrow();
  });
  it.each(["skipped", "failed", "interrupted"])("refuses a %s native result", (status) => {
    expect(() => check(report([{ status }]))).toThrow();
  });
  it("refuses empty selection, retries and runner errors", () => {
    expect(() => check({ suites: [], errors: [] })).toThrow();
    expect(() => check(report([{ status: "failed" }, { status: "passed" }]))).toThrow();
    expect(() => check(report([{ status: "passed" }], [{ message: "synthetic runner error" }]))).toThrow();
  });
});
type Step = { name?: string; if?: string; run?: string; env?: Record<string, string> };
type Job = { name?: string; if?: string; outputs?: Record<string, string>; steps?: Step[] };
const VALIDATE_FRESHNESS =
  "${{ (github.event_name != 'pull_request' || needs.changes.outputs.production_record == 'true') && 'enforce' || 'measure' }}";
function docsConsistencyWiringFaults(doc: unknown): string[] {
  const faults: string[] = [];
  const jobs = (isRecord(doc) && isRecord(doc.jobs) ? doc.jobs : {}) as Record<string, Job>;
  const changes = jobs.changes;
  for (const k of ["docs_consistency", "docs_reader_tests"]) {
    if (changes?.outputs?.[k] !== `\${{ steps.classify.outputs.${k} }}`) faults.push(`changes job does not export ${k}`);
  }
  const unit = (jobs.validate?.steps ?? []).find((s) => s.run?.trim() === "npm test");
  if (unit?.env?.CANONICAL_FRESHNESS !== VALIDATE_FRESHNESS) faults.push("validate's freshness mode is not the one the reader step mirrors");
  const record = jobs["canonical-record"];
  if (!record) return [...faults, "canonical-record job is missing"];
  if (record.name !== "canonical production record (docs-only)") faults.push("canonical-record display name changed");
  const cond = record.if ?? "";
  for (const k of ["docs_only", "production_record", "docs_consistency"]) {
    if (!cond.includes(`needs.changes.outputs.${k}`)) faults.push(`canonical-record if: does not read ${k}`);
  }
  const steps = record.steps ?? [];
  const docs = steps.find((s) => s.run?.trim() === "npx vitest run tests/docs");
  if (!docs) faults.push("the enforced tests/docs step is missing");
  else {
    if (docs.env?.CANONICAL_FRESHNESS !== "enforce") faults.push("tests/docs step is no longer enforced");
    if (!(docs.if ?? "").includes("needs.changes.outputs.production_record")) faults.push("tests/docs step is not gated on production_record");
  }
  const readers = steps.find((s) => s.env && "DOCS_READER_TESTS" in s.env);
  if (!readers) faults.push("no step receives DOCS_READER_TESTS");
  else {
    if (readers.env!.DOCS_READER_TESTS !== "${{ needs.changes.outputs.docs_reader_tests }}") faults.push("DOCS_READER_TESTS is not the classifier output");
    if (!(readers.if ?? "").includes("needs.changes.outputs.docs_consistency")) faults.push("reader step is not gated on docs_consistency");
    const run = readers.run ?? "";
    if (run.includes("${{")) faults.push("reader step interpolates an expression into its script");
    if (!/npx vitest run "\$\{files\[@\]\}"/.test(run)) faults.push("reader step does not run the named tests");
    if (readers.env!.CANONICAL_FRESHNESS !== VALIDATE_FRESHNESS) faults.push("reader step does not use validate's freshness mode");
  }
  const aggregator = Object.values(jobs).find((j) => j.name === "browser e2e (local stack)");
  const aggEnv = (aggregator?.steps ?? []).find((s) => s.env && "RECORD_RESULT" in s.env)?.env ?? {};
  if (aggEnv.DOCS_CONSISTENCY !== "${{ needs.changes.outputs.docs_consistency }}") faults.push("the aggregator cannot require the reader run");
  return faults;
}
describe("G4 — docs-only changes run the unit tests that read them", () => {
  const doc = yaml.load(CI);
  it("ci.yml consumes docs_consistency end to end", () => {
    expect(docsConsistencyWiringFaults(doc)).toEqual([]);
  });
  it("the classifier really emits what ci.yml consumes", async () => {
    // @ts-expect-error - .mjs utility ships without type declarations
    const { classify, dependenciesFor } = await import("../../scripts/classify-changes.mjs");
    const deps = dependenciesFor() as { docReaders: Record<string, string[]> };
    const doc = Object.keys(deps.docReaders).sort()[0];
    expect(doc, "the scan names no document reader at all").toBeDefined();
    const r = classify([doc]) as Record<string, unknown>;
    expect(r.docs_consistency).toBe(true);
    expect(Array.isArray(r.docs_reader_tests) && (r.docs_reader_tests as string[]).length > 0).toBe(true);
  });
  const cut = (mutate: (jobs: Record<string, Job>) => void) => {
    const copy = structuredClone(doc) as { jobs: Record<string, Job> };
    mutate(copy.jobs);
    return docsConsistencyWiringFaults(copy);
  };
  it.each([
    ["the output dropped from the changes job", (j: Record<string, Job>) => delete j.changes.outputs!.docs_consistency, "changes job does not export docs_consistency"],
    ["the reader list dropped from the changes job", (j: Record<string, Job>) => delete j.changes.outputs!.docs_reader_tests, "changes job does not export docs_reader_tests"],
    ["the job no longer runs for docs_consistency", (j: Record<string, Job>) => {
      j["canonical-record"].if = "${{ needs.changes.outputs.docs_only == 'true' && needs.changes.outputs.production_record == 'true' }}";
    }, "canonical-record if: does not read docs_consistency"],
    ["the list interpolated into the script", (j: Record<string, Job>) => {
      const s = j["canonical-record"].steps!.find((x) => x.env && "DOCS_READER_TESTS" in x.env)!;
      s.run = 'npx vitest run ${{ needs.changes.outputs.docs_reader_tests }} "${files[@]}"';
    }, "reader step interpolates an expression into its script"],
    ["the record step no longer gated", (j: Record<string, Job>) => {
      delete j["canonical-record"].steps!.find((x) => x.run?.trim() === "npx vitest run tests/docs")!.if;
    }, "tests/docs step is not gated on production_record"],
    ["the reader step falls back to the test's enforce default", (j: Record<string, Job>) => {
      delete j["canonical-record"].steps!.find((x) => x.env && "DOCS_READER_TESTS" in x.env)!.env!.CANONICAL_FRESHNESS;
    }, "reader step does not use validate's freshness mode"],
    ["the reader step enforces on every PR", (j: Record<string, Job>) => {
      j["canonical-record"].steps!.find((x) => x.env && "DOCS_READER_TESTS" in x.env)!.env!.CANONICAL_FRESHNESS = "enforce";
    }, "reader step does not use validate's freshness mode"],
    ["validate's mode changes without the reader step", (j: Record<string, Job>) => {
      j.validate.steps!.find((x) => x.run?.trim() === "npm test")!.env!.CANONICAL_FRESHNESS = "measure";
    }, "validate's freshness mode is not the one the reader step mirrors"],
    ["the aggregator no longer requires it", (j: Record<string, Job>) => {
      const agg = Object.values(j).find((x) => x.name === "browser e2e (local stack)")!;
      delete agg.steps!.find((x) => x.env && "RECORD_RESULT" in x.env)!.env!.DOCS_CONSISTENCY;
    }, "the aggregator cannot require the reader run"],
  ] as const)("reds when %s", (_label, mutate, fault) => {
    expect(cut(mutate)).toContain(fault);
  });
  it("the reader step runs exactly the named tests and fails on an empty list", () => {
    const jobs = (doc as { jobs: Record<string, Job> }).jobs;
    const run = jobs["canonical-record"].steps!.find((x) => x.env && "DOCS_READER_TESTS" in x.env)!.run!;
    const script = run.replace("npx vitest run", "printf '[%s]\\n'");
    const exec = (list: string) => {
      try {
        return { code: 0, out: execFileSync("bash", ["-c", script], { env: { ...process.env, DOCS_READER_TESTS: list }, encoding: "utf8", stdio: "pipe" }) };
      } catch (e) {
        return { code: (e as { status: number }).status, out: "" };
      }
    };
    expect(exec("tests/a.test.ts; tests/b.test.ts")).toEqual({ code: 0, out: "[tests/a.test.ts]\n[tests/b.test.ts]\n" });
    expect(exec("").code).not.toBe(0);
    expect(exec(" ; ").code).not.toBe(0);
  });
});
describe("NODE-HEAP-01: typecheck and the webServer build keep a 4 GB Node heap", () => {
  const heap = (text: string) => Number(/--max-old-space-size=(\d+)/.exec(text)?.[1] ?? 0);
  it("the workflow-level env sets the heap, so every job inherits it", () => {
    const top = /^env:\n((?:  .*\n|\s*\n)+)/m.exec(CI)?.[1] ?? "";
    expect(heap(/^  NODE_OPTIONS: (.*)$/m.exec(top)?.[1] ?? "")).toBeGreaterThanOrEqual(4096);
  });
  it("the Build step's own NODE_OPTIONS replaces the inherited one, so it repeats the flag and keeps the font gate", () => {
    const build = /- name: Build\n[\s\S]*?\n\s+NODE_OPTIONS: (.*)\n/.exec(CI)?.[1] ?? "";
    expect(build).toMatch(/--require \.\/scripts\/block-google-fonts\.cjs/);
    expect(heap(build)).toBeGreaterThanOrEqual(4096);
  });
});
describe("runner image is explicit", () => {
  const RUNNER = "ubuntu-24.04";
  it("every job in every workflow runs on the pinned image, never a -latest label", () => {
    const bad: string[] = [];
    const workflows = readWorkflowDir();
    expect(workflows.length, "no workflow found").toBeGreaterThan(0);
    for (const [name, body] of workflows) {
      for (const m of body.matchAll(/^\s*runs-on:\s*(.+?)\s*$/gm)) {
        if (m[1] !== RUNNER) bad.push(`${name}: runs-on: ${m[1]}`);
      }
    }
    expect(bad).toEqual([]);
  });
});
