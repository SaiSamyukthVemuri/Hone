import { describe, expect, it, vi } from "vitest";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { execFileSync, spawnSync } from "node:child_process";
// @ts-expect-error - .mjs utilities ship without type declarations
import * as untypedBrowserGroups from "../../scripts/browser-groups.mjs";
import { makeTmpDir } from "@/tests/helpers/tmp-dir";
import { EMAIL_CODE_DIGITS } from "@/lib/auth/email-code";

// Real-time bound, intrinsic: these cases spawn real `git`/`node` subprocesses
// and scan the checkout, which measured 5-11 s each on a loaded host against
// vitest's 5 s default (FLAKE-SYSDEPS). Only the ceiling moves; no assertion does.
vi.setConfig({ testTimeout: 60_000 });

// Workflow configuration + canonical migration-state guards. These replace the
// 18 hand-maintained migration-max pins that used to be scattered across
// tests/migrations, tests/docs and tests/scripts.

const CI = readFileSync(".github/workflows/ci.yml", "utf8");
const NIGHTLY = readFileSync(".github/workflows/nightly.yml", "utf8");
// Saturate-then-shard: the single source of truth every browser lane derives from.
const BG = untypedBrowserGroups as {
  BROWSER_RUNNER_VCPUS: number;
  BROWSER_WORKERS: number;
  EXTENDED_SHARDS: number;
  TARGETED_SHARD_MAX: number;
  TARGETED_SPECS_PER_SHARD: number;
  BROWSER_GROUPS: Record<string, { specs: string[] }>;
  specsForGroups: (groups: string[]) => string[];
};

const WORKFLOW_DIR = ".github/workflows";

/** A workflow as the supply-chain guards see it: its file name, and its text. */
type Workflow = readonly [name: string, body: string];

/**
 * The workflow universe, ENUMERATED from the directory rather than named here.
 *
 * A hand-written list is the wrong shape for a repo-wide supply-chain guard.
 * With `[ci.yml, nightly.yml]` written into this file, a future
 * `.github/workflows/security.yaml` carrying a floating `actions/checkout@v4`,
 * `persist-credentials: true` and a write scope would simply never be loaded —
 * and every guard below would report GREEN while the exact thing they exist to
 * prevent sat in the repository. Enrolling a workflow must not depend on
 * somebody remembering to edit a test.
 *
 * Membership is by EXTENSION ONLY — `.yml` / `.yaml`, which is what GitHub
 * Actions itself reads — so a new workflow is enrolled by existing. Sorted, so
 * failures report in a stable order.
 *
 * `statSync` rather than `Dirent.isFile()`: it resolves symlinks, so a
 * symlinked workflow is enrolled instead of skipped. For a guard, inclusive is
 * the safe direction.
 */
function readWorkflowDir(dir: string = WORKFLOW_DIR): Workflow[] {
  return readdirSync(dir)
    .filter((name) => /\.ya?ml$/.test(name))
    .filter((name) => statSync(path.join(dir, name)).isFile())
    .sort()
    .map((name): Workflow => [name, readFileSync(path.join(dir, name), "utf8")]);
}

// ---------------------------------------------------------------------------
// YAML semantics
// ---------------------------------------------------------------------------
// A workflow is YAML, and the guards below judge what GITHUB EXECUTES, so the
// parser — not a regular expression — is the authority for that. Every one of
//
//     uses: actions/checkout@v4
//     uses : actions/checkout@v4
//     "uses": actions/checkout@v4
//     'uses': actions/checkout@v4
//
// is the same key to YAML and to GitHub. Only the first is the same key to
// /uses: \S+/, so a text scan could be walked straight past with a mutable ref.
//
// js-yaml is already installed in this repository (4.1.1, via @eslint/eslintrc)
// and is reached through createRequire because it ships no type declarations
// and @types/js-yaml is not installed — importing it directly would fail
// `strict` typecheck, and adding either package is a dependency change this
// change is not authorised to make. It is a TRANSITIVE dev dependency, which is
// worth promoting to an explicit devDependency in its own change: if ESLint
// ever drops it this file fails to load, which is loud and fail-CLOSED, but it
// is still a phantom dependency. "the YAML parser is present and functioning"
// below states that requirement as a test rather than as a hope.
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

/**
 * One executable `uses`, located semantically.
 *
 * GitHub executes a `uses` in exactly two places, and this reads exactly those
 * two — NOT a deep search for the name, so a `uses` buried in an action's input
 * data is never mistaken for something that runs:
 *
 *   jobs.<job>.steps[*].uses   an action
 *   jobs.<job>.uses            a reusable-workflow call
 */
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

/**
 * The canonical identity of a REMOTE action or reusable-workflow reference —
 * `Actions/Checkout@<sha>` -> `actions/checkout` — or null when the value is not
 * a remote reference at all.
 *
 * GitHub matches owner and repository case-INSENSITIVELY, so `Actions/checkout`,
 * `ACTIONS/CHECKOUT` and `actions/checkout` are one action to it. They were three
 * different strings to the action-specific guards, which compared against
 * lowercase literals: a checkout written `Actions/checkout@<approved sha>` was
 * not recognised as a checkout, so its missing `persist-credentials: false` was
 * never demanded and it never reached the reviewed checkout total — while the
 * SHA-pinning and annotation guards, which never look at the identifier's case,
 * went on reporting clean.
 *
 * Folded HERE and nowhere else, so the fold cannot leak:
 *   - the SHA is returned untouched by this function and compared as written;
 *   - a LOCAL action (`./…`) is a path in this repository, which GitHub does not
 *     case-fold — it returns null rather than a rewritten remote identity;
 *   - arbitrary YAML scalars never reach it.
 */
function canonicalActionIdentity(value: string): string | null {
  if (value.startsWith("./") || value.startsWith("../")) return null; // a path, not an identifier
  const at = value.lastIndexOf("@");
  const target = at > 0 ? value.slice(0, at) : value; // the ref is NOT part of identity
  if (!/^[\w.-]+\/[\w./-]+$/.test(target)) return null; // docker://, or malformed
  return target.toLowerCase();
}

/**
 * Immutable = a 40-character commit SHA, or a path inside THIS repository
 * (`./...`), which is fixed by the commit under review and has no ref to pin.
 * A tag, a branch, `docker://image:tag` and a short SHA are all mutable.
 */
function isImmutableRef(value: string): boolean {
  if (value.startsWith("./")) return true;
  const at = value.lastIndexOf("@");
  if (at <= 0) return false;
  return /^[0-9a-f]{40}$/.test(value.slice(at + 1)) && /^[\w.-]+\/[\w./-]+$/.test(value.slice(0, at));
}

/**
 * Every LINE that assigns a `uses` key, with its value and trailing comment.
 *
 * This is NOT discovery. executableUses() is the authority for what runs; this
 * exists only because comments are absent from the parsed model, so the
 * human-readable `# vX.Y.Z` annotation can be read nowhere else. Every guard
 * that uses it first requires it to RECONCILE with the parser, so it can never
 * quietly become the authority again.
 */
type UsesLine = { file: string; line: number; value: string; annotation: string | null };

function usesLines(file: string, body: string): UsesLine[] {
  const out: UsesLine[] = [];
  body.split("\n").forEach((raw, i) => {
    if (/^\s*#/.test(raw)) return; // a commented-out step is not a step
    const m = /^\s*(?:-\s+)?(?:uses|"uses"|'uses')\s*:\s*(.*)$/.exec(raw);
    if (!m) return;
    out.push({ file, line: i + 1, ...splitScalarAndComment(m[1]) });
  });
  return out;
}

/** `actions/checkout@sha # v7.0.1` -> value plus the annotation, minus its `#`. */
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

/**
 * Every string in the parsed document, KEYS INCLUDED — `env: { GITHUB_TOKEN: ... }`
 * hides the token in a key, so a values-only walk would miss it. Comments are
 * not in the model at all, which is why this replaced a comment-stripping
 * text scan: a comment can no longer read as a credential, or hide one.
 *
 * Each string carries the key it was stored under, because one key changes how
 * its value must be read: `if:` is an expression WITHOUT the `${{ }}` wrapper.
 */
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

/**
 * Every `${{ ... }}` body in a string, found by SCANNING rather than by a
 * non-greedy match, plus a count of expressions that never closed.
 *
 * `${{ format('}}', secrets.DEPLOY_PAT) }}` is one expression whose string
 * literal happens to contain the closing delimiter. A non-greedy /\$\{\{(.*?)\}\}/
 * stops at that inner `}}`, yields ` format('`, and the credential after it is
 * never inspected — the whole expression scans clean. Quote state has to be
 * tracked to know which `}}` is a terminator and which is data.
 *
 * Both quote styles hold literal state. GitHub's expression grammar documents
 * SINGLE quotes, and this repository carries no evidence about double ones, so
 * this is deliberately a conservative superset rather than a claim: if double
 * quotes are not literals then `format("}}", …)` is a syntax error that never
 * runs, and treating them as literals only makes the scanner capture MORE text
 * to inspect. `''` (and `""`) escape a quote inside a literal.
 *
 * An expression that never closes is REPORTED, not silently dropped — returning
 * its partial content would be exactly the truncation this replaced.
 */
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
            j += 2; // an escaped quote: still inside the literal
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
      break; // nothing after an unclosed expression can be read reliably
    }
    expressions.push(text.slice(open + 3, closed));
    i = closed + 2;
  }
  return { expressions, unterminated };
}

/**
 * The expression with its string literals emptied — same quote rules as the
 * scanner, so `'it''s'` is one literal. Their CONTENT is data, never a context
 * reference: `format('secrets.DEPLOY_PAT')` names nothing.
 */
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
    out += c + c; // the literal was here; its content was not code
  }
  return out;
}

/**
 * Does this expression reference the `secrets` CONTEXT?
 *
 * The context, not a spelling. These are one reference to GitHub and must be
 * one reference here:
 *
 *     secrets.DEPLOY_PAT      secrets['DEPLOY_PAT']
 *     secrets["DEPLOY_PAT"]   secrets . DEPLOY_PAT
 *
 * The regex this replaced was /secrets\.[A-Z_]/ — dot access, uppercase first
 * character. A bracket access walked straight past a control whose entire point
 * is that these workflows hold no credential at all, and pinning the receiving
 * action to a SHA does not make handing it a PAT safe.
 *
 * No secret NAME is enumerated: the context is what is refused.
 */
function expressionReferencesSecrets(expr: string): boolean {
  // Literals emptied first, so `format('no secrets here')` — which references
  // nothing — cannot report one. That step also reduces `secrets['X']` to
  // `secrets['']`, leaving the bracket access plainly visible.
  const code = stripExpressionLiterals(expr);
  // Not preceded by a dot, so `needs.build.outputs.secrets` — a property that
  // merely shares the name — is not mistaken for the context.
  //
  // Case-insensitive deliberately. That is the fail-CLOSED direction and needs
  // no claim about GitHub's parser to justify it: matching more can only add
  // findings inside an expression, where no other meaning of the bare
  // identifier `secrets` exists.
  return /(?<![A-Za-z0-9_.-])secrets(?![A-Za-z0-9_-])/i.test(code);
}

/** Minimal structural check — job keys are two-space indented under `jobs:`. */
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

/** Parse the actual browser job's finite augmented-proof / ordinary budgets. */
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
      "validate-build",
      "validate-checks",
      "validate-unit",
      "db-integration",
      "browser-e2e-shard",
      "browser-e2e",
      "payment-browser-e2e",
      "mobile-completion-e2e",
      "google-browser-e2e",
    ]) {
      expect(jobs, `${job} must still exist`).toContain(job);
    }
    expect((CI.match(/^ {4}needs: changes$/gm) ?? []).length).toBe(8);
    expect((CI.match(/^ {4}if: \$\{\{ github\.event_name == 'push' && needs\.changes\.result == 'success' && needs\.changes\.outputs\.docs_only != 'true' \}\}$/gm) ?? []).length).toBe(1);
    expect((CI.match(/^ {4}needs: \[changes, records-preflight, validate(?:, bundle-(?:payment|browser))?\]$/gm) ?? []).length).toBe(7);
    // CI-DRAFT-01: the seven heavy lanes (every Supabase-starting one) are wrapped in
    // the draft gate. Five classifier-gated jobs still run on drafts. The
    // exact wrapping is proved against the base commit in tests/ci/draft-gate.test.ts.
    expect((CI.match(/^ {4}if: \$\{\{ needs\.changes\.outputs\./gm) ?? []).length).toBe(5);
    expect((CI.match(/^ {4}if: \$\{\{ !cancelled\(\) && [^\n]*? && github\.event\.pull_request\.draft != true && \( needs\.changes\.outputs\./gm) ?? []).length).toBe(7);
  });

  it("the required browser check is a STABLE aggregator, not a dynamic shard name", () => {
    // Branch protection must never depend on "browser shard 1 (extended)".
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

  it("extended coverage creates exactly EXTENDED_SHARDS shards, from the derived total", () => {
    expect(BG.EXTENDED_SHARDS).toBe(6);
    expect(CI).toContain("const shardTotal = m.browserShardTotal({ extended, specCount: specs ? specs.length : 0 });");
    expect(CI).toMatch(/fromJson\(needs\.changes\.outputs\.browser_shards\)/);
    // Commands only: a comment may describe the flag's shape (`--shard=N/`).
    const browser = CI.slice(CI.indexOf("\n  browser-e2e-shard:"), CI.indexOf("\n  browser-e2e:"));
    const flags = (text: string) => text.split("\n").filter((l) => !/^\s*#/.test(l)).join("\n")
      .match(/--shard=(?:\$\{\{[^}]*\}\}|\S)+/g) ?? [];
    const shardFlags = flags(browser);
    for (const f of flags(CI.replace(browser, ""))) expect(f).toBe("--shard=${{ matrix.shard }}/${{ strategy.job-total }}");
    expect(shardFlags.length, "the parallel pass and the native 3G pass").toBe(2);
    for (const f of shardFlags) expect(f).toBe("--shard=${{ matrix.shard }}/${SHARD_TOTAL}");
    expect(CI).not.toMatch(/SHARD_TOTAL=\d/);
    const setters = CI.match(/SHARD_TOTAL=.*/g) ?? [];
    expect(setters.length).toBeGreaterThan(0);
    for (const line of setters) expect(line).toBe('SHARD_TOTAL="${{ needs.changes.outputs.browser_shard_total }}"');
  });

  it("the shard hard timeouts EXCEED their performance targets", () => {
    // A hard timeout is a FAILURE CEILING, not a target. A job whose ceiling
    // equals its target gets cancelled for being merely slow — how run
    // 30767725631 (extended) and later run 30814919019 (targeted) were both
    // misreported as test failures.
    const b = shardTimeoutBudgets();
    // targeted 15 -> 19 (2026-10-23, production): + the bounded 6 min Playwright install step. extended 35: HON-18 augmented native proof.
    // targeted 19 -> 30 (saturate then shard): see "the targeted ceiling clears its heaviest shard" below.
    expect(b.targeted, "targeted hard timeout").toBe(30);
    expect(b.extended, "augmented native proof hard timeout").toBe(35);
    expect(CI).toMatch(/hard timeout 30 min/i);
    // 25 -> 35 (2026-11-23): the extended shards also run the native 3G proof and their real ceiling is the 35 asserted above; the
    // comment table still said 25. The text is corrected, and this line now pins the corrected text, not the stale one.
    expect(CI).toMatch(/extended\s+: target <25 min per shard, hard timeout 35 min/i);
    expect(CI).not.toMatch(/extended\s+: target <10 min per shard, hard timeout 25 min/i);
    expect(CI).toMatch(/FAILURE CEILING, not a performance target/i);
    const target = (lane: string) => Number(new RegExp(`${lane}\\s+: target <(\\d+) min per shard, hard timeout (\\d+) min`).exec(CI)?.[1]);
    const stated = (lane: string) => Number(new RegExp(`${lane}\\s+: target <(\\d+) min per shard, hard timeout (\\d+) min`).exec(CI)?.[2]);
    expect(target("targeted")).toBe(15);
    expect(target("extended")).toBe(25);
    expect(stated("targeted")).toBe(b.targeted);
    expect(stated("extended")).toBe(b.extended);
    expect(b.targeted).toBeGreaterThan(target("targeted"));
    expect(b.extended).toBeGreaterThan(target("extended"));
  });

  it("the targeted ceiling clears its heaviest shard, and extended its worst projection (saturate then shard)", () => {
    // MEASURED on the public 4-vCPU ubuntu-24.04 runner: the whole suite at 2
    // workers took 40.8-56.9 min of test time on ONE runner, and setup (stack,
    // migrations, Playwright, the webServer build) took up to 8.5 min.
    const WORST_SUITE_MIN = 56.9;
    const MEASURED_SPECS = 191;
    const WORST_SETUP_MIN = 8.5;
    const NATIVE_3G_SHARE_MIN = 3;
    const perSpec = WORST_SUITE_MIN / MEASURED_SPECS;
    const b = shardTimeoutBudgets();
    const allSpecs = BG.specsForGroups(Object.keys(BG.BROWSER_GROUPS)).length;
    // Retain the prior three-minute native allowance even with fewer cases per shard.
    const extendedShard = Math.ceil(allSpecs / BG.EXTENDED_SHARDS) * perSpec + WORST_SETUP_MIN + NATIVE_3G_SHARE_MIN;
    expect(extendedShard, "extended worst projection").toBeLessThan(b.extended);
    // The targeted cap still has to cover every group on three runners.
    const atBudget = BG.TARGETED_SPECS_PER_SHARD * perSpec + WORST_SETUP_MIN;
    const heaviest = Math.ceil(allSpecs / BG.TARGETED_SHARD_MAX) * perSpec + WORST_SETUP_MIN;
    expect(atBudget, "a targeted shard at its spec budget").toBeLessThan(b.targeted);
    expect(heaviest, "the heaviest targeted shard (every group selected)").toBeLessThan(b.targeted);
    // Non-vacuity: the old 19 would NOT have cleared either.
    expect(atBudget).toBeGreaterThan(19);
    expect(heaviest).toBeGreaterThan(19);
    expect(CI).toMatch(/TARGETED 19 -> 30/);
  });

  it("the ceiling clears SETUP plus tests, not just tests", () => {
    // The reason 12 was not survivable had nothing to do with test health, and
    // it is not a fixed cost either - the job STRADDLED the ceiling. The same
    // 81 tests took 508s before the first test on one runner and 266s on
    // another; per-test speed barely moved (3.8s vs 3.6s). So the lane passed
    // or was cancelled depending on which runner it drew.
    //
    // Both halves have to stay in the file: a ceiling justified only by test
    // duration will keep cancelling healthy shards, and one justified by a
    // single observation invites shaving it back to just above that number.
    expect(CI).toMatch(/before the first test executes/i);
    expect(CI).toMatch(/508s/);
    expect(CI).toMatch(/266s/);
    expect(CI).toMatch(/straddled the ceiling/i);
  });

  it("records the evidence for the extended-ceiling correction", () => {
    // Run 31852791688 cancelled shard 3 at 12m15s having run 60 of its 81
    // assigned tests with every one of them passing. The same shard passed in
    // 9m11s on the prior head with 60 tests assigned: the extended suite grew
    // and Playwright redistributed, handing that shard +35% work.
    expect(CI).toMatch(/31852791688/);
    expect(CI).toMatch(/60 of 81/);
    expect(CI).toMatch(/ALL 60 passed/);
    expect(CI).toMatch(/9m11s/);
  });

  it("records the evidence for the targeted-ceiling correction", () => {
    // Run 30814919019 hit the old 10-minute targeted ceiling TWICE on one
    // unchanged head, both times with zero recorded test failures.
    expect(CI).toMatch(/30814919019/);
    expect(CI).toMatch(/101\/105/);
    expect(CI).toMatch(/95\/105/);
    expect(CI).toMatch(/ZERO recorded test failures/i);
  });

  it("shard traces are uploaded independently", () => {
    expect(CI).toMatch(/playwright-traces-shard-\$\{\{ matrix\.shard \}\}/);
  });

  it("EVERY browser-driving job caches Playwright browsers", () => {
    // The previous head claimed caching but wired it only into nightly.yml, so
    // all four PR browser jobs re-downloaded Chromium + FFmpeg + headless shell
    // on every run.
    const caches = CI.match(/path: ~\/\.cache\/ms-playwright/g) ?? [];
    // Five since the storage-photos job (E-GAPS, not required).
    expect(caches.length, "all five browser jobs must cache").toBe(5);
    // CI-HARDEN-01B pinned every action to a commit SHA, so this counts the
    // ACTION rather than a version tag. The claim under test is "every browser
    // job caches", which a ref should never have been able to falsify.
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
    // Hit or miss, the OS packages come from the bounded, .deb-cached script.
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

  // -------------------------------------------------------------------------
  // SYSTEM PACKAGES: CACHED AND BOUNDED (2026-10-23 apt stall).
  // Every ceiling cancellation on 2026-10-23 (6 of 6) was the Playwright
  // system-deps step crawling at ~45 kB/s from the runner's Ubuntu mirror
  // (up to 11.3 min) while the tests themselves passed
  // (machines/SETUP-TIME-MEASURE-END.json). The .debs are cached per runner
  // image + Playwright version, and an install that stalls is cut off and
  // retried once on another mirror by scripts/ci/playwright-system-deps.sh.
  // -------------------------------------------------------------------------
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
    // SHA-pinned (the parsed value drops the YAML comment, so the version
    // comment is checked on the raw text below).
    expect(steps[restore].uses).toMatch(/^actions\/cache\/restore@[0-9a-f]{40}$/);
    expect(steps[save].uses).toMatch(/^actions\/cache\/save@[0-9a-f]{40}$/);
    for (const ref of [steps[restore].uses, steps[save].uses]) {
      expect(CI, `${ref} carries its # vX.Y.Z comment`).toMatch(new RegExp(`uses: ${ref!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} # v\\d+\\.\\d+\\.\\d+\\n`));
    }
    expect(steps[restore].with).toMatchObject({ path: "~/apt-debs", key: DEB_KEY });
    expect(steps[save].with).toMatchObject({ path: "~/apt-debs", key: DEB_KEY });
    // Saved only on a miss, and straight after the install: a post-job save
    // would be lost whenever the tests fail or the job is cancelled.
    expect(steps[save].if).toBe("steps.deb-cache.outputs.cache-hit != 'true'");
    expect(save).toBe(deps + 1);
  });

  it.each(PLAYWRIGHT_JOBS)("%s: the system-deps install always runs, bounded, through the script", (job) => {
    const steps = pwSteps(job);
    const deps = steps.filter((s) => (s.run ?? "").includes("scripts/ci/playwright-system-deps.sh"));
    expect(deps).toHaveLength(1);
    // Unconditional: a browser-cache MISS needs the system packages too, and
    // the miss path no longer installs them itself (no --with-deps).
    expect(deps[0].if).toBeUndefined();
    // Exact: the worst-case guard below derives the floor; this pins the value
    // the job budgets were computed against.
    expect(deps[0]["timeout-minutes"], "the install step's ceiling").toBe(6);
    const miss = steps.find((s) => s.if === "steps.pw-cache.outputs.cache-hit != 'true'");
    expect(miss?.run).toBe("npx playwright install chromium");
  });

  it("no unbounded apt install remains in ci.yml", () => {
    expect(CI).not.toMatch(/playwright install --with-deps/);
    expect(CI).not.toMatch(/npx playwright install-deps/);
  });

  // EVERY workflow, not just ci.yml (Codex P2 4361861942, #1059): CLAUDE.md
  // section 4 says every Playwright job's apt phase is cached and bounded, and
  // nightly.yml still ran the raw installs. Enrolled by existing in the
  // directory, like the supply-chain guards above.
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

  // THE STEP CEILING MUST EXCEED THE SCRIPT'S OWN WORST CASE (Codex P2
  // 4362256407, #1059). A step cut by GitHub signals only the unprivileged
  // shell, so a privileged cleanup or fallback still in flight would be
  // abandoned. The worst case is DERIVED from the script's defaults, never
  // restated here: attempt (FIRST + KILL_AFTER) + settle + dpkg repair
  // (REPAIR + KILL_AFTER) + retry (RETRY + KILL_AFTER), plus 30 s for the
  // .deb restore/save copies and the mirror edit.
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
    // No other literal time bound hides in the script.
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
    // No-stall p90 totals measured 2026-10-23 (machines/SETUP-TIME-MEASURE-END.json,
    // apt step < 1 min): the install step's ceiling is the worst it can add.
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

  it("the nightly core browser shards and the nightly payment lane clear measured non-test time + tests + the install step's ceiling + 1 min", () => {
    // Nightly matches the extended width and omits the supplemental native proof. Slowest measured shard:
    // nightly run 44344780024 shard 2 was CANCELLED at 25.2 min (212 of 243 passed, zero failures, 8.7 min setup), projected about 28 min
    // to finish; nightly shards otherwise took 13.3-22.8 min. The rule used above (measured + install ceiling + 1) gives 35.
    // Pinned exactly so shaving it back to a value just above one observation fails.
    // A PROJECTION, not an observed finish: that shard was cancelled with 31 of 243 tests still to run (about 3 min), so the 28 is
    // 25.2 min plus that estimate. The slowest shard that actually FINISHED took 22.8 min.
    const PROJECTED_NIGHTLY_SHARD = 28;
    const doc = yaml.load(NIGHTLY) as { jobs: Record<string, { strategy?: { matrix?: { include?: { lane: string; timeout: number }[] } } }> };
    const lanes = Object.values(doc.jobs).flatMap((j) => j.strategy?.matrix?.include ?? []);
    const shards = lanes.filter((l) => new RegExp(`^core browser e2e \\(shard \\d\\/${BG.EXTENDED_SHARDS}\\)$`).test(l.lane));
    expect(shards.map((l) => l.lane), "every nightly core shard exists").toHaveLength(BG.EXTENDED_SHARDS);
    const job = Object.values(doc.jobs).find((j) => (j as { steps?: PwStep[] }).steps?.some((s) => s.id === "pw-cache")) as { steps: PwStep[] };
    const ceiling = job.steps.find((s) => (s.run ?? "").includes(DEPS_SCRIPT))!["timeout-minutes"]!;
    for (const l of shards) {
      expect(l.timeout, l.lane).toBeGreaterThanOrEqual(PROJECTED_NIGHTLY_SHARD + ceiling + 1);
      expect(l.timeout, l.lane).toBe(35);
    }
    // Mobile and google were deliberately NOT raised (6.5-9.4 and 6.9-9.4 min measured): pinned exactly so they cannot be shaved silently.
    expect(lanes.find((l) => /^mobile completion e2e/.test(l.lane))!.timeout, "nightly mobile").toBe(15);
    expect(lanes.find((l) => /^google e2e/.test(l.lane))!.timeout, "nightly google").toBe(18);
    expect(NIGHTLY).toMatch(/CORE SHARDS 25 -> 35 and PAYMENT 18 -> 23/);
    expect(NIGHTLY).toMatch(/44344780024/);
    expect(NIGHTLY).toMatch(/44565261584/);
    const pay = lanes.find((l) => /^payment e2e/.test(l.lane))!;
    expect(pay.timeout, "nightly payment").toBe(23);
    expect(pay.timeout).toBeGreaterThanOrEqual(15.8 + ceiling + 1);
  });

  // COMMENTS MAY NOT RESTATE THE BOUNDS WRONGLY (Codex P3 4362454294, #1059):
  // the four ci.yml blocks still said 180 s / 300 s after the script moved to
  // 90 / 150. A comment block about the install (workflows, and CLAUDE.md's
  // section 4 paragraph) may state a seconds figure only if it IS one of the
  // script's constants or its derived worst case, and may not state the bound
  // as minute arithmetic ("3 + 5 min"); the ci.yml blocks name the constants.
  function installCommentDrift(sources: ReadonlyArray<readonly [string, string]>, script: string): string[] {
    const def = (name: string) => Number(new RegExp(`^${name}="\\$\\{[A-Z_]+:-(\\d+)\\}"$`, "m").exec(script)?.[1]);
    const allowed = new Set([...["FIRST", "RETRY", "KILL_AFTER", "SETTLE", "REPAIR"].map(def), scriptWorstCaseSeconds(script)]);
    const ABOUT_INSTALL = /archive\.ubuntu\.com|playwright-system-deps|system[- ]packages?|bounded install|apt stall/i;
    const faults: string[] = [];
    for (const [file, body] of sources) {
      const isMarkdown = file.endsWith(".md");
      // Blocks: runs of comment lines (YAML), or paragraphs (Markdown).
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
        // Judged per SENTENCE, and only sentences about the install's bounds:
        // a block can also record unrelated runner measurements (266s, 508s).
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
    // The time limit is INSIDE sudo (Codex P1 r4362059036): an unprivileged
    // timeout kills npx but not root's apt-get, which keeps the dpkg/apt locks.
    expect(script).toMatch(/sudo env "PATH=\$PATH" timeout --kill-after="\$KILL_AFTER" "\$1" npx playwright install-deps "\$BROWSER"/);
    expect(script).toMatch(/install_deps "\$FIRST"/);
    expect(script).toMatch(/install_deps "\$RETRY"/);
    const unprivileged = script.split("\n").filter((l) => /^\s*timeout\b.*playwright install-deps/.test(l));
    expect(unprivileged, "no install-deps under a timeout that runs outside sudo").toEqual([]);
    // Before the retry: apt quiet (processes + lock holders), else fail loudly; dpkg repaired.
    for (const lock of ["/var/lib/dpkg/lock-frontend", "/var/lib/apt/lists/lock", "/var/cache/apt/archives/lock"]) expect(script).toContain(lock);
    expect(script).toMatch(/sudo fuser "\$lock"/);
    expect(script).toMatch(/pgrep -a -x apt-get/);
    expect(script).toMatch(/pgrep -a -x dpkg/);
    expect(script).toMatch(/::error::apt is still busy/);
    const repair = script.indexOf('sudo timeout --kill-after="$KILL_AFTER" "$REPAIR" dpkg --configure -a');
    expect(repair, "dpkg is repaired as root, under its own bound").toBeGreaterThan(script.indexOf("::error::apt is still busy"));
    expect(repair).toBeLessThan(script.indexOf('install_deps "$RETRY"'));
    // 90 s: 3x the healthiest-slow install measured (26 s); the worst-case
    // guard above derives every step ceiling from these defaults.
    expect(script).toMatch(/FIRST="\$\{PW_DEPS_FIRST_TIMEOUT:-90\}"/);
    // The retry rewrites ANY <region>.archive / <region>.ec2.archive host (not only azure) to archive.ubuntu.com; the behaviour is
    // run for real in tests/ci/playwright-system-deps.test.ts, so this only pins that the rewrite exists.
    expect(script).toMatch(/sed -i -E '[^']*archive\\\.ubuntu\\\.com[^']*archive\.ubuntu\.com/);
    // And that apt never upgrades what the image already has (the 18 Nov mesa stall).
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

  // CI-PUSH-CONCURRENCY-01. A push to production must never cancel, or be replaced by, another push run
  // (35 production merges had no green run on their own sha because each merge cancelled the previous one).
  // The rule is checked by EVALUATING the workflow's own group and cancel expressions for concrete events, so a
  // reworded expression that still behaves the same passes and a spelling that behaves differently does not.
  type GhCtx = { event_name: string; sha: string; ref: string; event: { pull_request?: { number: number } } };
  const concurrencyOf = (yaml: string) => {
    const block = /^concurrency:\n((?:[ \t]+.*\n)+)/m.exec(yaml)?.[1] ?? "";
    const pick = (k: string) => new RegExp(`^[ \\t]+${k}:\\s*(.+)$`, "m").exec(block)?.[1].trim() ?? "";
    return { group: pick("group"), cancel: pick("cancel-in-progress") };
  };
  const evalExpr = (raw: string, github: GhCtx): unknown => {
    const run = (expr: string): unknown => {
      // GitHub expressions read a missing property as null (a push has no github.event.pull_request), never as an error
      const js = expr.replace(/\bformat\(/g, "__format(").replace(/\bgithub(?:\.\w+)+/g, (m) => m.replace(/\./g, "?."));
      const __format = (t: string, ...a: unknown[]) => t.replace(/\{(\d+)\}/g, (_x, i) => String(a[Number(i)]));
      // eslint-disable-next-line no-new-func
      return new Function("github", "__format", `return (${js});`)(github, __format);
    };
    const whole = /^\$\{\{\s*(.*?)\s*\}\}$/.exec(raw);
    if (whole && !whole[1].includes("}}")) return run(whole[1]); // one expression: keep its type (boolean for cancel-in-progress)
    if (raw.includes("${{")) return raw.replace(/\$\{\{\s*(.*?)\s*\}\}/g, (_m, e) => String(run(e))); // text with embedded expressions
    return raw === "true" ? true : raw === "false" ? false : raw; // a literal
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
    // the shape that was reviewed, for the next reader: PR group by number, push group by commit sha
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
    // and the PR side of the old rule was fine, so the checker is not just failing everything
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
    // The 7.1 min npm ci outlier on e77b83cd outlasted most of an 8 min budget.
    for (const worker of ["validate-checks", "validate-build", "validate-unit"]) {
      expect(budget(worker), worker).toBeGreaterThan(8);
      expect(budget(worker), worker).toBeLessThanOrEqual(25);
    }
    expect(budget("validate")).toBeGreaterThan(0);
    expect(budget("validate")).toBeLessThanOrEqual(2);
    // db-integration: TARGET unchanged, HARD TIMEOUT 12. It carried a single 8
    // that served as both, which is the same shape as the payment lane below.
    // The lane historically finished at 6.1-7.5 min — the ceiling and the
    // observed run time were effectively the same number. Both attempts on head
    // 3013de3 were cancelled at ~8.3 min at DIFFERENT points: the first inside
    // "Start local Supabase", with the migration chain and every test skipped;
    // the second after Supabase started (2.7 min), the full 0001->0190 chain
    // applied (0.9 min) and the suite had completed 1,030 tests across 21 files
    // with ZERO failures. Startup plus chain alone were ~3.6 min, and dependency
    // install added ~2.6 min, so ~6.3 min elapsed before the first test ran.
    //
    // 12 was still not enough: on head e77b83cd `npm ci` alone took 7.1 min, and
    // install plus Supabase startup plus the chain came to 10.6 min before the
    // suite began. It ran real tests -- the WAIT-03 wall-clock suite passed
    // 80/80 -- and was cancelled at 12.3 min with no assertion failing.
    //
    // The lower bound is 12, not 19, so a revert to either old ceiling turns
    // this red rather than silently reinstating the cancellation.
    expect(budget("db-integration")).toBeGreaterThan(12);
    expect(budget("db-integration")).toBeLessThanOrEqual(20);
    // payment-browser-e2e: TARGET ~10 min, HARD TIMEOUT 30 (was 23, before that 18). It carried a single
    // 10 that served as both, which is precisely the shape the comment below
    // warns about. F-PAY-002 measured the lane at 9.6-10.4 min locally across
    // repeated runs of 57 serial specs — i.e. the ceiling and the observed run
    // time were the same number, with nothing left for a slow runner.
    //
    // The lower bound is 14, not 11, for the same reason the extended shards
    // clear their target by ~8: setup is not a fixed cost, and the measured
    // runner spread before the first test executes is ~4 minutes (266s vs 508s
    // for the same work). A ceiling of 12 would sit inside that spread and the
    // lane would pass or be cancelled according to which runner it drew.
    expect(budget("payment-browser-e2e")).toBeGreaterThan(14);
    // 18 -> 23 (2026-11-23): nightly run 44565261584 took 15.8 min (10.1 min of setup + 9.2 min of tests); 15.8 + the 6 min install
    // ceiling + 1 = 22.8. Pinned exactly so shaving it back to just above one observation fails.
    // 23 -> 30 (2026-12-26): 136 tests, slowest green run 19.6 min; 19.6 + 6 + 1 = 26.6. A slow runner on main was cancelled at 23.3
    // with 133 of 136 passed and zero failures, about 24.5 for all of them.
    expect(budget("payment-browser-e2e")).toBe(30);
    expect(budget("payment-browser-e2e")).toBeGreaterThanOrEqual(19.6 + 6 + 1);
    expect(budget("payment-browser-e2e")).toBeGreaterThanOrEqual(24.5 + 5);
    // google-browser-e2e: TARGET unchanged, HARD TIMEOUT 15. On head 2a23e3e7
    // `npm ci` alone consumed ~5 min; the Supabase stack then started, the full
    // migration chain applied from scratch, and Playwright reported
    // `Running 13 tests using 1 worker`. Tests 1-12 PASSED with zero assertion
    // failures and the 10-minute ceiling cancelled the job as test 13 began --
    // a healthy suite cut mid-run, which reads like a broken diff and is not one.
    //
    // The lower bound is 10, not 14, so a revert to the old ceiling turns this
    // red rather than silently reinstating the cancellation. The upper bound
    // keeps the ceiling FINITE: a removed timeout would let a hung lane burn a
    // full runner allocation.
    expect(budget("google-browser-e2e")).toBeGreaterThan(10);
    expect(budget("google-browser-e2e")).toBeLessThanOrEqual(15);
    expect(budget("mobile-completion-e2e")).toBeGreaterThan(10);
    // 12 -> 15 (2026-10-23): ~5.8 min measured p90 + the bounded install step
    // (6 min ceiling) + margin must fit. TARGET stays ~6 min (CLAUDE.md section 4).
    expect(budget("mobile-completion-e2e")).toBe(15);
    // Targeted hard timeout 30 (was 15, then 19), measured extended hard timeout 35 (was 25) — both
    // above their stated targets (15 and 25 min since saturate-then-shard). Parsed, not line-matched, so reformatting the
    // workflow cannot silently break this guard.
    //
    // The extended ceiling exceeds the targeted one because setup is NOT a
    // fixed cost. Everything before the first test - Supabase stack, full
    // migration chain from scratch, Playwright, and the `next build` inside
    // Playwright's webServer - was measured at 266s on one runner and 508s on
    // another for the SAME 81 tests, while per-test execution barely moved
    // (3.6s vs 3.8s). A ceiling has to clear that observed runner spread PLUS
    // test execution, or the lane passes or is cancelled according to which
    // runner it drew rather than according to test health.
    //
    // The upper bounds here are a brake on ceilings drifting upward instead of
    // slow lanes being investigated, so they stay tight enough to notice: a
    // run39713000378 cold setup took12–12.6min before150–158tests.
    // The existing25min ordinary projection plus supplemental native work has a
    // reviewed finite35min ceiling. The
    // <10min performance target stays, and slow dependency installs need investigation.
    const b = shardTimeoutBudgets();
    expect(b.targeted).toBeGreaterThan(10);
    expect(b.extended).toBeGreaterThan(10);
    // 19 -> 30 (saturate then shard): the targeted lane lost its 4th shard and
    // its ceiling now has to clear a 3-shard, 2-worker load (pinned exactly in
    // "the targeted ceiling clears its heaviest shard"). Still below extended.
    expect(b.targeted).toBeLessThanOrEqual(30);
    expect(b.targeted).toBeLessThan(b.extended);
    expect(b.extended).toBeGreaterThan(25);
    expect(b.extended).toBeLessThanOrEqual(35);
  });

  it("every job declares an explicit timeout", () => {
    const jobCount = jobNames(CI).length;
    const timeouts = (CI.match(/^ {4}timeout-minutes:/gm) ?? []).length;
    expect(timeouts).toBe(jobCount);
  });

  it("exposes the browser selection as job outputs", () => {
    for (const k of ["browser_run", "browser_extended", "browser_specs", "browser_shards", "browser_shard_total", "browser_workers", "browser_runner_vcpus", "browser_reason"]) {
      expect(CI, `${k} must be a job output`).toMatch(new RegExp(`${k}: \\$\\{\\{ steps\\.browser\\.outputs\\.${k} \\}\\}`));
    }
  });
});

describe("D7b: Supabase-starting jobs pull ghcr.io images authenticated, read-only", () => {
  // Anonymous pulls were throttled on ghcr.io and public.ecr.aws on 2026-10-22.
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
      // Codex P2 4354428027: nothing branch-controlled may have RUN in this job
      // before the login (an npm lifecycle hook could leave a process waiting
      // for ~/.docker/config.json). So every earlier step of the job is either a
      // pinned action or an inline command that invokes no package manager,
      // node or repository script; `npm ci` and friends come after the logout.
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
      // Codex P2 4353164800: the login must run whenever its setup-cli runs,
      // or that lane silently falls back to anonymous pulls. So its `if:` is
      // pinned EXACTLY: none in ci.yml, and nightly's must equal its
      // setup-cli's own condition (matrix.needs_supabase).
      const conds = (s: string) => s.match(/^\s+if:.*$/gm) ?? [];
      expect(conds(login)).toEqual(conds(setup));
      expect(conds(login)).toEqual(_n === "ci.yml" ? [] : ["        if: matrix.needs_supabase"]);
      // Codex P2 4353990804: the credential lives in ~/.docker/config.json, so
      // the ONLY step between login and logout is the Supabase start, and the
      // logout runs even when that start fails.
      // Codex P2 4354172124: that start is a DIRECT pinned-CLI call, never a
      // checked-out script; its failure falls through to ONE retry step that
      // runs the repo's wrapper only AFTER the logout.
      // CI-REGISTRY (OPS 2026-10-27): the one step allowed between the login and
      // the start is the image pre-pull, inline and credential-neutral (see the
      // CI-REGISTRY describe below for its exact contract).
      expect(steps[at + 1]).toMatch(/^      - name: Pre-pull Supabase images \(bounded back-off; ghcr, then ECR or Docker Hub, by digest\)\n/);
      const start = steps[at + 2];
      expect(start).toMatch(/^      - name: (Start local Supabase|Bring up the database)/);
      expect(start).toMatch(/\n        id: sb_start\n/);
      expect(start).toMatch(/\n        continue-on-error: true\n        shell: bash\n        run: supabase start\b[^\n]* 2>&1 \| tee "\$RUNNER_TEMP\/supabase-start\.log"\n/);
      expect(start.replace(/^\s*#.*$/gm, "")).not.toMatch(/scripts\/|\bbash scripts|\bnpm |\bnode |\.sh\b/);
      const cond = _n === "ci.yml" ? "always()" : "always() && matrix.needs_supabase";
      expect(steps[at + 3]).toMatch(new RegExp(`^      - name: Log out of ghcr\\.io \\(D7b\\)\\n        if: ${cond.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\n        run: docker logout ghcr\\.io\\n`));
      const retryIf = _n === "ci.yml" ? "steps.sb_start.outcome == 'failure'" : "matrix.needs_supabase && steps.sb_start.outcome == 'failure'";
      expect(steps[at + 4]).toContain(`      - name: Retry Supabase start once on a port-bind collision (no credential)\n        if: ${retryIf}\n        run: bash scripts/ci/supabase-start-bind-retry.sh --after-failed-start "$RUNNER_TEMP/supabase-start.log" supabase start`);
    }
    expect((body().match(/uses: docker\/login-action@/g) ?? []).length).toBe(setups.length);
    expect((body().match(/run: docker logout ghcr\.io/g) ?? []).length).toBe(setups.length);
    expect(body()).not.toMatch(/SUPABASE_INTERNAL_IMAGE_REGISTRY/);
  });
});

describe("CI-REGISTRY: every Supabase-starting job pre-pulls its images BY DIGEST with a bounded back-off and a verified registry fallback", () => {
  // Run 40540979643 (and 40524759962): after a successful D7b login the start
  // pulled ~10 images in a burst and ghcr.io answered `toomanyrequests ...
  // allowed: 44000/minute`; docker and the CLI do not retry and the bind-retry
  // step (correctly) refuses. The pre-pull (Team's #1193 mechanism) pulls each
  // image ahead of the start. Insurance PEER-1200-SUPPLY: a tag-only fallback
  // re-tagged as the expected image is a substitution, so EVERY pull is by the
  // digest in a committed, reviewed table, and nothing is tagged unverified.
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

  /** The supply-chain contract of one pre-pull step; [] means it holds. */
  function violations(step: string): string[] {
    const v: string[] = [];
    const c = code(step);
    if (!/\n        continue-on-error: true\n        timeout-minutes: 20\n        shell: bash\n        run: \|\n/.test(step)) v.push("not non-fatal/bounded (continue-on-error + 20 min + bash)");
    if (!c.includes("set +e")) v.push("missing set +e");
    // Every pull is by digest from the table.
    const pulls = c.split("\n").filter((l) => /\bdocker pull\b/.test(l));
    if (pulls.length !== 2) v.push(`expected exactly 2 pull sites (primary, fallback), found ${pulls.length}`);
    for (const l of pulls) if (!/@\$D"/.test(l)) v.push(`pull not by digest: ${l.trim()}`);
    if (!c.includes(`D="$(jq -r --arg k "$IMG" '.images[$k] // empty' "$TABLE")"`)) v.push("digest not read from the table");
    if (!c.includes("is not in the digest table; left to the stack start")) v.push("an image missing from the table is not left to the start");
    // The fallback is verified before it can be tagged, and a failed check removes it.
    if (!c.includes(`docker image inspect --format '{{json .RepoDigests}}' "$base@$D" 2> /dev/null | grep -q "@$D"`)) v.push("no digest comparison of the fallback");
    if (!c.includes('docker rmi "$base@$D"')) v.push("a mismatching fallback is not removed");
    const tags = c.match(/\bdocker tag\b/g) ?? [];
    if (tags.length !== 1) v.push(`expected exactly 1 docker tag, found ${tags.length}`);
    if (!c.includes('if [ -n "$ref" ] && docker tag "$ref" "ghcr.io/supabase/$IMG"; then')) v.push("the tag is not guarded by a verified reference");
    if (c.indexOf("docker tag") < c.indexOf(`grep -q "@$D"`)) v.push("tag before the digest comparison");
    // Sources: exactly ECR, Docker Hub supabase, and the CLI's own upstream reference (all pulled BY DIGEST).
    const src = c.match(/for base in ([^;]+); do/)?.[1];
    if (src !== "public.ecr.aws/supabase/$NAME docker.io/supabase/$NAME ${ORIG:+docker.io/${ORIG%%:*}}") v.push(`unexpected fallback sources: ${src}`);
    // Images started with the Docker socket never use a fallback.
    if (!c.includes('vector|logflare) echo "no fallback for $NAME')) v.push("vector/logflare are not excluded from the fallback");
    // The table only applies to the CLI it was generated for.
    if (!c.includes(`[ "$cli_v" != "$(jq -r '.cli' "$TABLE")" ]`)) v.push("no CLI version check against the table");
    // The credential is held: no checked-out script, package manager, repo code or credential use.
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

  it("overlaps postgres with the other images and joins both pulls before starting Supabase", () => {
    const dir = makeTmpDir("ci-pull-");
    writeFileSync(path.join(dir, "supabase"), `#!/bin/bash\necho ${TABLE.cli}\n`, { mode: 0o755 });
    writeFileSync(path.join(dir, "supabase-go"), FIXTURE.join("\n") + "\n");
    const [{ run }] = yaml.load(real[0]) as { run: string }[];
    // Hold postgres until the other group reaches storage. A serial loop cannot cross this barrier.
    const stub = `
      jq() { if [ "$2" = ".cli" ]; then echo ${TABLE.cli}; else echo sha256:fixture; fi; }
      mkfifo "$RUNNER_TEMP/ready"
      exec 3<> "$RUNNER_TEMP/ready"
      docker() {
        case "$1 $3" in
          "pull ghcr.io/supabase/postgres@"*)
            if read -r -t 5 <&3; then touch "$RUNNER_TEMP/overlap"; fi ;;
          "pull ghcr.io/supabase/storage-api@"*) echo ready >&3 ;;
          "tag "*) echo "$3" >> "$RUNNER_TEMP/tags" ;;
        esac
      }
    `;
    execFileSync("bash", ["-eo", "pipefail", "-c", `${stub}\n${run}\ncp "$RUNNER_TEMP/tags" "$RUNNER_TEMP/at-start"`], {
      env: { NODE_ENV: "test", RUNNER_TEMP: dir, PATH: `${dir}:${process.env.PATH}` },
      timeout: 15_000,
    });
    expect(existsSync(path.join(dir, "overlap"))).toBe(true);
    const selected = readFileSync(path.join(dir, "pull-list.txt"), "utf8").trim().split("\n").map((l) => l.split(" ")[0]);
    expect(selected).toEqual(expect.arrayContaining([expect.stringMatching(/^postgres:/), expect.stringMatching(/^storage-api:/)]));
    expect(readFileSync(path.join(dir, "at-start"), "utf8").trim().split("\n").sort())
      .toEqual(selected.map((image) => `ghcr.io/supabase/${image}`).sort());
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

describe("the browser shards keep the tracked supabase/config.toml", () => {
  it("their config step changes only the app address and pg-delta, and keeps the sign-in code at the app's length", () => {
    const jobs = (yaml.load(CI) as { jobs: Record<string, { steps: Array<{ name?: string; run?: string }> }> }).jobs;
    const run = jobs["browser-e2e-shard"].steps.find((s) => s.name === "Configure local auth for the E2E origin")?.run ?? "";
    expect(run).not.toContain("supabase init");
    const dir = makeTmpDir("ci-shard-config-");
    mkdirSync(path.join(dir, "supabase"));
    const before = readFileSync("supabase/config.toml", "utf8");
    const target = path.join(dir, "supabase", "config.toml");
    writeFileSync(target, before);
    execFileSync("bash", ["-euo", "pipefail", "-c", run.replaceAll("sed -i ", "sed -i.bak ")], { cwd: dir });
    const after = readFileSync(target, "utf8");
    const section = (name: string) => after.split(/^(?=\[)/m).find((s) => s.startsWith(`[${name}]\n`)) ?? "";
    expect(section("auth")).toContain('site_url = "http://localhost:3111"');
    expect(section("auth.email")).toMatch(new RegExp(`^otp_length = ${EMAIL_CODE_DIGITS}$`, "m"));
    expect(section("experimental.pgdelta")).toMatch(/^enabled = false$/m);
    const kept = (s: string) => s.split("\n").filter((l) => !/^(site_url|additional_redirect_urls) = /.test(l));
    const was = kept(before);
    expect(kept(after).filter((l, i) => l !== was[i])).toEqual(["enabled = false"]);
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
    // The classifier signal the job's `if:` consumes, with no wider trigger.
    expect(paymentSpec.payment).toBe(true);
    expect(paymentSpec.webkit_surface).toBe(true);
    expect(paymentSpec.full_matrix_required).toBe(false);
    // CI-SELECT-03: the lane's payment term is its own surface (quick checkout), not the whole payment lane.
    expect(job.if).toContain("needs.changes.outputs.webkit_surface == 'true'");
    expect(job.if).not.toContain("needs.changes.outputs.payment == 'true'");
    expect((classify(["lib/billing/stripe-webhook.ts"]) as Record<string, unknown>).webkit_surface).toBe(false);
    // Negative control: a path that touches neither payment nor the specs.
    const unrelated = classify(["docs/README.md"]) as Record<string, unknown>;
    expect(unrelated.payment).toBe(false);
    expect(unrelated.full_matrix_required).toBe(false);
    // The signal is wired from the classifier's own output, not a literal.
    expect(CI).toMatch(/payment: \$\{\{ steps\.classify\.outputs\.payment \}\}/);
    expect(CI).toMatch(/webkit_surface: \$\{\{ steps\.classify\.outputs\.webkit_surface \}\}/);
  });

  it("runs only the scoped WebKit projects, which exist only under HONE_E2E_WEBKIT=1", () => {
    const e2e = job.steps.filter((st) => /npx playwright test\b/.test(st.run ?? ""));
    expect(e2e).toHaveLength(2);
    expect(e2e[0].run).toBe("npx playwright test e2e/availability-hours-editor.spec.ts e2e/webkit-time-input-key-probe.spec.ts e2e/finish-appointment-mobile.spec.ts e2e/fett-photos-touch-floor.spec.ts --project=webkit-hon-62 --project=webkit-cln-006");
    expect(e2e[1].run).toBe("npx playwright test --config playwright.payment.config.ts e2e-payment/quick-checkout-payment.spec.ts --project=webkit-cln-006-payment --output=test-results-payment");
    // The payment step reports whatever the first step did, and arms only the
    // WebKit marker: the fake-Stripe markers come from the payment config alone.
    expect(e2e[1].if).toBe("${{ !cancelled() }}");
    for (const st of e2e) expect(st.env?.HONE_E2E_WEBKIT).toBe("1");
    expect(JSON.stringify(e2e[1].env)).not.toMatch(/STRIPE|RUN_ID/);
    // Nothing else in any workflow arms the WebKit projects.
    const code = CI.split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");
    expect((code.match(/HONE_E2E_WEBKIT/g) ?? []).length).toBe(2);
    expect(NIGHTLY).not.toMatch(/HONE_E2E_WEBKIT/);
    expect(CONFIG).toContain('{ name: "chromium", use: { ...devices["Desktop Chrome"] } },');
    expect(CONFIG).toContain('use: { ...devices["Desktop Safari"], bypassCSP: true },');
    expect(CONFIG).toMatch(/process\.env\.HONE_E2E_WEBKIT === "1"\s*\?\s*\[\s*\{\s*name: "webkit-hon-62",\s*testMatch: \/\(availability-hours-editor\|webkit-time-input-key-probe\)\\\.spec\\\.ts\$\/,/);
    // CLN-006: scoped by file AND by title, so the rest of those specs (which
    // Chromium runs in full) is not repeated here.
    expect(CONFIG).toContain('name: "webkit-cln-006",');
    expect(CONFIG).toContain("testMatch: /(finish-appointment-mobile|fett-photos-touch-floor)\\.spec\\.ts$/,");
    expect(CONFIG).toContain("grep: /aftercare warning keyboard stays contained|every photo control measures at least 44px/,");
    // The payment config gains a `projects` key ONLY under the marker, so the
    // ordinary payment lane stays the single implicit project.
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
    // Chromium reaches the original two lines through the else branch only.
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
    // A WebKit-only browser cache under Chromium's key would be a false hit
    // for the Chromium jobs.
    expect(job.steps.some((st) => st.with?.path === "~/.cache/ms-playwright")).toBe(false);
  });

  it("the spec strips the https-upgrade headers in WebKit only, never fetches auth hops, and continues redirects", () => {
    const SPEC = readFileSync("e2e/availability-hours-editor.spec.ts", "utf8");
    expect(SPEC).toMatch(/test\.beforeEach\(async \(\{ context, browserName \}\) => \{\s*if \(browserName !== "webkit"\) return;\s*await context\.route\("\*\*\/\*", withoutHttpsUpgrade\);/);
    expect((SPEC.match(/context\.route\(/g) ?? []).length).toBe(1);
    expect(SPEC).toContain('if (request.resourceType() !== "document" || request.method() !== "GET") return route.fallback();');
    // Single-use magic-link hops are never fetched (route.fetch would spend
    // the token), and a 3xx is continued, never fulfilled (WebKit refuses it).
    expect(SPEC).toContain('if (url.origin !== APP_ORIGIN || url.pathname.startsWith("/auth/")) return route.fallback();');
    expect(SPEC).toContain("route.fetch({ maxRedirects: 0 })");
    expect(SPEC).toContain("if (response.status() >= 300 && response.status() < 400) return route.continue();");
    expect(SPEC).not.toContain("route.fulfill({ response })");
    // A route handler never sees a redirect TARGET, so in WebKit the magic
    // link is followed by the context's request API, never navigated; Chromium
    // keeps the shared helper, and every test signs in through signIn() (6 call sites: 3 original + iPad save, phone, arrow keys).
    expect(SPEC).toContain('if (browserName !== "webkit") return loginAsOwner(page, seed);');
    expect(SPEC).toContain("await page.context().request.get(link);");
    expect(SPEC).not.toMatch(/page\.goto\(link\)/);
    expect((SPEC.match(/await signIn\(page, browserName\);/g) ?? []).length).toBe(7);
    expect((SPEC.match(/loginAsOwner\(/g) ?? []).length).toBe(1);
    // HON-62-R6-CLASSIFY: WebKit does not auto-advance time segments, so it
    // gets its own keystrokes; the Chromium keystrokes are the original
    // lines, byte for byte, and only browserName chooses between them.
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
    // Only the typed-keystroke step is the expected engine limit (probe run
    // 40147321228): no WebKit keystrokes, and the save/reload assertions after it
    // are shared with Chromium, so a green WebKit job means the app is correct.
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

  it("keeps the browser aggregator's name and dependencies and leaves webkit-hon-62 optional", () => {
    const agg = jobs["browser-e2e"] as Job;
    expect(agg.name).toBe("browser e2e (local stack)");
    expect(agg.needs).toEqual(["changes", "browser-e2e-shard", "canonical-record"]);
    const ids = Object.keys(jobs).sort();
    expect(ids.filter((id) => id.startsWith("validate-"))).toEqual(["validate-build", "validate-checks", "validate-unit"]);
    expect(ids.filter((id) => !id.startsWith("validate-"))).toEqual(
      // records-preflight (CI-COST-02) is the other job added since; it is not
      // aggregated either, and validate re-runs its two files.
      // postmerge-proof (HON-73) is push-only and SHADOW: nothing needs it, and
      // tests/ci/postmerge-proof.test.ts pins that no job reads its outputs.
      ["browser-e2e", "browser-e2e-shard", "bundle-browser", "bundle-payment", "canonical-record", "changes", "db-integration", "google-browser-e2e", "mobile-completion-e2e", "payment-browser-e2e", "payment-browser-result", "postmerge-proof", "records-preflight", "storage-photos", "validate", "webkit-hon-62"].sort(),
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

describe("payment browser shards", () => {
  type PaymentStep = { id?: string; if?: string; run?: string; env?: Record<string, string>; with?: { name?: string } };
  type PaymentJob = { name: string; needs: string[]; if: string; strategy?: unknown; outputs?: Record<string, string>; steps: PaymentStep[] };
  const { jobs } = yaml.load(CI) as { jobs: Record<string, PaymentJob> };
  const shards = jobs["payment-browser-e2e"];
  const check = jobs["payment-browser-result"];

  it("splits the full payment suite across two runners with isolated ledgers and reports", () => {
    expect(shards.strategy).toEqual({ "fail-fast": false, matrix: { shard: [1, 2] } });
    expect(shards.name).toBe("payment browser shard ${{ matrix.shard }} (fake stripe)");
    expect(shards.steps.find((s) => s.run?.includes("HONE_E2E_RUN_ID="))?.run).toContain("HONE_E2E_RUN_ID=run-${{ matrix.shard }}-$(openssl rand -hex 6)");
    expect(shards.steps.find((s) => s.id === "payment")?.run?.trim().split("\n")).toEqual([
      "npm run test:e2e:payment -- --shard=${{ matrix.shard }}/${{ strategy.job-total }} --workers=1",
      'echo "shard_${{ matrix.shard }}=passed" >> "$GITHUB_OUTPUT"',
    ]);
    expect(shards.outputs).toEqual({
      shard_1: "${{ steps.payment.outputs.shard_1 }}",
      shard_2: "${{ steps.payment.outputs.shard_2 }}",
    });
    expect(shards.steps.find((s) => s.if === "failure()")?.with?.name).toBe("payment-playwright-traces-${{ matrix.shard }}");
  });

  it("keeps the stable check on the payment gates but inspects failures and cancellations", () => {
    expect(check.name).toBe("payment browser e2e (fake stripe)");
    expect(check.needs).toEqual([...shards.needs, "payment-browser-e2e"]);
    expect(check.if).toBe(shards.if.replace("!cancelled()", "always()"));
    expect(check.steps).toHaveLength(1);
    expect(check.steps[0].if).toBeUndefined();
    expect(check.steps[0].env).toEqual({
      MATRIX_RESULT: "${{ needs.payment-browser-e2e.result }}",
      SHARD_1: "${{ needs.payment-browser-e2e.outputs.shard_1 }}",
      SHARD_2: "${{ needs.payment-browser-e2e.outputs.shard_2 }}",
    });
  });

  it("requires both passing shards and a successful matrix", () => {
    const run = (changes: Record<string, string>) => spawnSync("bash", ["-e", "-c", check.steps[0].run!], {
      env: { NODE_ENV: "test", MATRIX_RESULT: "success", SHARD_1: "passed", SHARD_2: "passed", ...changes },
    }).status;
    expect(run({})).toBe(0);
    for (const result of ["failure", "cancelled", "skipped", ""]) {
      expect(run({ MATRIX_RESULT: result }), result).toBe(1);
    }
    for (const result of ["", "failed"]) {
      expect(run({ SHARD_1: result })).toBe(1);
      expect(run({ SHARD_2: result })).toBe(1);
    }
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

  it("requires Storage for the dedicated job and Books shards only, including retries", () => {
    const base = "studio,imgproxy,realtime,edge-runtime,logflare,vector";
    const ordinary = base + ",storage-api";
    const token = "${{env.BROWSER_EXCLUDE}}";
    const browser = CI.split("\n  browser-e2e-shard:\n")[1].split(/^  [a-z0-9_-]+:$/m)[0];
    const condition = "(needs.changes.outputs.browser_extended == 'true' || contains(needs.changes.outputs.browser_specs, 'e2e/books-acceptance.spec.ts'))";
    expect(browser).toContain("BROWSER_EXCLUDE: ${{ " + condition + " && '" + base + "' || '" + ordinary + "' }}");
    expect(code(browser).split(token)).toHaveLength(4);
    expect(code(CI.replace(browser, ""))).not.toContain(token);
    const starts = (s: string) => code(s).match(/supabase start -x [^\s]+/g) ?? [];
    const storage = "supabase start -x " + base;
    expect(starts(JOB)).toEqual([storage, storage]);
    for (const exclude of [base, ordinary]) {
      const resolved = CI.replaceAll(token, exclude);
      expect(starts(browser.replaceAll(token, exclude))).toEqual(Array(2).fill("supabase start -x " + exclude));
      expect(starts(resolved).filter((x) => !x.endsWith(",storage-api"))).toEqual(Array(exclude === base ? 4 : 2).fill(storage));
    }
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
    // The pins this PR removed. If one comes back, it will drift again.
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
        // Exclude this guard file itself — it necessarily contains the pattern
        // it forbids, and a self-match would make the check permanently red.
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

// ---------------------------------------------------------------------------
// CI-HARDEN-01B — supply chain and least privilege
// ---------------------------------------------------------------------------
// Closes the pinning half of HNE-CI-001 (P2, docs/audits/2026-07-30/
// MASTER_FINDINGS_REGISTER.csv, recorded UNMAPPED_HISTORICAL /
// NOT_INDIVIDUALLY_RE_VERIFIED). That row is a frozen historical artifact and is
// referenced here, never rewritten: every source_* cell of the register is
// SHA-256 digest-pinned by tests/audits/findings-register-consistency.test.ts.
//
// Guards 1-4 were each verified to read FALSE against the pre-hardening
// workflows at base 32dfd329 before the workflows were touched, so none of them
// is a guard that passes no matter what. Guards 5-7 are invariants: they were
// green before this change and must stay green, which is the point of them.
//
// Every guard is a PURE FUNCTION of an injected workflow collection, and the
// collection is read from the directory (readWorkflowDir). Two things follow,
// and both are asserted below: a new workflow is enrolled merely by existing,
// and the discrimination controls can hand the same guards a synthetic third
// workflow without writing a hostile file into this repository.
describe("CI-HARDEN-01B — supply chain and least privilege", () => {
  /**
   * The universe under guard — READ FROM DISK, deliberately not listed here.
   * "the guarded universe IS the workflow directory" below is the tripwire
   * against anyone re-hardcoding it.
   */
  const WORKFLOWS: readonly Workflow[] = readWorkflowDir();

  /** Canonical identities — lowercase, because canonicalActionIdentity folds. */
  const CHECKOUT_ACTION = "actions/checkout";

  const checkoutCount = (sources: readonly Workflow[]) =>
    allUses(sources).filter((u) => canonicalActionIdentity(u.value) === CHECKOUT_ACTION).length;

  it("the YAML parser is present and functioning", () => {
    // Stated, not assumed: js-yaml is a TRANSITIVE dev dependency here, and
    // every guard below rests on it. If it ever disappears this reads RED
    // rather than letting a text fallback quietly take over.
    const doc = yaml.load('jobs:\n  j:\n    steps:\n      - "uses" : a/b@c\n');
    expect(executableUses("probe", doc).map((u) => u.value)).toEqual(["a/b@c"]);
  });

  it("every workflow parses as YAML", () => {
    expect(parseAll(WORKFLOWS).filter((w) => w.error).map((w) => `${w.file}: ${w.error}`)).toEqual([]);
  });

  // 1. A mutable ref means the code a job runs can change without a commit
  //    here. `supabase/setup-cli@v1` was the sharpest case: it resolves to a
  //    BRANCH (refs/heads/v1), not a tag — that repository's tags run
  //    v1.7.1 -> v2.0.0 -> v3 — so anyone with push access to it could alter
  //    what every database-touching job in this file executed.
  //
  //    Discovered from the PARSED document. The regex this replaced matched
  //    `uses: ` literally, so `uses : actions/checkout@v4` and
  //    `"uses": actions/checkout@v4` — the same key to YAML, the same action to
  //    GitHub — were invisible to it, and a mutable ref could ride in on either.
  function unpinnedRefViolations(sources: readonly Workflow[]): string[] {
    return allUses(sources)
      .filter((u) => !isImmutableRef(u.value))
      .map((u) => `${u.file} ${u.where}: ${u.value} is not pinned to a 40-character SHA`);
  }

  it("every action reference is pinned to a commit SHA", () => {
    // Anti-vacuity on the COLLECTION. Per file it would have forced every
    // future workflow to declare an action, which is not the contract: a
    // workflow of pure `run:` steps is compliant, and demanding otherwise is
    // how a guard gets weakened later.
    expect(allUses(WORKFLOWS).length, "no workflow declares an action at all").toBeGreaterThan(0);
    expect(unpinnedRefViolations(WORKFLOWS)).toEqual([]);
  });

  // 2. A bare 40-character SHA is unreadable. The trailing tag comment is how a
  //    reviewer knows WHICH version was vetted without leaving the diff.
  //
  //    The ONE place text is still read — a comment cannot be anywhere else.
  //    It is fenced: the line scan must first agree, exactly, with what the
  //    parser says executes. If a `uses` reaches the document by a route the
  //    scan cannot see (or the scan sees one the document does not run), that
  //    disagreement is itself the violation, and no annotation verdict is given.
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
        if (l.value.startsWith("./")) continue; // in-repo action: no version to report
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

  // 3. THE credential control. persist-credentials belongs to the checkout STEP,
  //    so it is read off that step's own `with:` in the parsed document.
  //
  //    What this replaced compared two counts over the raw file — how many
  //    `uses: actions/checkout@` strings, how many `persist-credentials: false`
  //    strings. A COMMENT reading `# checkout must keep persist-credentials:
  //    false` counts as one, so a checkout that had LOST its input, and was
  //    therefore persisting the token again, could be balanced by prose about
  //    the very control it had dropped. Comments are not in the parsed model,
  //    so that is now impossible by construction rather than by care.
  //
  //    NOT redundant with the action default: persist-credentials still
  //    defaults to TRUE in actions/checkout v7.0.1, verified in its action.yml
  //    at the exact SHA pinned here.
  //
  //    The property belongs to the STEP, not to the workflow: a workflow with
  //    no checkout is vacuously compliant (requiring one would fail a
  //    legitimate future workflow, and the pressure would then be to relax this
  //    guard), while guard 7 pins the TOTAL so a checkout cannot be deleted to
  //    dodge the opt-out instead. Each step is judged alone, so one step's
  //    opt-out can never cover for another step's missing one.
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
      // Strictly the YAML boolean. `"false"` is refused too: it is quoted, and
      // the canonical unquoted form is what every checkout here already uses,
      // so requiring it costs nothing and removes a shape to argue about.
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

  // 4. A workflow with no `permissions:` block inherits the REPOSITORY default,
  //    which is not necessarily read-only — so this is required of every file,
  //    and a new workflow that simply omits the block is refused. Read from the
  //    parsed document for the same reason as guard 1: `"permissions":` and
  //    `permissions :` are the same key to GitHub, and were not the same key to
  //    the anchored regex this replaced.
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

  // 5. The credential opt-out and the read-only token are only safe while this
  //    stays true, so the claim is pinned rather than left as a comment: a
  //    future `git push`, `gh` write or secret read would have to confront this
  //    test. It is also what keeps Codex exact-head review OUT of CI —
  //    scripts/eng/* reads GitHub with the operator's credential and must stay
  //    operator-side.
  //
  //    Scanned over the parsed document's strings AND KEYS. The comment-strip
  //    this replaced existed only because the permissions block explains itself
  //    by naming GITHUB_TOKEN; the parser drops comments outright, so the hack
  //    is gone, and keys are included because `env: { GITHUB_TOKEN: ... }` hides
  //    the token in one.
  //
  //    The secrets half is now the CONTEXT, found inside GitHub expressions,
  //    not one textual spelling of a property access — see
  //    expressionReferencesSecrets. Pinning is not a substitute: a SHA-pinned
  //    third-party action handed a PAT writes through the API just the same,
  //    while `permissions: contents: read` and the absence of `git push` and
  //    `gh` all still read clean.
  // D7b (Sam, 2026-10-22, option A): the ONE sanctioned credential. Anonymous
  // image pulls were throttled on both ghcr.io and public.ecr.aws, so the
  // Supabase-starting jobs pull ghcr.io images AUTHENTICATED with their own
  // token. Exempt only this exact step, in a job whose permissions are exactly
  // { contents: read, packages: read }; any other spelling, scope, action,
  // registry or credential is still refused below.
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
  // HON-73 (Sam, 2026-12-05): the SECOND sanctioned credential. The post-merge
  // proof job reads, GET-only, whether the merged PR head already passed each
  // heavy job. It holds the workflow's own token with exactly three READ scopes,
  // only on push, and hands it to ONE step through ONE env entry. That step
  // checks out nothing, uses no action, names no HTTP method, and is the only
  // place `github.token` may appear; any other spelling, scope, event or step
  // is still refused below.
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
  // Deploy before apply (#2206; Sam, 2026-12-11): the THIRD sanctioned
  // credential. The `production apply evidence` job of the pull_request_target
  // workflow reads, GET-only, a PR's trees, receipt, migrations and statuses. It
  // holds the workflow's own token with exactly contents, pull-requests and
  // statuses READ, uses no action, checks out nothing, and hands the token to ONE
  // step through ONE env entry; that step names no write verb. Any other shape is
  // still refused below.
  function isSanctionedApplyEvidenceStep(job: unknown, step: unknown): boolean {
    if (!isRecord(job) || !isRecord(step) || !isRecord(step.env)) return false;
    const perms = job.permissions;
    if (!isRecord(perms) || Object.keys(perms).sort().join(",") !== "contents,pull-requests,statuses") return false;
    if (Object.values(perms).some((v) => v !== "read")) return false;
    if (job.name !== "production apply evidence") return false;
    const steps = Array.isArray(job.steps) ? job.steps : [];
    if (steps.length !== 1 || steps.some((s) => isRecord(s) && s.uses !== undefined)) return false;
    if (Object.keys(step).some((k) => !["name", "env", "run"].includes(k))) return false;
    if (step.env.APPLY_READ_TOKEN !== "${{ github.token }}") return false;
    const others = Object.entries(step.env).filter(([k]) => k !== "APPLY_READ_TOKEN").map(([, v]) => String(v)).join("\n");
    if (/token/i.test(others)) return false;
    const run = typeof step.run === "string" ? step.run : "";
    return !/\bmethod\b/i.test(run) && !/\b(POST|PUT|PATCH|DELETE)\b/.test(run);
  }
  // Production record refresh (Sam, 2026-12-13): the FOURTH sanctioned
  // credential. A GitHub App key (the workflow's own token cannot start CI on
  // the PR it opens) reaches exactly two steps of production-record-refresh.yml.
  // Each mints its own installation token: the read step contents,
  // pull_requests and statuses READ, the publish step contents and
  // pull_requests WRITE. Pinned here in full, because write access is what the
  // rest of this file exists to refuse:
  //   - the file runs only on push to main, a schedule or by hand, as one job
  //     in this repository on main, with no job-level permissions;
  //   - the job uses only the pinned checkout and setup-node, and names the one
  //     branch it may write;
  //   - each step is shell only (no action, no node, npm, npx, python or
  //     repository script), holds the key in one env entry, asks for its exact
  //     permission set once, and names no write but the ones listed below:
  //       POST  $API/app/installations/$inst/access_tokens
  //       POST  $API/repos/$REPO/pulls
  //       PATCH $API/repos/$REPO/pulls/$number
  //       one git push, with a lease, of HEAD to that one branch (publish only).
  //     No merge, review, label, comment, protection, ruleset, setting or
  //     GraphQL call can be spelled.
  const RECORD_REFRESH_FILE = "production-record-refresh.yml";
  const RECORD_REFRESH_IF = "${{ github.repository == 'SaiSamyukthVemuri/Hone' && github.ref == 'refs/heads/main' }}";
  const RECORD_REFRESH_BRANCH = "automation/production-record-refresh";
  const RECORD_REFRESH_ACTIONS = [
    "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
    "actions/setup-node@820762786026740c76f36085b0efc47a31fe5020",
  ];
  const RECORD_REFRESH_STEPS: Record<string, { permissions: string; env: Record<string, string>; push: boolean }> = {
    "Read GitHub facts": {
      permissions: 'permissions:{contents:"read",pull_requests:"read",statuses:"read"}',
      env: {
        RECORD_REFRESH_APP_ID: "${{ vars.RECORD_REFRESH_APP_ID }}",
        RECORD_REFRESH_APP_KEY: "${{ secrets.RECORD_REFRESH_APP_KEY }}",
        REPO: "${{ github.repository }}",
      },
      push: false,
    },
    Publish: {
      permissions: 'permissions:{contents:"write",pull_requests:"write"}',
      env: {
        RECORD_REFRESH_APP_ID: "${{ vars.RECORD_REFRESH_APP_ID }}",
        RECORD_REFRESH_APP_KEY: "${{ secrets.RECORD_REFRESH_APP_KEY }}",
        REPO: "${{ github.repository }}",
        ACTION: "${{ steps.decide.outputs.action }}",
      },
      push: true,
    },
  };
  const RECORD_REFRESH_PUSH =
    'push --no-verify --force-with-lease="refs/heads/$REFRESH_BRANCH:$lease" origin "HEAD:refs/heads/$REFRESH_BRANCH"';
  const RECORD_REFRESH_WRITES = [
    /^-X POST .*"\$API\/app\/installations\/\$inst\/access_tokens"$/,
    /^-X POST "\$\{auth\[@\]\}" --data-binary @- "\$API\/repos\/\$REPO\/pulls"$/,
    /^-X PATCH "\$\{auth\[@\]\}" --data-binary @- "\$API\/repos\/\$REPO\/pulls\/\$number"$/,
  ];
  /** Why this step's run text is not the sanctioned shape, or null when it is. */
  function recordRefreshRunViolation(run: string, spec: { permissions: string; push: boolean }): string | null {
    const text = run.replace(/\\\n\s*/g, " ");
    if (/\b(node|npm|npx|pnpm|yarn|python3?|perl|ruby|deno|bun)\b|scripts\//.test(text)) return "runs repository or interpreter code";
    if (/\b(eval|source|exec|wget|nc|ncat|socat|ssh|scp)\b|\/dev\/tcp|\bbash\s+-c\b|\bsh\s+-c\b/.test(text)) return "runs a shell indirection or another network client";
    if (/\bgh\b|graphql|\/merge\b|\/reviews|\/labels|\/comments|\/protection|\/rulesets|\/collaborators|\/hooks|\/actions\/|\/environments|\/secrets|\/variables|\/git\/refs|\/dispatches|\/branches\//.test(text)) return "names a forbidden endpoint or tool";
    if (/--request\b|--json\b|-X\s*(PUT|DELETE)\b/.test(text)) return "names a forbidden request form";
    for (const line of text.split("\n")) {
      if (!/\bcurl\b/.test(line)) continue;
      const curl = line.slice(line.search(/\bcurl\b/));
      if (!/^curl -fsS /.test(curl)) return `curl is not invoked as 'curl -fsS': ${curl}`;
      const write = curl.match(/-X .*?(?=\s*(\||>|$))/)?.[0];
      const sendsBody = /(^|\s)(-d|--data[\w-]*|-F|--form[\w-]*|-T|--upload-file)(\s|=|$)/.test(curl);
      if (write === undefined) {
        if (sendsBody) return `a curl sends a body without a sanctioned method: ${curl}`;
        if (/\s-X/.test(curl)) return `an unparsed method: ${curl}`;
        continue;
      }
      if (!RECORD_REFRESH_WRITES.some((re) => re.test(write.trim()))) return `an unsanctioned write: ${write}`;
    }
    const perms = text.match(/permissions:\{[^}]*\}/g) ?? [];
    if (perms.length !== 1 || perms[0] !== spec.permissions) return `token permissions are ${JSON.stringify(perms)}`;
    if ((text.match(/access_tokens/g) ?? []).length !== 1) return "mints more than one token";
    const pushes = text.match(/\bpush\b/g) ?? [];
    if (spec.push ? pushes.length !== 1 || !text.includes(RECORD_REFRESH_PUSH) : pushes.length !== 0) return "pushes other than the one leased push of the refresh branch";
    if (/\bgit\b[^\n]*\b(tag|update-ref|branch|config\s+--global|remote\s+(add|set-url))\b/.test(text)) return "changes refs or remotes";
    return null;
  }
  function isSanctionedRecordRefreshStep(file: string, doc: unknown, job: unknown, step: unknown): boolean {
    if (!file.endsWith(RECORD_REFRESH_FILE) || !isRecord(doc) || !isRecord(job) || !isRecord(step)) return false;
    const on = doc.on;
    if (!isRecord(on) || Object.keys(on).sort().join(",") !== "push,schedule,workflow_dispatch") return false;
    if (JSON.stringify(on.push) !== JSON.stringify({ branches: ["main"] })) return false;
    if (!isRecord(doc.jobs) || Object.keys(doc.jobs).length !== 1 || doc.jobs.refresh !== job) return false;
    if (Object.keys(job).some((k) => !["name", "if", "runs-on", "timeout-minutes", "env", "steps"].includes(k))) return false;
    if (job.name !== "production record refresh" || job.if !== RECORD_REFRESH_IF) return false;
    if (JSON.stringify(job.env) !== JSON.stringify({ REFRESH_BRANCH: RECORD_REFRESH_BRANCH })) return false;
    const steps = Array.isArray(job.steps) ? job.steps : [];
    for (const s of steps) {
      if (!isRecord(s) || s.uses === undefined) continue;
      if (!RECORD_REFRESH_ACTIONS.includes(String(s.uses))) return false;
    }
    const spec = typeof step.name === "string" ? RECORD_REFRESH_STEPS[step.name] : undefined;
    if (!spec || steps.filter((s) => isRecord(s) && s.name === step.name).length !== 1) return false;
    if (Object.keys(step).some((k) => !["name", "id", "if", "env", "run"].includes(k))) return false;
    if (JSON.stringify(step.env) !== JSON.stringify(spec.env)) return false;
    return typeof step.run === "string" && recordRefreshRunViolation(step.run, spec) === null;
  }
  function withoutSanctionedLogins(doc: unknown, file = ""): unknown {
    if (!isRecord(doc) || !isRecord(doc.jobs)) return doc;
    const jobs: Record<string, unknown> = {};
    for (const [k, job] of Object.entries(doc.jobs)) {
      // Blank ONLY the sanctioned password value; every other field of the
      // step (name, if, uses, with) is still scanned, so a secret smuggled
      // into an `if:` or `name:` on this very step is still refused.
      jobs[k] = isRecord(job) && Array.isArray(job.steps)
        ? { ...job, steps: job.steps.map((s) => isSanctionedGhcrLogin(job, s) && isRecord(s) && isRecord(s.with)
            ? { ...s, with: { ...s.with, password: "<sanctioned ghcr.io token>" } }
            : isSanctionedProofStep(job, s) && isRecord(s) && isRecord(s.env)
              ? { ...s, env: { ...s.env, PROOF_READ_TOKEN: "<sanctioned post-merge proof token>" } }
              : isSanctionedApplyEvidenceStep(job, s) && isRecord(s) && isRecord(s.env)
                ? { ...s, env: { ...s.env, APPLY_READ_TOKEN: "<sanctioned production-apply evidence token>" } }
                // The write is the step's purpose, so its run text is blanked
                // too, only after recordRefreshRunViolation accepted all of it.
                : isSanctionedRecordRefreshStep(file, doc, job, s) && isRecord(s) && isRecord(s.env)
                  ? { ...s, env: { ...s.env, RECORD_REFRESH_APP_KEY: "<sanctioned record refresh key>" }, run: "<sanctioned record refresh step>" }
                  : s) }
        : job;
    }
    return { ...doc, jobs };
  }

  function writeCredentialViolations(sources: readonly Workflow[]): string[] {
    const bad: string[] = [];
    for (const { file, doc: parsed } of parseAll(sources)) {
      const doc = withoutSanctionedLogins(parsed, file);
      const strings = taggedStrings(doc);
      const text = strings.map((s) => s.value).join("\n");
      // A shell line continued with a backslash is one command.
      const joined = text.replace(/\\\n\s*/g, " ");
      if (/GITHUB_TOKEN/.test(text)) bad.push(`${file}: uses GITHUB_TOKEN`);
      // `github.token` is the same credential without the name the line above
      // looks for; it was invisible to this guard until HON-73 sanctioned one use.
      if (/\bgithub\s*\.\s*token\b|\bgithub\s*\[\s*['"]token['"]\s*\]/i.test(text)) bad.push(`${file}: uses github.token outside the sanctioned post-merge proof step`);
      if (/\bgit (push|tag)\b/.test(text)) bad.push(`${file}: pushes`);
      // `git -c k=v push` and a push on a continued line are the same push
      // (the record refresh workflow made this guard spell them out).
      else if (/\bgit\b[^\n]*\b(push|tag)\b|force-with-lease/.test(joined)) bad.push(`${file}: pushes`);
      if (/\bgh (pr|release|issue|api)\b/.test(text)) bad.push(`${file}: calls a gh write`);
      if (/-X\s*['"]?(POST|PUT|PATCH|DELETE)\b|--request\b|access_tokens/.test(joined)) bad.push(`${file}: sends an HTTP write or mints a token`);

      // The contract is not "no KNOWN write secret" — it is that these
      // workflows need no credential at all, so ANY reference to the secrets
      // context is refused and there is no allowlist to argue with.
      const found = new Set<string>();
      for (const { key, value } of strings) {
        const scan = extractGithubExpressions(value);
        // Fail CLOSED: an expression that never closes is refused outright
        // rather than inspected in part. Truncated content is exactly what let
        // `format('}}', secrets.X)` scan clean.
        for (const partial of scan.unterminated) {
          bad.push(`${file}: unterminated GitHub expression — ${partial.trim()}`);
        }
        const bodies = scan.expressions;
        // `if:` is evaluated as an expression with no `${{ }}` around it, so
        // `if: secrets.FOO != ''` reads a credential without ever writing a
        // brace. Only when the value carries none, or the braces are scanned
        // twice and one reference reports as two.
        if (key === "if" && bodies.length === 0 && scan.unterminated.length === 0) bodies.push(value);
        for (const expr of bodies) {
          if (expressionReferencesSecrets(expr)) found.add(expr.trim());
        }
      }
      for (const expr of [...found].sort()) {
        bad.push(`${file}: references the secrets context — ${expr}`);
      }

      // `jobs.<job>.secrets` hands credentials to a called workflow, and the
      // bare `secrets: inherit` passes EVERY one while containing no
      // expression for the scan above to find.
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
    // Each departure is refused again.
    expect(writeCredentialViolations([wf([], LOGIN)]).length).toBeGreaterThan(0);
    expect(writeCredentialViolations([wf([...READ_PKGS, "      pull-requests: read"], LOGIN)]).length).toBeGreaterThan(0);
    expect(writeCredentialViolations([wf(READ_PKGS, LOGIN.map((l) => l.replace("secrets.GITHUB_TOKEN", "secrets.DEPLOY_PAT")))]).length).toBeGreaterThan(0);
    expect(writeCredentialViolations([wf(READ_PKGS, LOGIN.map((l) => l.replace("registry: ghcr.io", "registry: docker.io")))]).length).toBeGreaterThan(0);
    expect(writeCredentialViolations([wf(READ_PKGS, LOGIN.map((l) => l.replace(SANCTIONED_LOGIN, "docker/login-action@0000000000000000000000000000000000000000")))]).length).toBeGreaterThan(0);
    expect(writeCredentialViolations([wf(READ_PKGS, [...LOGIN, "        env:", "          X: ${{ secrets.GITHUB_TOKEN }}"])]).length).toBeGreaterThan(0);
    // Codex 4353055752: a secret in the sanctioned step's own if/name is still refused.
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
    // Each departure is refused again.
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

  it("deploy before apply: the production-apply evidence token is exempt only in its exact shape", () => {
    const STEP = [
      "      - name: evidence",
      "        env:",
      "          APPLY_READ_TOKEN: ${{ github.token }}",
      "          APPLY_HEAD: ${{ github.event.pull_request.head.sha }}",
      "        run: node --input-type=module -e 1",
    ];
    const PERMS = ["    permissions:", "      contents: read", "      pull-requests: read", "      statuses: read"];
    const NAME = ["    name: production apply evidence"];
    const wf = (head: string[], steps: string[]): Workflow => [
      "probe.yml",
      ["permissions:", "  contents: read", "jobs:", "  j:", "    runs-on: ubuntu-latest", ...head, "    steps:", ...steps].join("\n"),
    ];
    expect(writeCredentialViolations([wf([...NAME, ...PERMS], STEP)])).toEqual([]);
    expect(writeCredentialViolations([wf(PERMS, STEP)]).join("\n"), "another job name").toMatch(/github\.token/);
    expect(writeCredentialViolations([wf(NAME, STEP)]).join("\n"), "no job-level scopes").toMatch(/github\.token/);
    expect(writeCredentialViolations([wf([...NAME, ...PERMS, "      checks: read"], STEP)]).join("\n"), "a fourth scope").toMatch(/github\.token/);
    expect(writeCredentialViolations([wf([...NAME, ...PERMS.map((l) => l.replace("statuses: read", "statuses: write"))], STEP)]).join("\n"), "a write scope").toMatch(/github\.token/);
    expect(writeCredentialViolations([wf([...NAME, ...PERMS.filter((l) => !l.includes("pull-requests"))], STEP)]).join("\n"), "a missing scope").toMatch(/github\.token/);
    expect(writeCredentialViolations([wf([...NAME, ...PERMS], STEP.map((l) => l.replace("node --input-type=module -e 1", "curl -X POST https://api.github.com/x")))]).join("\n"), "a write verb").toMatch(/github\.token/);
    expect(writeCredentialViolations([wf([...NAME, ...PERMS], [...STEP, "        if: always()"])]).join("\n"), "an extra step key").toMatch(/github\.token/);
    expect(writeCredentialViolations([wf([...NAME, ...PERMS], ["      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1", "        with:", "          persist-credentials: false", ...STEP])]).join("\n"), "a checkout in the job").toMatch(/github\.token/);
    expect(writeCredentialViolations([wf([...NAME, ...PERMS], STEP.map((l) => l.replace("APPLY_READ_TOKEN", "OTHER")))]).join("\n"), "another env name").toMatch(/github\.token/);
    expect(writeCredentialViolations([wf([...NAME, ...PERMS], [...STEP, "      - name: second", "        run: true"])]).join("\n"), "a second step").toMatch(/github\.token/);
  });

  it("record refresh: the App key is exempt only in its exact shape", () => {
    const REAL = readFileSync(path.join(WORKFLOW_DIR, RECORD_REFRESH_FILE), "utf8");
    const wf = (text: string, file = RECORD_REFRESH_FILE): Workflow => [file, text];
    expect(writeCredentialViolations([wf(REAL)]), "the real workflow").toEqual([]);
    const mutate = (from: string | RegExp, to: string) => {
      const out = REAL.replace(from, to);
      expect(out, `fixture edit applies: ${String(from)}`).not.toBe(REAL);
      return out;
    };
    const PUBLISH_PUSH = 'push --no-verify --force-with-lease="refs/heads/$REFRESH_BRANCH:$lease" origin "HEAD:refs/heads/$REFRESH_BRANCH"';
    const FIRST_RUN_LINE = '          OUT="$RUNNER_TEMP/record-refresh"\n          set -euo pipefail\n          API=';
    const cases: [string, string][] = [
      ["in another file", REAL],
      ["on pull requests too", mutate("  push:\n    branches: [main]\n", "  push:\n    branches: [main]\n  pull_request:\n")],
      ["on pushes to any branch", mutate("    branches: [main]\n", "    branches: ['**']\n")],
      ["in forks or on other refs", mutate(RECORD_REFRESH_IF, "${{ always() }}")],
      ["with job-level permissions", mutate("    runs-on: ubuntu-24.04\n", "    runs-on: ubuntu-24.04\n    permissions:\n      contents: write\n")],
      ["with another branch to write", mutate("      REFRESH_BRANCH: automation/production-record-refresh", "      REFRESH_BRANCH: main")],
      ["with a third-party action in the job", mutate("      - name: Plan\n", "      - name: Helper\n        uses: someone/action@0000000000000000000000000000000000000000 # v1.0.0\n      - name: Plan\n")],
      ["with a wider read token", mutate('contents:"read",pull_requests:"read",statuses:"read"', 'contents:"write",pull_requests:"read",statuses:"read"')],
      ["with a wider publish token", mutate('contents:"write",pull_requests:"write"', 'contents:"write",pull_requests:"write",administration:"write"')],
      ["with another secret", mutate(/RECORD_REFRESH_APP_KEY: \$\{\{ secrets\.RECORD_REFRESH_APP_KEY \}\}\n          REPO: \$\{\{ github\.repository \}\}\n          ACTION/, "RECORD_REFRESH_APP_KEY: ${{ secrets.ADMIN_PAT }}\n          REPO: ${{ github.repository }}\n          ACTION")],
      ["with an extra env entry", mutate("          ACTION: ${{ steps.decide.outputs.action }}\n", "          ACTION: ${{ steps.decide.outputs.action }}\n          EXTRA: x\n")],
      ["with an action on the step", mutate("      - name: Publish\n", "      - name: Publish\n        uses: actions/setup-node@820762786026740c76f36085b0efc47a31fe5020 # v7.0.0\n")],
      ["running repository code", mutate(FIRST_RUN_LINE, '          OUT="$RUNNER_TEMP/record-refresh"\n          node scripts/production-record/refresh.mjs plan\n          set -euo pipefail\n          API=')],
      ["running an indirection", mutate(FIRST_RUN_LINE, '          OUT="$RUNNER_TEMP/record-refresh"\n          eval "$(cat "$OUT/x")"\n          set -euo pipefail\n          API=')],
      ["merging", mutate(FIRST_RUN_LINE, '          OUT="$RUNNER_TEMP/record-refresh"\n          curl -fsS -X PUT "$API/repos/$REPO/pulls/1/merge"\n          set -euo pipefail\n          API=')],
      ["approving", mutate(FIRST_RUN_LINE, '          OUT="$RUNNER_TEMP/record-refresh"\n          curl -fsS -X POST "${auth[@]}" --data-binary @- "$API/repos/$REPO/pulls/1/reviews"\n          set -euo pipefail\n          API=')],
      ["commenting with an implied POST", mutate(FIRST_RUN_LINE, '          OUT="$RUNNER_TEMP/record-refresh"\n          curl -fsS --data-binary @- "$API/repos/$REPO/issues/1/comments"\n          set -euo pipefail\n          API=')],
      ["labelling", mutate(FIRST_RUN_LINE, '          OUT="$RUNNER_TEMP/record-refresh"\n          curl -fsS -X POST "${auth[@]}" --data-binary @- "$API/repos/$REPO/issues/1/labels"\n          set -euo pipefail\n          API=')],
      ["changing protection", mutate(FIRST_RUN_LINE, '          OUT="$RUNNER_TEMP/record-refresh"\n          curl -fsS -X PATCH "${auth[@]}" --data-binary @- "$API/repos/$REPO/branches/main/protection"\n          set -euo pipefail\n          API=')],
      ["using --request", mutate(FIRST_RUN_LINE, '          OUT="$RUNNER_TEMP/record-refresh"\n          curl -fsS --request POST "$API/repos/$REPO/pulls"\n          set -euo pipefail\n          API=')],
      ["calling gh", mutate(FIRST_RUN_LINE, '          OUT="$RUNNER_TEMP/record-refresh"\n          gh pr merge 1\n          set -euo pipefail\n          API=')],
      ["calling GraphQL", mutate(FIRST_RUN_LINE, '          OUT="$RUNNER_TEMP/record-refresh"\n          curl -fsS -X POST "${auth[@]}" --data-binary @- "$API/graphql"\n          set -euo pipefail\n          API=')],
      ["minting a second token", mutate(FIRST_RUN_LINE, '          OUT="$RUNNER_TEMP/record-refresh"\n          echo access_tokens\n          set -euo pipefail\n          API=')],
      ["force-pushing without a lease", mutate(PUBLISH_PUSH, 'push --no-verify --force origin "HEAD:refs/heads/$REFRESH_BRANCH"')],
      ["pushing to main", mutate(PUBLISH_PUSH, PUBLISH_PUSH.replace('"HEAD:refs/heads/$REFRESH_BRANCH"', '"HEAD:refs/heads/main"'))],
      ["pushing twice", mutate(PUBLISH_PUSH, `${PUBLISH_PUSH}\n          git ${PUBLISH_PUSH}`)],
      ["tagging", mutate(PUBLISH_PUSH, `${PUBLISH_PUSH}\n          git -c x=y tag v1`)],
      ["pushing from the read step", mutate("              fetch --no-tags --quiet origin", "              push --no-tags --quiet origin")],
    ];
    for (const [label, text] of cases) {
      const file = label === "in another file" ? "other.yml" : RECORD_REFRESH_FILE;
      expect(writeCredentialViolations([wf(text, file)]).length, label).toBeGreaterThan(0);
    }
  });

  it("the push and write-verb checks see every spelling, in any workflow", () => {
    const wf = (run: string): Workflow => [
      "probe.yml",
      ["permissions:", "  contents: read", "jobs:", "  j:", "    runs-on: ubuntu-latest", "    steps:", "      - run: |", ...run.split("\n").map((l) => `          ${l}`)].join("\n"),
    ];
    expect(writeCredentialViolations([wf("git fetch origin\ncurl -fsS https://example.com")])).toEqual([]);
    expect(writeCredentialViolations([wf("git push origin x")]).join("\n")).toMatch(/pushes/);
    expect(writeCredentialViolations([wf("git -c http.extraheader=x push origin x")]).join("\n"), "config before the verb").toMatch(/pushes/);
    expect(writeCredentialViolations([wf("git -c a=b \\\n  push origin x")]).join("\n"), "a continued line").toMatch(/pushes/);
    expect(writeCredentialViolations([wf("git -C . tag v1")]).join("\n"), "a tag").toMatch(/pushes/);
    expect(writeCredentialViolations([wf("curl -X POST https://api.github.com/x")]).join("\n")).toMatch(/HTTP write/);
    expect(writeCredentialViolations([wf("curl -XDELETE https://api.github.com/x")]).join("\n")).toMatch(/HTTP write/);
    expect(writeCredentialViolations([wf("curl --request PUT https://api.github.com/x")]).join("\n")).toMatch(/HTTP write/);
    expect(writeCredentialViolations([wf("curl https://api.github.com/app/installations/1/access_tokens")]).join("\n")).toMatch(/mints a token/);
  });

  it("deploy before apply: the evidence workflow runs from the base branch and never runs PR content", () => {
    const found = parseAll(WORKFLOWS).find((w) => w.file.endsWith("production-apply-evidence.yml"));
    expect(found, "the evidence workflow exists").toBeDefined();
    type EvidenceJob = { name?: string; permissions?: unknown; steps: Array<{ name?: string; uses?: string; env?: Record<string, string>; run?: string }> };
    const doc = found!.doc as { on: Record<string, unknown>; permissions: unknown; jobs: Record<string, EvidenceJob> };
    expect(Object.keys(doc.on), "pull_request_target (base definition) plus the post-merge detector on push to main").toEqual(["pull_request_target", "push"]);
    expect(doc.on.push, "the detector runs only on main, from the merged commit's definition").toEqual({ branches: ["main"] });
    expect(doc.permissions).toEqual({ contents: "read" });
    expect(Object.keys(doc.jobs)).toEqual(["evidence"]);
    const job = doc.jobs.evidence;
    expect(job.permissions).toEqual({ contents: "read", "pull-requests": "read", statuses: "read" });
    expect(job.steps.map((s) => s.uses ?? null), "no action, so no checkout and no fetched code").toEqual([null]);
    const step = job.steps[0];
    expect(Object.keys(step.env ?? {})).toEqual(["APPLY_READ_TOKEN", "APPLY_API", "APPLY_REPO", "APPLY_EVENT", "APPLY_PR", "APPLY_BASE", "APPLY_HEAD", "APPLY_BEFORE", "APPLY_AFTER"]);
    expect(Object.values(step.env ?? {}).filter((v) => /head\.ref|title|body|label/.test(v)), "no attacker-chosen text in env").toEqual([]);
    const run = String(step.run);
    expect(run.startsWith("node --input-type=module <<'APPLY_JS'\n"), "the step is one quoted heredoc").toBe(true);
    expect(run.trimEnd().endsWith("\nAPPLY_JS")).toBe(true);
    expect(run.includes("${{"), "no expression is spliced into the script").toBe(false);
    expect(run.match(/^import .*$/gm), "the only import is node:crypto").toEqual(['import { createPublicKey, verify } from "node:crypto";']);
    for (const banned of [/\bchild_process\b/, /\beval\s*\(/, /\bFunction\s*\(/, /\bimport\s*\(/, /\brequire\s*\(/, /\bgit\s+(fetch|clone|checkout)\b/, /\bwriteFile/, /\bspawn(Sync)?\b|\bexec(Sync|File|FileSync)\b/]) {
      expect(banned.test(run), `the script must not contain ${banned}`).toBe(false);
    }
    expect(run.match(/^const TRUSTED_CREATORS = .*;$/gm), "the pinned trusted creators of hone/production-apply").toEqual(['const TRUSTED_CREATORS = ["SaiSamyukthVemuri"];']);
    expect(run.match(/^const PUBLIC_KEY = .*;$/gm)?.length, "exactly one pinned public key line").toBe(1);
    expect(run, "the key is an ed25519 SPKI DER in base64, or the empty placeholder").toMatch(/^const PUBLIC_KEY = "(?:MCowBQYDK2VwAyEA[A-Za-z0-9+/]{43}=)?";$/m);
  });

  // 6. The Supabase CLI pin is a DB-SAFETY invariant, not a preference: a newer
  //    CLI's `db reset` strips Data-API grants and every authenticated query
  //    then fails at the privilege layer, which looks exactly like an
  //    application bug (CLAUDE.md §3). The action was pinned to a commit but
  //    deliberately NOT bumped past the v1 line — v3 is a composite action that
  //    installs the CLI from npm via Bun with different `version` semantics.
  //
  //    Stated as the APPROVED POSTURE, not as the absence of a forbidden
  //    string. The previous form of this guard asserted
  //    `not.toMatch(/supabase\/setup-cli@v[23]/)`, which guard 1 had already
  //    made unreachable: once every ref must be a 40-character SHA, the literal
  //    `@v2` / `@v3` can never appear in these files, so that limb could not
  //    fire for any diff. Replacing all six refs with a v3 commit and
  //    relabelling the comments `# v3.0.0` — while keeping `version: 2.102.0` —
  //    would have kept it green.
  //
  //    The SHA is the supply-chain authority; the annotation is the
  //    human-readable consistency check, believed only after the SHA agrees;
  //    the CLI version is the grants-parity invariant. All three are pinned,
  //    plus the number of uses, so a seventh unreviewed site is not silent.
  const SETUP_CLI_SHA = "ab058987d8d6c725971f6cf9d0b5c98467e30bd1";
  const SETUP_CLI_TAG = "v1.7.1";
  const SETUP_CLI_VERSION = "2.102.0";
  const SETUP_CLI_USES = 9; // 7 in ci.yml (incl. storage-photos and webkit-hon-62) + 1 in nightly.yml + 1 in restore-drill.yml (DR-01A)

  const SETUP_CLI_ACTION = "supabase/setup-cli";

  /**
   * Every way the observed setup-cli posture departs from the approved one.
   *
   * The step and its `version:` input are read from the PARSED document. The
   * hand-rolled scanner this replaced walked from a `uses:` line to the end of
   * that step by indentation, which was both fragile and blind to the key
   * shapes YAML accepts — a seventh site written `uses : supabase/setup-cli@...`
   * would not have been counted, and the "expected six" check would have gone
   * on reporting six.
   *
   * The annotation is still text, because a comment is only ever text; it is
   * fenced by the same reconciliation guard 2 uses.
   */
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

  // A guard that cannot fail is not a guard — which is exactly what the removed
  // `@v[23]` limb was. These three drive the substitutions the pin exists to
  // refuse THROUGH THE REAL WORKFLOW TEXT and require each to be reported, so
  // the check is proved reachable rather than assumed to be. No network is
  // involved: the vetted SHA is a constant here and the test is string equality
  // against it.
  //
  // Each control asserts the substitution actually landed before judging the
  // result, so a stale `from` string cannot turn a control into a no-op that
  // "passes" against unmutated text.
  const withMutatedCi = (from: string, to: string): Workflow[] => {
    // Replaces the FIRST occurrence only: one of the six uses departs, which is
    // the realistic shape of the change and proves the guard is per-site. The
    // mutation is applied to the ENUMERATED universe, so these controls and the
    // guard they exercise read the same collection.
    const out = WORKFLOWS.map(([name, body]): Workflow =>
      name === "ci.yml" ? [name, body.replace(from, to)] : [name, body],
    );
    expect(
      out.map(([, body]) => body).join("\n"),
      `negative control needs "${from}" in ci.yml`,
    ).not.toEqual(WORKFLOWS.map(([, body]) => body).join("\n"));
    return out;
  };

  // A synthetic 40-hex value, NOT a published supabase/setup-cli commit. That
  // makes the control stronger than "a v3 commit is refused": the posture is
  // equality with the vetted v1.7.1 commit, so a v3 commit, a re-tagged v1 and
  // an attacker's commit are all refused by the same assertion — and the test
  // carries no unverifiable claim about which SHA v3 actually is.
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

  // Count declarations so removing a checkout cannot silently evade the credential guard.
  it("the checkout count across the workflow directory is the reviewed one", () => {
    expect(checkoutCount(WORKFLOWS), "15 in ci.yml plus nightly, restore-drill and record refresh").toBe(18);
  });

  // -------------------------------------------------------------------------
  // The directory-universe contract
  // -------------------------------------------------------------------------
  // The guards above are repo-wide only if the COLLECTION is. These controls
  // prove the enumeration itself — that a workflow becomes subject to every
  // guard merely by existing under .github/workflows, with no edit to this
  // file — because a guard whose universe is hand-written reports on the
  // workflows somebody remembered, not on the ones the repository runs.
  //
  // No hostile workflow is written into .github/workflows to prove this. The
  // synthetic workflows live in memory, or in a temporary directory handed to
  // the real enumerator.

  /** Every CI-HARDEN supply-chain / least-privilege violation, in one call. */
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

  /**
   * A COMPLIANT future workflow. Each control below varies exactly one property
   * of it, so a RED is attributable to that property and not to the scaffold —
   * which "the compliant baseline is GREEN" is here to establish first.
   */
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

  /** Vary one line of the baseline, asserting the substitution actually landed. */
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
    const dir = makeTmpDir("hone-workflow-universe-");
    try {
      writeFileSync(path.join(dir, "b.yml"), "name: B\n", "utf8");
      writeFileSync(path.join(dir, "a.yaml"), "name: A\n", "utf8");
      writeFileSync(path.join(dir, "README.md"), "# not a workflow\n", "utf8");
      writeFileSync(path.join(dir, "notes.txt"), "not a workflow\n", "utf8");
      writeFileSync(path.join(dir, "ci.yml.bak"), "name: stale\n", "utf8");
      mkdirSync(path.join(dir, "nested.yml")); // a DIRECTORY named like a workflow
      const found = readWorkflowDir(dir);
      // Both extensions, sorted, and the file BODIES — so this proves the
      // enumerator reads the workflow, not merely that it lists a name.
      expect(found).toEqual([
        ["a.yaml", "name: A\n"],
        ["b.yml", "name: B\n"],
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // The one that matters most: the path from "a file exists in the directory"
  // to "every guard judges it", driven end to end through the REAL enumerator.
  // Nothing in this file names security.yaml as a member of the universe — it
  // is enrolled by existing, which is the whole contract.
  it("a workflow is enrolled in every guard merely by existing in the directory", () => {
    const dir = makeTmpDir("hone-workflow-enrol-");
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
      // Not merely "something failed": each guard must name the new file.
      expect(reported.join("\n")).toMatch(/is not pinned to a 40-character SHA/);
      expect(reported.join("\n")).toMatch(/persist-credentials is true, not the boolean false/);
      expect(reported.join("\n")).toMatch(/grants a write scope/);
      expect(reported.join("\n")).toMatch(/top-level permissions is .* not exactly \{ contents: read \}/);
      expect(reported.join("\n")).toMatch(/pushes/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // Tripwire against a future re-hardcoding: if somebody replaces the
  // enumeration with a list again, WORKFLOWS stops matching the directory.
  // ci.yml and nightly.yml are asserted PRESENT, not asserted to be the whole
  // universe — presence is a fact about today, membership is the directory's.
  // -------------------------------------------------------------------------
  // P2-A — YAML KEY SHAPES
  // -------------------------------------------------------------------------
  // `uses:`, `uses :`, `"uses":` and `'uses':` are ONE key to YAML and one
  // action to GitHub. They were not one key to the text regex that used to do
  // the discovering, so two of the four could carry a mutable ref straight past
  // the pinning guard. Each shape is driven through the real guards below.

  const PINNED_CHECKOUT = "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1";
  const USES_LINE = `      - uses: ${PINNED_CHECKOUT}`;

  /** The compliant baseline with its single `uses` line rewritten. */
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
    const LEGACY = /uses: \S+/; // what discovery used to be
    const blind = KEY_SHAPES.filter(([, key]) => !LEGACY.test(`      - ${key} actions/checkout@v4`));
    expect(blind.map(([label]) => label)).toEqual([
      "uses : (space before the colon)",
      '"uses": (double-quoted key)',
      "'uses': (single-quoted key)",
    ]);
    // ...and the parser sees every one of them as the same executable action.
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
    // Discovery reads jobs.<job>.steps[*].uses and jobs.<job>.uses, and nothing
    // else — a deep search for the name would call this an unpinned action.
    const doc = yaml.load(
      ["jobs:", "  j:", "    steps:", `      - uses: ${PINNED_CHECKOUT.split(" ")[0]}`,
       "        with:", "          uses: not-an-action@v1"].join("\n"),
    );
    expect(executableUses("probe", doc).map((u) => u.value)).toEqual([PINNED_CHECKOUT.split(" ")[0]]);
  });

  // -------------------------------------------------------------------------
  // P2-B — persist-credentials BELONGS TO THE CHECKOUT STEP
  // -------------------------------------------------------------------------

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
    // Exactly the legacy check: count checkout uses, count the opt-out STRING.
    const checkouts = (body.match(/uses: actions\/checkout@/g) ?? []).length;
    const optOuts = (body.match(/persist-credentials: false/g) ?? []).length;
    expect(checkouts).toBe(1);
    expect(optOuts, "the comment supplied the count").toBe(1);
    expect(checkouts === optOuts, "so the legacy guard read GREEN").toBe(true);
    // The step itself carries no such input, and the token is persisted.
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
    // One opt-out cannot cover for the other step: the SECOND step is named.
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
    // ...while the canonical boolean, in any YAML casing, is accepted.
    for (const value of ["false", "False", "FALSE"]) {
      const wf = synthetic(
        "value.yaml",
        checkoutWorkflow([`      - uses: ${PINNED_CHECKOUT}`, "        with:", `          persist-credentials: ${value}`]),
      );
      expect(persistCredentialViolations([wf]), `persist-credentials: ${value} is the opt-out`).toEqual([]);
    }
  });

  // -------------------------------------------------------------------------
  // THE SECRETS CONTEXT
  // -------------------------------------------------------------------------
  // The contract is not "no known write secret". It is that these workflows
  // need NO credential, so any reference to the context is refused and there is
  // no allowlist. A ticket that genuinely needs a secret has to redesign this.

  it("the property-access regex this replaced saw only one of the three spellings", () => {
    const LEGACY = /secrets\.[A-Z_]/; // what the check used to be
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
      // Control 4's point: the receiving action is immutably pinned, carries its
      // annotation, the workflow is contents: read, and nothing pushes or calls
      // gh — every other guard reads clean, and the credential is still refused.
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
    // ...and this is not hypothetical: the real workflows discuss secrets in
    // comments already, which is why the check must read the parsed model.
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
    const dir = makeTmpDir("hone-workflow-secret-");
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

  // -------------------------------------------------------------------------
  // ACTION IDENTITY IS CASE-INSENSITIVE
  // -------------------------------------------------------------------------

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

    // A LOCAL action is a path, which GitHub does not case-fold: it must not be
    // rewritten into a remote identity at all.
    expect(canonicalActionIdentity("./.github/actions/Foo")).toBeNull();
    expect(canonicalActionIdentity("../Shared/Action")).toBeNull();
    expect(canonicalActionIdentity("docker://Alpine:3")).toBeNull();

    // The SHA is not part of identity and is never folded — so an uppercase ref
    // is still refused as unpinned rather than quietly accepted.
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
    // Recognised at all — the reviewed count moves, which it could not do while
    // the identifier was compared case-sensitively...
    expect(violations).toMatch(/10 setup-cli uses, expected 9/);
    // ...and, being recognised, it is subject to the grants-parity pin.
    expect(violations).toMatch(/cli\.yaml jobs\.scan\.steps\[0\]\.uses: CLI version 2\.103\.0 is not the grants-parity pin 2\.102\.0/);
  });

  // -------------------------------------------------------------------------
  // EXPRESSION SCANNING IS QUOTE-AWARE
  // -------------------------------------------------------------------------

  it("extractGithubExpressions does not end an expression at a }} inside a literal", () => {
    expect(extractGithubExpressions("${{ format('}}', secrets.DEPLOY_PAT) }}").expressions).toEqual([
      " format('}}', secrets.DEPLOY_PAT) ",
    ]);
    expect(extractGithubExpressions('${{ format("}}", secrets.DEPLOY_PAT) }}').expressions).toEqual([
      ' format("}}", secrets.DEPLOY_PAT) ',
    ]);
    // An escaped quote does not end the literal either.
    expect(extractGithubExpressions("${{ format('it''s }}', secrets.X) }}").expressions).toEqual([
      " format('it''s }}', secrets.X) ",
    ]);
    // Ordinary expressions are unaffected, including several in one scalar.
    expect(extractGithubExpressions("a ${{ github.sha }} b ${{ github.ref }}").expressions).toEqual([
      " github.sha ",
      " github.ref ",
    ]);
  });

  it("the non-greedy match this replaced truncated before the credential", () => {
    const LEGACY = /\$\{\{([\s\S]*?)\}\}/; // what extraction used to be
    const adversarial = "${{ format('}}', secrets.DEPLOY_PAT) }}";
    expect(LEGACY.exec(adversarial)?.[1], "it stopped at the } inside the literal").toBe(" format('");
    expect(expressionReferencesSecrets(" format('")).toBe(false); // ...and so scanned clean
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
    const dir = makeTmpDir("hone-workflow-adversarial-");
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
    // Execute the actual workflow shell, not a duplicate implementation. Other
    // trusted Actions display expressions get inert synthetic fixture text.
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
    expect(budget).toBe("${{(" + String(native.if).replace(/\s+/g, "") + ")&&35||30}}");
    expect(native.run).toContain("--workers=1");
    expect(native.run).toContain("--fully-parallel");
    expect(native.run).toContain("--retries=0");
    expect(native.run).toContain("--shard=${{ matrix.shard }}/${SHARD_TOTAL}");
    expect(native.run).toContain('SHARD_TOTAL="${{ needs.changes.outputs.browser_shard_total }}"');
  });


  it("confines build reuse to verified transfers and later passes in the same job", () => {
    const setters = Object.entries(doc.jobs).flatMap(([name, j]) =>
      (j.steps ?? []).filter((step) => (step.env as Record<string, string> | undefined)?.HONE_E2E_REUSE_BUILD !== undefined).map((step) => `${name}/${String(step.id)}`),
    );
    expect(setters).toEqual([
      "browser-e2e-shard/e2e", "browser-e2e-shard/native3g", "payment-browser-e2e/payment",
      "mobile-completion-e2e/mobile", "storage-photos/photos",
    ]);
    expect(doc.env?.HONE_E2E_REUSE_BUILD).toBeUndefined();
    expect(job.env?.HONE_E2E_REUSE_BUILD).toBeUndefined();
    const e2e = job.steps.find((step) => step.id === "e2e")!;
    const e2eRun = String(e2e.run);
    const reuseLines = e2eRun.split("\n").filter((l) => l.includes("HONE_E2E_REUSE_BUILD"));
    expect(reuseLines).toHaveLength(1);
    expect(reuseLines[0].trim()).toMatch(/^HONE_E2E_REUSE_BUILD=1 PLAYWRIGHT_HTML_OUTPUT_DIR=\S+ npx playwright test .*--grep @exclusive/);
    expect(e2eRun.indexOf("--grep-invert @exclusive")).toBeGreaterThan(-1);
    expect(e2eRun.indexOf("--grep-invert @exclusive")).toBeLessThan(e2eRun.indexOf(reuseLines[0]));
    expect(CI.match(/HONE_E2E_REUSE_BUILD/g)?.length).toBe(6);
    expect((native.env as Record<string, string>).HONE_E2E_REUSE_BUILD).toBe("1");
    const config = readFileSync(path.join(process.cwd(), "playwright.config.ts"), "utf8");
    expect(config).toContain('command: process.env.HONE_E2E_REUSE_BUILD === "1" ? "npm run start" : "npm run e2e:server",');
    // The web server env never forwards it, so it cannot change what the server does.
    expect(readFileSync(path.join(process.cwd(), "e2e/helpers/local-env.ts"), "utf8")).not.toContain("HONE_E2E_REUSE_BUILD");
  });

  const verification = String(native.run).match(/node --input-type=module <<'NODE'\n([\s\S]*?)\nNODE/)!;
  function check(report: unknown): string {
    if (!verification) throw new Error("native verification program missing");
    const dir = makeTmpDir("hone-native-report-");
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
    // Only THIS annotation counts: an annotated case of another type adds nothing.
    expect(check(annotated([{ type: "other" }], 2))).toContain("upstream resets retried: 0");
    // A case that needed a test retry (two results) is refused even when both results passed.
    expect(() => check(report([{ status: "failed" }, { status: "passed" }]))).toThrow();
    expect(() => check(report([{ status: "passed" }, { status: "passed" }]))).toThrow();
    // An annotation never rescues a failing or retried case.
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

// ---------------------------------------------------------------------------
// G4 — documents read by unit tests (RECORD-BATCHING-PROPOSAL.md part 2).
//
// The classifier emits docs_consistency and docs_reader_tests. An output
// nothing consumes is a selection that silently never happens, so the wiring
// is checked as a whole by ONE function, and that function is proved to red
// when any link is cut.
// ---------------------------------------------------------------------------
type Step = { name?: string; if?: string; run?: string; env?: Record<string, string> };
type Job = { name?: string; if?: string; outputs?: Record<string, string>; steps?: Step[] };

/** validate's mode (canonical-production-facts.test.ts pins it there): enforce on push and on record PRs, else measure. */
const VALIDATE_FRESHNESS =
  "${{ (github.event_name != 'pull_request' || needs.changes.outputs.production_record == 'true') && 'enforce' || 'measure' }}";

function docsConsistencyWiringFaults(doc: unknown): string[] {
  const faults: string[] = [];
  const jobs = (isRecord(doc) && isRecord(doc.jobs) ? doc.jobs : {}) as Record<string, Job>;
  const changes = jobs.changes;
  for (const k of ["docs_consistency", "docs_reader_tests"]) {
    if (changes?.outputs?.[k] !== `\${{ steps.classify.outputs.${k} }}`) faults.push(`changes job does not export ${k}`);
  }

  const unit = (jobs["validate-unit"]?.steps ?? []).find((s) => s.run?.trim() === "npm test -- --shard=${{ matrix.shard }}/${{ strategy.job-total }}");
  if (unit?.env?.CANONICAL_FRESHNESS !== VALIDATE_FRESHNESS) faults.push("validate's freshness mode is not the one the reader step mirrors");

  const record = jobs["canonical-record"];
  if (!record) return [...faults, "canonical-record job is missing"];
  // Branch protection and the aggregator pin these.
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
    // A docs-only PR is judged like a code PR: canonical-production-facts.test.ts is a reader of every document
    // (it enumerates docs), and it defaults to enforce, so without validate's mode an ordinary docs PR would go red
    // on production-record freshness it did not cause.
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
    // A document taken FROM the live scan, never named here: a literal path in
    // this file would make it look like a reader of that document.
    const deps = dependenciesFor() as { docReaders: Record<string, string[]> };
    const doc = Object.keys(deps.docReaders).sort()[0];
    expect(doc, "the scan names no document reader at all").toBeDefined();
    const r = classify([doc]) as Record<string, unknown>;
    expect(r.docs_consistency).toBe(true);
    expect(Array.isArray(r.docs_reader_tests) && (r.docs_reader_tests as string[]).length > 0).toBe(true);
  });

  // NEGATIVE CONTROLS. Each cuts one link in a copy of the real workflow; the
  // guard must name it. Without these, a guard that returned [] for anything
  // would pass the case above.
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
      j["validate-unit"].steps!.find((x) => x.run?.trim() === "npm test -- --shard=${{ matrix.shard }}/${{ strategy.job-total }}")!.env!.CANONICAL_FRESHNESS = "measure";
    }, "validate's freshness mode is not the one the reader step mirrors"],
    ["the aggregator no longer requires it", (j: Record<string, Job>) => {
      const agg = Object.values(j).find((x) => x.name === "browser e2e (local stack)")!;
      delete agg.steps!.find((x) => x.env && "RECORD_RESULT" in x.env)!.env!.DOCS_CONSISTENCY;
    }, "the aggregator cannot require the reader run"],
  ] as const)("reds when %s", (_label, mutate, fault) => {
    expect(cut(mutate)).toContain(fault);
  });

  it("the reader step runs exactly the named tests and fails on an empty list", () => {
    // Executed, not pattern-matched: `npx vitest run` is swapped for a printer
    // so the real shell logic is what is judged.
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
  // The default ~2 GB old-space limit OOM-killed typecheck and the Playwright
  // webServer `next build` PR-wide on 2026-11-01 (exit 134, no test ran).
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
  it("NODE-HEAP-02: the whole-tree type check has 8 GB, on pull requests and nightly", () => {
    expect(heap(/- name: Typecheck\n[\s\S]*?\n\s+NODE_OPTIONS: (.*)\n/.exec(CI)?.[1] ?? "")).toBeGreaterThanOrEqual(8192);
    expect(heap(/command: "(NODE_OPTIONS=\S+) npm run typecheck && /.exec(NIGHTLY)?.[1] ?? "")).toBeGreaterThanOrEqual(8192);
  });
});

describe("runner image is explicit", () => {
  // `ubuntu-latest` moved to Ubuntu 26.04 between two runs on 2026-11-03: the
  // playwright-system-deps CONTROL case failed on every branch and Playwright
  // refused webkit ("does not support webkit on ubuntu26.04-x64"). An image that
  // moves under the repo is the same class of problem as a mutable action tag,
  // so every job names its image, like the SHA-pinned actions. Moving to a new
  // image is a deliberate change of this constant, with its own proof.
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


describe("saturate then shard: workers before shards, one source of truth", () => {
  type Step = { name?: string; id?: string; if?: string; run?: string; env?: Record<string, string> };
  const doc = yaml.load(CI) as { jobs: Record<string, { steps: Step[]; outputs?: Record<string, string> }> };
  const shardJob = doc.jobs["browser-e2e-shard"];
  const e2e = shardJob.steps.find((s) => s.id === "e2e")!;

  it("the shard limits assume two workers on the declared runner size", () => {
    expect(BG.BROWSER_RUNNER_VCPUS).toBe(4);
    // Each worker chain (chromium + next-server + postgres) needs ~2 cores.
    expect(BG.BROWSER_WORKERS).toBe(Math.max(1, Math.floor(BG.BROWSER_RUNNER_VCPUS / 2)));
    const remeasure = "Re-measure shard counts and the 35/30 min ceilings if the runner size changes";
    expect(BG.BROWSER_WORKERS, remeasure).toBe(2);
    expect(BG.TARGETED_SPECS_PER_SHARD).toBe(25 * BG.BROWSER_WORKERS);
    expect(BG.TARGETED_SHARD_MAX, remeasure).toBe(3);
    expect(BG.EXTENDED_SHARDS, remeasure).toBe(6);
  });

  it("the changes job publishes the worker count and runner size from browser-groups.mjs", () => {
    const outs = doc.jobs.changes.outputs!;
    expect(outs.browser_workers).toBe("${{ steps.browser.outputs.browser_workers }}");
    expect(outs.browser_runner_vcpus).toBe("${{ steps.browser.outputs.browser_runner_vcpus }}");
    expect(CI).toContain("`browser_workers=${m.BROWSER_WORKERS}`,");
    expect(CI).toContain("`browser_runner_vcpus=${m.BROWSER_RUNNER_VCPUS}`,");
  });

  it("a runner smaller than declared fails loudly BEFORE any test, naming the fix", () => {
    const i = shardJob.steps.findIndex((s) => /^Runner size guard/.test(s.name ?? ""));
    const guard = shardJob.steps[i];
    expect(i, "the nproc guard exists").toBeGreaterThan(-1);
    expect(i).toBeLessThan(shardJob.steps.findIndex((s) => s.name === "Install dependencies"));
    expect(i).toBeLessThan(shardJob.steps.indexOf(e2e));
    expect(guard.if).toBeUndefined();
    expect(guard.env).toEqual({
      WANT_VCPUS: "${{ needs.changes.outputs.browser_runner_vcpus }}",
      WORKERS: "${{ needs.changes.outputs.browser_workers }}",
    });
    // Executed, not regex-matched: nproc is stubbed to each runner size.
    const run = (nproc: number, want: string, workers = "2") => {
      try {
        const out = execFileSync("bash", ["-c", `nproc() { echo ${nproc}; }\n${guard.run}`], {
          encoding: "utf8", env: { ...process.env, WANT_VCPUS: want, WORKERS: workers }, stdio: "pipe",
        });
        return { code: 0, out };
      } catch (e) {
        const err = e as { status: number; stdout: string };
        return { code: err.status, out: err.stdout };
      }
    };
    expect(run(4, "4").code).toBe(0);
    expect(run(8, "4").code).toBe(0);
    const small = run(2, "4");
    expect(small.code).not.toBe(0);
    expect(small.out).toMatch(/::error::.*BROWSER_RUNNER_VCPUS.*scripts\/browser-groups\.mjs.*RE-MEASURE EXTENDED_SHARDS and the shard ceilings/);
    // An unsurfaced output resolves empty: refused, never read as zero.
    expect(run(4, "").code).not.toBe(0);
    expect(run(4, "4", "").code).not.toBe(0);
  });

  const shardCount = (extended: boolean) => extended ? BG.EXTENDED_SHARDS : BG.TARGETED_SHARD_MAX;

  /** Runs the real e2e step with npx stubbed; returns each npx call and the exit code. */
  function runE2e(o: { extended: boolean; shard: number; rcParallel?: number; rcExclusive?: number; allocation?: string; prepare?: number }) {
    const specs = "e2e/a.spec.ts e2e/dat-002-read-failure-refusal.spec.ts";
    const script = String(e2e.run)
      .replace(/\$\{\{ needs\.changes\.outputs\.browser_reason \}\}/g, "fixture")
      .replace(/\$\{\{ needs\.changes\.outputs\.browser_shard_total \}\}/g, String(shardCount(o.extended)))
      .replace(/\$\{\{ needs\.changes\.outputs\.browser_workers \}\}/g, "2")
      .replace(/\$\{\{ needs\.changes\.outputs\.browser_extended \}\}/g, String(o.extended))
      .replace(/\$\{\{ needs\.changes\.outputs\.browser_specs \}\}/g, specs)
      .replace(/\$\{\{ matrix\.shard \}\}/g, String(o.shard));
    expect(script, "every expression was substituted").not.toContain("${{");
    const stub = `BROWSER_ALLOCATION="${o.allocation ?? "native"}"; RUNNER_TEMP=/tmp; node() { return ${o.prepare ?? 0}; }; npx() { echo "CALL reuse=\${HONE_E2E_REUSE_BUILD:-} html=\${PLAYWRIGHT_HTML_OUTPUT_DIR:-} :: $*"; case "$*" in *--grep-invert*) return ${o.rcParallel ?? 0};; *) return ${o.rcExclusive ?? 0};; esac; }`;
    let code = 0;
    let out = "";
    try {
      out = execFileSync("bash", ["-c", `${stub}\n${script}`], { encoding: "utf8", stdio: "pipe" });
    } catch (e) {
      const err = e as { status: number; stdout: string };
      code = err.status;
      out = err.stdout;
    }
    return { code, calls: out.split("\n").filter((l) => l.startsWith("CALL ")) };
  }

  it("the timed allocation only replaces extended pass A, retaining exclusive and failure evidence", () => {
    expect((e2e.env as Record<string, string>).BROWSER_ALLOCATION).toBe("${{ needs.changes.outputs.browser_allocation }}");
    expect(CI).toContain("browser_allocation: ${{ steps.allocation.outputs.plan }}");
    expect(CI).toContain('node scripts/ci/browser-allocation.mjs choose "$WIDTH" >> "$GITHUB_OUTPUT"');
    for (let shard = 1; shard <= BG.EXTENDED_SHARDS; shard++) {
      const r = runE2e({ extended: true, shard, allocation: "reviewed" });
      expect(r.code).toBe(0);
      expect(r.calls).toHaveLength(shard === 1 ? 2 : 1);
      expect(r.calls[0]).toContain(`--test-list /tmp/ordinary-${shard}.txt --workers=2 --grep-invert @exclusive`);
      if (shard === 1) expect(r.calls[1]).toContain("--workers=1 --grep @exclusive");
    }
    const targeted = runE2e({ extended: false, shard: 1, allocation: "reviewed" });
    expect(targeted.calls[0]).toContain("--shard=1/");
    for (const problem of [{ rcParallel: 1 }, { rcExclusive: 1 }, { prepare: 1 }]) {
      const r = runE2e({ extended: true, shard: 1, allocation: "reviewed", ...problem });
      expect(r.code).not.toBe(0);
      expect(r.calls.at(-1)).toContain("--workers=1 --grep @exclusive");
      if (problem.prepare) expect(r.calls).toHaveLength(1);
    }
  });

  it("the parallel pass reads the published worker count and divisor, and skips @exclusive", () => {
    for (const extended of [true, false]) {
      for (let shard = 1; shard <= shardCount(extended); shard++) {
        const parallel = runE2e({ extended, shard }).calls.filter((c) => c.includes("--grep-invert"));
        expect(parallel, `${extended ? "extended" : "targeted"} shard ${shard}`).toHaveLength(1);
        expect(parallel[0]).toContain(`--shard=${shard}/${shardCount(extended)} --workers=2 --grep-invert @exclusive`);
        expect(parallel[0]).toContain("reuse= html=");
        expect(parallel[0].includes("e2e/a.spec.ts"), "targeted hands Playwright exactly its selection").toBe(!extended);
      }
    }
    expect(String(e2e.run)).toContain('WORKERS="${{ needs.changes.outputs.browser_workers }}"');
    // The only literal worker count in the step is the @exclusive pass's 1.
    expect(String(e2e.run).match(/--workers=\S+/g)).toEqual(["--workers=${WORKERS}", "--workers=${WORKERS}", "--workers=1"]);
  });

  it("the @exclusive pass runs exactly once across the shards, alone, with its own output and report dirs", () => {
    for (const extended of [true, false]) {
      const calls = Array.from({ length: shardCount(extended) }, (_, i) => runE2e({ extended, shard: i + 1 }).calls);
      const exclusive = calls.flat().filter((c) => c.includes("--grep @exclusive"));
      expect(exclusive, extended ? "extended" : "targeted").toHaveLength(1);
      const [call] = exclusive;
      expect(calls[0]).toContain(call);
      expect(call).toContain("--workers=1 --grep @exclusive");
      expect(call).toContain("--output=test-results/exclusive-shard-1");
      expect(call).toMatch(/reuse=1 html=playwright-report-exclusive /);
      expect(call).not.toContain("--shard=");
      // Targeted: the same selection, which need not include an @exclusive spec.
      expect(call.includes("e2e/a.spec.ts")).toBe(!extended);
      expect(call.includes("--pass-with-no-tests")).toBe(!extended);
    }
    // The matrix starts at shard 1, so "shard 1" is a shard that always exists.
    expect(CI).toContain("`browser_shards=[${Array.from({ length: shardTotal }, (_, i) => i + 1).join(\",\")}]`");
  });

  it("both passes always run, and the step fails if either failed", () => {
    expect(runE2e({ extended: true, shard: 1 }).code).toBe(0);
    for (const [rcParallel, rcExclusive] of [[1, 0], [0, 1], [1, 1]]) {
      const r = runE2e({ extended: true, shard: 1, rcParallel, rcExclusive });
      expect(r.code, `parallel ${rcParallel}, exclusive ${rcExclusive}`).not.toBe(0);
      expect(r.calls, "a red parallel pass does not skip the exclusive one").toHaveLength(2);
    }
    expect(runE2e({ extended: false, shard: 2, rcParallel: 1 }).code).not.toBe(0);
  });

  it("the native 3G step stays on ONE worker over the published divisor", () => {
    const native = shardJob.steps.find((s) => s.id === "native3g")!;
    expect(native.run).toContain("--workers=1");
    expect(native.run).toContain('SHARD_TOTAL="${{ needs.changes.outputs.browser_shard_total }}"');
    expect(native.run).not.toMatch(/SHARD_TOTAL=\d/);
  });

  it("nightly runs EXTENDED_SHARDS core lanes at BROWSER_WORKERS workers, plus the @exclusive pass once", () => {
    type Lane = { lane: string; command?: string; runner_vcpus?: number; exclusive_pass?: boolean; needs_supabase?: boolean; needs_browsers?: boolean };
    const nd = yaml.load(NIGHTLY) as { jobs: Record<string, { strategy?: { matrix?: { include?: Lane[] } }; steps?: Step[] }> };
    const job = nd.jobs["full-matrix"];
    const core = (job.strategy?.matrix?.include ?? []).filter((l) => l.lane.startsWith("core browser e2e"));
    expect(core.map((l) => l.lane)).toEqual(Array.from({ length: BG.EXTENDED_SHARDS }, (_, i) => `core browser e2e (shard ${i + 1}/${BG.EXTENDED_SHARDS})`));
    core.forEach((l, i) => {
      expect(l.command).toBe(`npx playwright test --shard=${i + 1}/${BG.EXTENDED_SHARDS} --workers=${BG.BROWSER_WORKERS} --grep-invert @exclusive`);
      expect(l.runner_vcpus).toBe(BG.BROWSER_RUNNER_VCPUS);
      expect(l.needs_supabase).toBe(true);
      expect(l.needs_browsers).toBe(true);
    });
    expect(core.filter((l) => l.exclusive_pass === true).map((l) => l.lane)).toEqual([core[0].lane]);
    expect((job.strategy?.matrix?.include ?? []).filter((l) => l.exclusive_pass !== undefined)).toHaveLength(1);
    const steps = job.steps ?? [];
    const lane = steps.findIndex((s) => s.name === "Run lane");
    expect(steps[lane].id).toBe("lane");
    const exclusive = steps.filter((s) => (s.run ?? "").includes("@exclusive"));
    expect(exclusive).toHaveLength(1);
    expect(steps.indexOf(exclusive[0])).toBeGreaterThan(lane);
    expect(exclusive[0].if).toBe("${{ !cancelled() && matrix.exclusive_pass && steps.lane.outcome != 'skipped' }}");
    expect(exclusive[0].run).toBe("npx playwright test --workers=1 --grep @exclusive --output=test-results/exclusive");
    expect(exclusive[0].env?.HONE_E2E_REUSE_BUILD).toBe("1");
    expect(exclusive[0].env?.PLAYWRIGHT_HTML_OUTPUT_DIR).toBe("playwright-report-exclusive");
    const guard = steps.find((s) => /^Runner size guard/.test(s.name ?? ""))!;
    expect(guard.if).toBe("matrix.runner_vcpus");
    expect(guard.run).toContain("nproc");
    expect(guard.run).toContain("RE-MEASURE EXTENDED_SHARDS and the ceilings");
    expect(steps.indexOf(guard)).toBeLessThan(lane);
  });

  it("CLAUDE.md states the rule rather than the old single-worker isolation", () => {
    const claude = readFileSync("CLAUDE.md", "utf8");
    expect(claude).toMatch(/saturated before another shard is added/);
    expect(claude).toContain("`@exclusive`");
    expect(claude).toContain("BROWSER_RUNNER_VCPUS");
    expect(claude).toMatch(/re-measure `EXTENDED_SHARDS` and the shard ceilings/);
  });
});
