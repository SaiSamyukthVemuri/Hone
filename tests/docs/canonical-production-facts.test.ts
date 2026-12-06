import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";
import { currentProse, ignoreMarkers, matchAll } from "./helpers/canonical-facts";
import { aggregatorSteps, runAggregatorSteps } from "../ci/helpers/aggregator-steps";
// @ts-expect-error - .mjs utilities ship without type declarations
import { NEW_PRODUCTION_BRANCH, OLD_PRODUCTION_BRANCH } from "../../scripts/lib/production-branch.mjs";

const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

const CURRENT_STATE = read("docs/production/current-state.md");
const CAPABILITY_REGISTER = read("docs/production/capability-register.md");
const KNOWN_LIMITATIONS = read("docs/production/known-limitations.md");
const RELEASE_CHANGELOG = read("docs/production/release-changelog.md");
const MIGRATION_LEDGER = read("docs/production/migration-ledger.md");

const CANONICAL_RECORD = JSON.parse(read("docs/production/migration-state.json"));

const DERIVED = JSON.parse(
  execFileSync("node", [path.join(ROOT, "scripts/migration-state.mjs"), "--json"], {
    encoding: "utf8",
    cwd: ROOT,
  }),
);

function git(...args: string[]): string | null {
  try {
    return execFileSync("git", args, { encoding: "utf8", cwd: ROOT, stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

const GIT_AVAILABLE = git("rev-parse", "--git-dir") !== null;
const SHALLOW = git("rev-parse", "--is-shallow-repository") === "true";
const GIT_USABLE = GIT_AVAILABLE && !SHALLOW;

const FRESHNESS_RAW = process.env.CANONICAL_FRESHNESS ?? "enforce";
const FRESHNESS: "enforce" | "measure" = FRESHNESS_RAW === "measure" ? "measure" : "enforce";
const FRESHNESS_TAG = FRESHNESS === "measure" ? " [MEASURED, non-blocking]" : "";

export function gitPrerequisiteError(rule: string, available: boolean, shallow: boolean): string | null {
  if (available && !shallow) return null;
  return (
    `${rule} cannot run: ${available ? "this checkout is SHALLOW" : "git is not available"}. ` +
    "A canonical check that cannot run is a failure, not a pass (#825 6215529089). " +
    "Give the job full history (actions/checkout fetch-depth: 0)."
  );
}

function requireUsableGit(rule: string): void {
  if (GIT_USABLE) return;
  const err = gitPrerequisiteError(rule, GIT_AVAILABLE, SHALLOW);
  if (err) throw new Error(err);
}

type Git = (...args: string[]) => string | null;

function productionBranch(): string | null {
  return (
    currentProse(CURRENT_STATE).match(/\|\s*\*{0,2}Production branch\*{0,2}\s*\|\s*`([^`]+)`/i)?.[1] ??
    null
  );
}

export function resolveProductionRef(g: Git, branch: string | null): string | null {
  if (!branch) return null;
  const live = productionBranchAfterRename(g, branch);
  return (
    g("rev-parse", "--verify", "-q", `refs/remotes/origin/${live}^{commit}`) ??
    g("rev-parse", "--verify", "-q", `refs/heads/${live}^{commit}`)
  );
}

export function productionBranchAfterRename(g: Git, branch: string): string {
  if (branch !== OLD_PRODUCTION_BRANCH) return branch;
  return g("rev-parse", "--verify", "-q", `refs/remotes/origin/${NEW_PRODUCTION_BRANCH}^{commit}`)
    ? NEW_PRODUCTION_BRANCH
    : branch;
}

const RECORD_ONLY = /^docs\/production\//;

export function recordOnlySince(
  g: Git,
  recorded: string,
  target: string,
): { ok: true; commits: number } | { ok: false; reason: string } {
  if (recorded === target) return { ok: true, commits: 0 };
  if (g("merge-base", "--is-ancestor", recorded, target) === null) {
    return { ok: false, reason: `recorded HEAD ${recorded.slice(0, 8)} is not an ancestor of production ${target.slice(0, 8)}, or the ancestry cannot be inspected` };
  }
  const listed = g("rev-list", "--first-parent", `${recorded}..${target}`);
  if (listed === null) return { ok: false, reason: "the first-parent history cannot be listed" };
  const commits = listed.split("\n").filter(Boolean);
  for (const c of commits) {
    const parents = g("rev-list", "--parents", "-n", "1", c)?.split(" ") ?? [];
    if (parents.length < 2) return { ok: false, reason: `${c.slice(0, 8)} has no inspectable first parent` };
    const files = g("diff", "--name-only", "--no-renames", parents[1], c);
    if (files === null) return { ok: false, reason: `${c.slice(0, 8)}'s changed paths cannot be read` };
    const other = files.split("\n").filter(Boolean).filter((f) => !RECORD_ONLY.test(f));
    if (other.length) {
      return { ok: false, reason: `${c.slice(0, 8)} changes ${other.length} non-record path(s), e.g. ${JSON.stringify(other.slice(0, 6))}` };
    }
  }
  return { ok: true, commits: commits.length };
}

export async function runtimeChangedSince(g: Git, pinned: string, target: string): Promise<string[] | null> {
  const out = g("diff", "--name-only", "--no-renames", pinned, target);
  if (out === null) return null;
  const classify = await loadClassifier();
  return out
    .split("\n")
    .filter(Boolean)
    .filter((f) => nonShippingReason(f) === null && !classify([f]).docs_only);
}

export function freshnessOutcome(
  mode: "enforce" | "measure",
  rule: string,
  fresh: boolean,
  detail: string,
): { kind: "fresh" } | { kind: "warn"; line: string } | { kind: "fail"; message: string } {
  if (fresh) return { kind: "fresh" };
  if (mode === "measure") {
    return { kind: "warn", line: `::warning title=Canonical record STALE (non-blocking, ${rule})::${detail.replace(/\s+/g, " ")}` };
  }
  return { kind: "fail", message: `${rule} (enforced): ${detail}` };
}

export function emitWorkflowCommand(line: string, write: (text: string) => void = (t) => writeSync(1, t)): void {
  write(`\n${line}\n`);
}

function freshnessVerdict(rule: string, fresh: boolean, detail: string): void {
  const out = freshnessOutcome(FRESHNESS, rule, fresh, detail);
  if (out.kind === "warn") emitWorkflowCommand(out.line);
  if (out.kind === "fail") expect.fail(out.message);
}

const NON_SHIPPING_ROOTS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^tests\//, "unit, DB and migration tests: run in CI, absent from the bundle"],
  [/^e2e[a-z-]*\//, "Playwright specs and their fixtures: run against a build, never part of one"],
  [/^\.github\//, "workflows and templates: they decide what CI does, not what production serves"],
  [/^scripts\//, "operator and CI tooling — except those the production build runs"],
  [/^playwright(\.[\w.-]+)?\.config\./, "test-runner configuration"],
  [/^vitest(\.[\w.-]+)?\.config\./, "test-runner configuration"],
  [/^eslint\.config\./, "linter configuration: gates the build, never served by it"],
  [/^openwiki\//, "OpenWiki generated docs, Claim sidecars and run metadata: never built or served"],
  [/^\.openwikiignore$/, "OpenWiki read-boundary configuration: never built or served"],
];

function productionBuildScripts(): string[] {
  const pkg = JSON.parse(read("package.json")) as { scripts?: Record<string, string> };
  const build = pkg.scripts?.build ?? "";
  return [...build.matchAll(/\bscripts\/[\w./-]+\.(?:mjs|cjs|js|ts)\b/g)].map((m) => m[0]);
}
const PRODUCTION_BUILD_SCRIPTS = productionBuildScripts();

function nonShippingReason(file: string): string | null {
  if (PRODUCTION_BUILD_SCRIPTS.includes(file)) return null;
  for (const [re, why] of NON_SHIPPING_ROOTS) if (re.test(file)) return why;
  return null;
}

async function loadClassifier(): Promise<(files: string[]) => { docs_only: boolean }> {
  const mod = await import(path.join(ROOT, "scripts/classify-changes.mjs"));
  return (mod as { classify: (f: string[]) => { docs_only: boolean } }).classify;
}

export const PENDING_RELEASES_DIR = "docs/production/pending-releases";
export const MAX_COVERED_MERGES = 8;
export const MAX_COVERED_LAG_SECONDS = 72 * 60 * 60;

export type PendingReceipt = {
  pr: number;
  merge?: string;
  runtime: boolean;
  migrations: string[];
  release_receipt: string;
};

const RECEIPT_KEYS = new Set(["pr", "merge", "runtime", "migrations", "release_receipt"]);
const MERGE_SUBJECT = /^Merge pull request #(\d+) from /;
const GITHUB_COMMITTER = "GitHub <noreply@github.com>";
const SQUASH_SUBJECT = /^(?!Revert\b).*\(#(\d+)\)\s*$/;

export function parseReceipt(text: string): { ok: true; receipt: PendingReceipt } | { ok: false; reason: string } {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return { ok: false, reason: "not valid JSON" };
  }
  if (typeof v !== "object" || v === null || Array.isArray(v)) return { ok: false, reason: "not a JSON object" };
  const o = v as Record<string, unknown>;
  const extra = Object.keys(o).filter((k) => !RECEIPT_KEYS.has(k));
  if (extra.length) return { ok: false, reason: `unknown key(s) ${JSON.stringify(extra)}` };
  if (!Number.isInteger(o.pr) || (o.pr as number) <= 0) return { ok: false, reason: "pr must be a positive integer" };
  if (o.merge !== undefined && !(typeof o.merge === "string" && /^[0-9a-f]{40}$/.test(o.merge))) {
    return { ok: false, reason: "merge, when present, must be a full 40-character SHA" };
  }
  if (typeof o.runtime !== "boolean") return { ok: false, reason: "runtime must be true or false" };
  if (!Array.isArray(o.migrations) || !o.migrations.every((m) => typeof m === "string")) {
    return { ok: false, reason: "migrations must be an array of paths" };
  }
  if (o.release_receipt !== `01-ops/${o.pr}-release-receipt.json`) {
    return { ok: false, reason: `release_receipt must be 01-ops/${o.pr}-release-receipt.json` };
  }
  return { ok: true, receipt: o as unknown as PendingReceipt };
}

async function mergeFacts(
  g: Git,
  c: string,
): Promise<{ parents: number; pr: number | null; committer: string | null; firstParent: string | null; runtime: boolean; migrations: string[] } | null> {
  const parents = g("rev-list", "--parents", "-n", "1", c)?.split(" ").slice(1) ?? null;
  if (parents === null) return null;
  const subject = g("log", "-1", "--format=%s", c);
  if (subject === null) return null;
  const pr =
    parents.length === 2
      ? subject.match(MERGE_SUBJECT)?.[1]
      : parents.length === 1
        ? subject.match(SQUASH_SUBJECT)?.[1]
        : undefined;
  const firstParent = parents[0] ?? null;
  const committer = g("log", "-1", "--format=%cn <%ce>", c);
  const files = firstParent ? g("diff", "--name-only", "--no-renames", firstParent, c) : null;
  if (files === null) return null;
  const list = files.split("\n").filter(Boolean);
  const classify = await loadClassifier();
  return {
    parents: parents.length,
    pr: pr ? Number(pr) : null,
    committer,
    firstParent,
    runtime: list.some((f) => nonShippingReason(f) === null && !classify([f]).docs_only),
    migrations: list.filter((f) => f.startsWith("supabase/migrations/")).sort(),
  };
}

export async function receiptCoverage(
  g: Git,
  c: string,
  late: readonly PendingReceipt[],
): Promise<{ ok: true; runtime: boolean } | { ok: false; reason: string }> {
  const at = c.slice(0, 8);
  const facts = await mergeFacts(g, c);
  if (!facts) return { ok: false, reason: `${at} cannot be inspected` };
  if ((facts.parents !== 2 && facts.parents !== 1) || !facts.firstParent) {
    return { ok: false, reason: `${at} is not a two-parent merge or a one-parent squash merge` };
  }
  if (facts.pr === null) return { ok: false, reason: `${at} is not a GitHub pull-request merge or squash merge` };
  if (facts.parents === 1 && facts.committer !== GITHUB_COMMITTER) {
    return { ok: false, reason: `${at} is a one-parent commit whose committer is not ${GITHUB_COMMITTER}, so it is not a GitHub squash merge` };
  }

  let receipt: PendingReceipt | null = null;
  const named = late.filter((r) => r.merge === c);
  if (named.length > 1) return { ok: false, reason: `${at} is named by ${named.length} late receipts` };
  if (named.length === 1) {
    receipt = named[0];
  } else {
    const file = `${PENDING_RELEASES_DIR}/${facts.pr}.json`;
    const text = g("show", `${c}:${file}`);
    if (text === null) return { ok: false, reason: `${at} (#${facts.pr}) has no receipt` };
    if (g("cat-file", "-e", `${facts.firstParent}:${file}`) !== null) {
      return { ok: false, reason: `${at}: ${file} already existed before this merge, so it does not cover it` };
    }
    const parsed = parseReceipt(text);
    if (!parsed.ok) return { ok: false, reason: `${at}: ${file} is malformed: ${parsed.reason}` };
    if (parsed.receipt.merge !== undefined && parsed.receipt.merge !== c) {
      return { ok: false, reason: `${at}: ${file} names a different merge` };
    }
    receipt = parsed.receipt;
  }
  if (receipt.pr !== facts.pr) return { ok: false, reason: `${at} merges #${facts.pr} but its receipt is for #${receipt.pr}` };
  if (receipt.runtime !== facts.runtime) {
    return { ok: false, reason: `${at}'s receipt says runtime:${receipt.runtime}, but its diff is runtime:${facts.runtime}` };
  }
  const declared = [...receipt.migrations].sort();
  if (JSON.stringify(declared) !== JSON.stringify(facts.migrations)) {
    return { ok: false, reason: `${at}'s receipt declares migrations ${JSON.stringify(declared)}, but it changes ${JSON.stringify(facts.migrations)}` };
  }
  return { ok: true, runtime: facts.runtime };
}

export async function coveredSince(
  g: Git,
  recorded: string,
  target: string,
  late: readonly PendingReceipt[],
): Promise<{ ok: true; commits: number; covered: string[] } | { ok: false; reason: string }> {
  if (recorded === target) return { ok: true, commits: 0, covered: [] };
  if (g("merge-base", "--is-ancestor", recorded, target) === null) {
    return { ok: false, reason: `recorded HEAD ${recorded.slice(0, 8)} is not an ancestor of production ${target.slice(0, 8)}, or the ancestry cannot be inspected` };
  }
  const listed = g("rev-list", "--first-parent", `${recorded}..${target}`);
  if (listed === null) return { ok: false, reason: "the first-parent history cannot be listed" };
  const commits = listed.split("\n").filter(Boolean);
  const covered: string[] = [];
  for (const c of commits) {
    const parent = g("rev-parse", "-q", "--verify", `${c}^1`);
    if (parent !== null && recordOnlySince(g, parent, c).ok) continue;
    const cov = await receiptCoverage(g, c, late);
    if (!cov.ok) return { ok: false, reason: `${c.slice(0, 8)} is neither record-only nor receipt-covered: ${cov.reason}` };
    covered.push(c);
  }
  return { ok: true, commits: commits.length, covered };
}

export async function runtimeCoveredSince(
  g: Git,
  pinned: string,
  recorded: string,
  target: string,
  late: readonly PendingReceipt[],
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const listed = g("rev-list", "--first-parent", `${pinned}..${target}`);
  if (listed === null) return { ok: false, reason: "the first-parent history cannot be listed" };
  const afterRecorded = new Set(
    g("merge-base", "--is-ancestor", recorded, target) === null
      ? []
      : (g("rev-list", "--first-parent", `${recorded}..${target}`) ?? "").split("\n").filter(Boolean),
  );
  for (const c of listed.split("\n").filter(Boolean)) {
    const parent = g("rev-parse", "-q", "--verify", `${c}^1`);
    if (parent === null) return { ok: false, reason: `${c.slice(0, 8)} has no inspectable first parent` };
    const shipped = await runtimeChangedSince(g, parent, c);
    if (shipped === null) return { ok: false, reason: `${c.slice(0, 8)}'s changed paths cannot be read` };
    if (shipped.length === 0) continue;
    if (!afterRecorded.has(c)) {
      return {
        ok: false,
        reason:
          `${c.slice(0, 8)} ships ${JSON.stringify(shipped.slice(0, 6))} but lies at or before the recorded ` +
          `Current Git branch HEAD ${recorded.slice(0, 8)}: the refresh that recorded past it must also move the runtime pin`,
      };
    }
    const cov = await receiptCoverage(g, c, late);
    if (!cov.ok) return { ok: false, reason: `${c.slice(0, 8)} ships ${JSON.stringify(shipped.slice(0, 6))} and is not covered: ${cov.reason}` };
  }
  return { ok: true };
}

export async function a3Decision(
  g: Git,
  pinned: string,
  recorded: string | null,
  target: string,
  late: readonly PendingReceipt[],
): Promise<{ fresh: boolean; covered: { ok: true } | { ok: false; reason: string } | null }> {
  const covered =
    recorded === null
      ? ({ ok: false, reason: "current-state records no Current Git branch HEAD to bound coverage" } as const)
      : await runtimeCoveredSince(g, pinned, recorded, target, late);
  return { fresh: covered.ok, covered };
}

export function coveredLag(
  g: Git,
  covered: readonly string[],
  target: string,
): { ok: true } | { ok: false; reason: string } {
  if (covered.length > MAX_COVERED_MERGES) {
    return { ok: false, reason: `${covered.length} receipt-covered merges follow the recorded HEAD; the bound is ${MAX_COVERED_MERGES}` };
  }
  if (covered.length === 0) return { ok: true };
  const time = (c: string) => Number(g("log", "-1", "--format=%ct", c));
  const tip = time(target);
  const oldest = Math.min(...covered.map(time));
  if (!Number.isFinite(tip) || !Number.isFinite(oldest)) return { ok: false, reason: "commit times cannot be read" };
  if (tip - oldest > MAX_COVERED_LAG_SECONDS) {
    return { ok: false, reason: `the oldest receipt-covered merge trails production by ${Math.round((tip - oldest) / 3600)}h; the bound is ${MAX_COVERED_LAG_SECONDS / 3600}h` };
  }
  return { ok: true };
}

function loadLateReceipts(target: string | null): PendingReceipt[] {
  const texts = new Map<string, string>();
  const dir = path.join(ROOT, PENDING_RELEASES_DIR);
  let names: string[] = [];
  try {
    names = readdirSync(dir).filter((f) => f.endsWith(".json"));
  } catch {
    names = [];
  }
  for (const f of names) texts.set(`checkout:${f}`, readFileSync(path.join(dir, f), "utf8"));
  if (target) {
    const listed = git("ls-tree", "--name-only", `${target}:${PENDING_RELEASES_DIR}`);
    for (const f of (listed ?? "").split("\n").filter((n) => n.endsWith(".json"))) {
      const text = git("show", `${target}:${PENDING_RELEASES_DIR}/${f}`);
      if (text !== null) texts.set(`production:${f}`, text);
    }
  }
  return collectLateReceipts(texts);
}

export function collectLateReceipts(texts: ReadonlyMap<string, string>): PendingReceipt[] {
  const seen = new Set<string>();
  const out: PendingReceipt[] = [];
  for (const [where, text] of texts) {
    const parsed = parseReceipt(text);
    if (!parsed.ok) throw new Error(`pending-release receipt ${where} is malformed: ${parsed.reason}`);
    const r = parsed.receipt;
    if (!r.merge) continue;
    const key = JSON.stringify([r.pr, r.merge, r.runtime, [...r.migrations].sort(), r.release_receipt]);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(r);
  }
  return out;
}

const CURRENT_MAX_PATTERNS: readonly RegExp[] = [
  /\b(?:production|hosted|repository|repo)\b[^.\n|]{0,30}\bmax(?:imum)?\b\s*(?:\bis\b|\bare\b|=|:)\s*(?:\bnow\b\s*)?\*{0,2}`?(0\d{3})\b/gi,
  /\|\s*\*{0,2}(?:Hosted|Production|Repo(?:sitory)?)[^|]{0,40}migration\s+max\*{0,2}\s*\|\s*\*{0,2}`?(0\d{3})\b/gi,
  /\b(?:migration|production|hosted|repo(?:sitory)?)\s+max\b[^.\n]{0,20}\bis\s+now\b\s*\*{0,2}`?(0\d{3})\b/gi,
  /\bmax\b[^.\n]{0,40}\bare\s+both\b\s*\*{0,2}`?(0\d{3})\b/gi,
  /\bmax\b\s*=\s*(?:\w+\s+max\s*=\s*)?\*{0,2}`?(0\d{3})\b/gi,
];

const POSITION_SUBJECT = String.raw`(?:production|hosted|repo(?:sitory)?|current\s+hosted|current\s+production)`;
const POSITION_VERB = String.raw`(?:is|are|sits|stands|remains|rests|runs|run|has\s+reached|have\s+reached|reaches)`;
const CURRENT_POSITION_PATTERNS: readonly RegExp[] = [
  new RegExp(
    String.raw`\b${POSITION_SUBJECT}\b[^.\n|;]{0,30}?(?:\bnow\b|\bcurrently\b)?\s*\b${POSITION_VERB}\b\s*(?:\bnow\b|\bcurrently\b)?\s*(?:\bat\b|\bon\b)?\s*(?:\bmigration\b\s*)?\*{0,2}\`?(0\d{3})\b`,
    "gi",
  ),
  new RegExp(
    String.raw`\b(?:current|hosted|production|repo(?:sitory)?)\b[^.\n|;]{0,24}?\bmigration\b\s*${POSITION_VERB}\s*(?:\bnow\b|\bcurrently\b)?\s*\*{0,2}\`?(0\d{3})\b`,
    "gi",
  ),
];

const NEXT_FREE_PATTERNS: readonly RegExp[] = [
  /\bnext\s+(?:free\s+)?migration\s+(?:number\s+)?(?:\bis\b|=|:)\s*\*{0,2}`?(0\d{3})\b/gi,
  /\bnext\s+free\s+(?:migration\s+)?number\s+(?:\bis\b|=|:)\s*\*{0,2}`?(0\d{3})\b/gi,
];

export const findCurrentMaxAssertions = (t: string) =>
  matchAll(t, [...CURRENT_MAX_PATTERNS, ...CURRENT_POSITION_PATTERNS]);
export const findNextFreeAssertions = (t: string) => matchAll(t, NEXT_FREE_PATTERNS);

const STALE_EXERCISE_PATTERNS: readonly RegExp[] = [
  /session_copy_operations`?[^.\n]{0,40}(?:=|holds)\s*\*{0,2}`?0\s*rows/gi,
  /whole-session\s+copy\b[^.\n]{0,120}\b(?:NOT|never)\s+production[\s-]exercis/gi,
  /Production\s+exercise:\s*\*{0,2}none/gi,
];

const BARE_UNEXERCISED = /\b(?:NOT|never)\s+production[\s-]exercised\b/gi;

function wholeSessionCopyContext(doc: string): string {
  const lines = doc.split("\n");
  const out: string[] = [];
  let inSection = false;
  for (const line of lines) {
    if (/^#{2,3}\s/.test(line)) inSection = /whole-session copy/i.test(line);
    if (inSection) out.push(line);
  }
  return out.join("\n");
}

export const findStaleExerciseClaims = (t: string) => [
  ...matchAll(t, STALE_EXERCISE_PATTERNS),
  ...matchAll(wholeSessionCopyContext(t), [BARE_UNEXERCISED]),
];

const L2_TITLE = /^##\s+L2\s+—\s+No real production whole-session copy has ever been performed.*$/m;

function tenantRow(slug: string): number[] | null {
  const row = currentProse(CURRENT_STATE)
    .split("\n")
    .find((l) => l.trim().startsWith("|") && l.split("|")[1]?.replace(/[`*\s]/g, "") === slug.replace(/[`*\s]/g, ""));
  if (!row) return null;
  return [...row.matchAll(/\|\s*\*{0,2}(\d+)\*{0,2}\s*(?=\|)/g)].map((m) => Number(m[1]));
}

function allTenantTotals(): { clients: number; appointments: number } {
  const row = currentProse(CURRENT_STATE)
    .split("\n")
    .find((l) => /^\|\s*\*{0,2}All tenants/i.test(l));
  expect(row, "current-state §0 must carry an All tenants row").toBeTruthy();
  const nums = [...(row as string).matchAll(/\*\*(\d+)\*\*/g)].map((m) => Number(m[1]));
  expect(
    nums.length,
    "the All tenants row must state clients and appointments in bold",
  ).toBeGreaterThanOrEqual(2);
  return { clients: nums[0], appointments: nums[1] };
}

export function findSyntheticAsCustomer(text: string, totals: number[]): string[] {
  const hits: string[] = [];
  for (const line of text.split("\n")) {
    if (!/\b(?:real[\s-]customer|customer activity|(?:Willow|the pilot studio))\b/i.test(line)) continue;
    const LABELLED = /\ball[\s-]tenants?\b|\bincludes?\s+synthetic\b/i;
    const DISCLAIMED =
      /\bnot\b[^.]{0,48}\bcustomer\b|\bnever\s+present\b|\bis not the same as\b|\bnot\b[^.]{0,32}\bremainder\b/i;
    if (LABELLED.test(line) || DISCLAIMED.test(line)) continue;
    for (const total of totals) {
      if (new RegExp(`\\b${total}\\b`).test(line)) {
        hits.push(line.replace(/\s+/g, " ").trim().slice(0, 140));
      }
    }
  }
  return hits;
}

function ledgerCurrentBlock(): string {
  const lines = MIGRATION_LEDGER.split("\n");
  const start = lines.findIndex((l) => /^##\s+Current state\b/.test(l));
  expect(start, "migration-ledger.md must carry a '## Current state' block").toBeGreaterThan(-1);
  const rest = lines.slice(start + 1);
  const offset = rest.findIndex((l) => l.startsWith("## "));
  return lines.slice(start, offset === -1 ? undefined : start + 1 + offset).join("\n");
}

const NO_CURRENT_MAX_DOCS = [
  ["docs/production/current-state.md", CURRENT_STATE],
  ["docs/production/capability-register.md", CAPABILITY_REGISTER],
  ["docs/production/known-limitations.md", KNOWN_LIMITATIONS],
] as const;

const MIGRATION_POINTER_DOCS = [
  ...NO_CURRENT_MAX_DOCS,
  ["README.md", read("README.md")],
  ["docs/09_DATABASE_AND_RLS.md", read("docs/09_DATABASE_AND_RLS.md")],
  ["docs/10_DEPLOYMENT_AND_ENV.md", read("docs/10_DEPLOYMENT_AND_ENV.md")],
] as const;

function changelogPreamble(): string {
  const idx = RELEASE_CHANGELOG.indexOf("\n## ");
  return idx === -1 ? RELEASE_CHANGELOG : RELEASE_CHANGELOG.slice(0, idx);
}

function declaredUnhostedVersions(declared: unknown): Set<string> {
  const out = new Set<string>();
  if (!Array.isArray(declared)) return out;
  for (const e of declared) {
    for (const v of Array.isArray(e?.unhosted_below) ? e.unhosted_below : []) {
      if (typeof v === "string" && /^\d{4}$/.test(v)) out.add(v);
    }
  }
  return out;
}

function repoHostedShapeViolations(i: {
  repo: number; hosted: number; pending: string[]; versions: string[];
  skipped: number[]; declaredUnhosted: Set<string>;
  reserved?: number[];
}): string[] {
  const out: string[] = [];
  if (i.hosted > i.repo) {
    out.push("hosted is AHEAD of the repository: production holds a migration this repo does not contain, which no review can reach");
  }
  const below = i.pending.filter((v) => Number(v) <= i.hosted);
  const above = i.pending.filter((v) => Number(v) > i.hosted);
  for (const v of below) {
    if (!i.declaredUnhosted.has(v)) out.push(`${v} is pending below the hosted head but is not declared in hosted_out_of_order`);
  }
  if (above.length === 0) {
    if (i.repo !== i.hosted) out.push("PARITY expected (nothing pending above hosted) but repo max differs from hosted max");
    return out;
  }
  if (!(i.repo > i.hosted)) out.push("pending above hosted but the repo max is not above hosted");
  const expectedSuffix = i.versions.filter((v) => Number(v) > i.hosted);
  if (JSON.stringify(above) !== JSON.stringify(expectedSuffix)) out.push(`pending above hosted is not exactly the suffix ${expectedSuffix.join(",")}`);
  const skipped = new Set([...i.skipped, ...(i.reserved ?? [])]);
  const contiguous: string[] = [];
  for (let n = i.hosted + 1; n <= i.repo; n += 1) if (!skipped.has(n)) contiguous.push(String(n).padStart(4, "0"));
  if (JSON.stringify(above) !== JSON.stringify(contiguous)) out.push("the pending suffix has a HOLE in it: a migration between the hosted head and the repo max is missing from the repository");
  if (above[above.length - 1] !== String(i.repo).padStart(4, "0")) out.push("the repo max is not the last pending entry");
  return out;
}

describe("canonical production docs: no independently hardcoded CURRENT migration state", () => {
  it("current-state, capability-register, known-limitations, README, docs/09 and docs/10 assert no current migration max", () => {
    for (const [name, doc] of MIGRATION_POINTER_DOCS) {
      const hits = findCurrentMaxAssertions(currentProse(doc));
      expect(
        hits,
        `${name} states a current migration maximum in prose. Reference ` +
          `docs/production/migration-state.json (hosted) or npm run migration:state ` +
          `(repo/next-free) instead. Offending text: ${JSON.stringify(hits)}`,
      ).toEqual([]);
    }
  });

  it("none of those docs states a next-free migration number either", () => {
    for (const [name, doc] of MIGRATION_POINTER_DOCS) {
      const hits = findNextFreeAssertions(currentProse(doc));
      expect(
        hits,
        `${name} states a next-free migration number, which is derived and goes ` +
          `stale on the next apply. Offending text: ${JSON.stringify(hits)}`,
      ).toEqual([]);
    }
  });

  it("the release-changelog PREAMBLE presents no current migration max or head", () => {
    const preamble = currentProse(changelogPreamble());
    expect(
      findCurrentMaxAssertions(preamble),
      "the changelog preamble must not restate the current migration max — it read " +
        "'the production migration max is 0157' long after production moved past it",
    ).toEqual([]);
    expect(findNextFreeAssertions(preamble)).toEqual([]);
    expect(
      preamble,
      "the changelog preamble must not pin a runtime-bearing head either; " +
        "current state lives in current-state.md",
    ).not.toMatch(/runtime-bearing head is\s*\*{0,2}`?[0-9a-f]{6,}/i);
  });

  it("HISTORICAL migration literals remain legal — this guard bans assertions, not numbers", () => {
    expect(RELEASE_CHANGELOG).toMatch(/\*\*0157\*\*/);
    expect(MIGRATION_LEDGER).toMatch(/\|\s*\*\*Hosted \(production\) migration max\*\*\s*\|\s*\*\*0165\*\*/);
    expect(
      MIGRATION_LEDGER.match(/^##\s+Previous state\b/gm)?.length ?? 0,
      "the ledger's frozen history must survive intact",
    ).toBeGreaterThan(5);
  });
});

describe("canonical production docs: the ledger's current block agrees with the canonical record", () => {
  const block = ledgerCurrentBlock();

  it("states the hosted max declared in migration-state.json", () => {
    const hosted = block.match(
      /\|\s*\*\*Hosted \(production\) migration max\*\*\s*\|\s*\*\*(\d{4})\*\*/,
    );
    expect(hosted, "the current block must carry a hosted-max row").toBeTruthy();
    expect(
      hosted?.[1],
      "the ledger's CURRENT hosted max must equal migration-state.json — the previous " +
        "guard matched a frozen historical block instead and passed while 20 migrations " +
        "of drift accumulated",
    ).toBe(CANONICAL_RECORD.hosted_migration_max);
  });

  it("states the repo max derived from filenames", () => {
    const repo = block.match(/\|\s*\*\*Repo migration max\*\*\s*\|\s*\*\*(\d{4})\*\*/);
    expect(repo, "the current block must carry a repo-max row").toBeTruthy();
    expect(repo?.[1]).toBe(DERIVED.repo_migration_max);
  });

  it("states the derived next free number, and never claims it", () => {
    const next = block.match(/Next free number is \*\*(\d{4})\*\*/);
    expect(next, "the current block must state the next free number").toBeTruthy();
    expect(Number(next?.[1])).toBe(DERIVED.next_free_migration_number);
    expect(
      block,
      "an available number must be recorded as NOT claimed, so a later reader cannot " +
        "mistake availability for allocation",
      ).toMatch(/not claimed/i);
  });

  it("the canonical record and the derived state agree about HOSTED state", () => {
    expect(DERIVED.hosted_migration_max).toBe(CANONICAL_RECORD.hosted_migration_max);
  });

  it("repo/hosted is either PARITY or MIGRATION-FIRST PENDING, never anything else", () => {
    expect(
      repoHostedShapeViolations({
        repo: Number(DERIVED.repo_migration_max),
        hosted: Number(DERIVED.hosted_migration_max),
        pending: DERIVED.pending_migrations,
        versions: DERIVED.versions,
        skipped: DERIVED.permanently_skipped.map((v: string) => Number(v)),
        declaredUnhosted: declaredUnhostedVersions(DERIVED.hosted_out_of_order),
        reserved: DERIVED.reserved_unallocated_above_hosted.map((v: string) => Number(v)),
      }),
    ).toEqual([]);
  });

  it("every reserved-unallocated declaration is valid (above hosted, below the repo max, no repo file)", () => {
    expect(DERIVED.invalid_reserved_declarations).toEqual([]);
  });

  describe("repo/hosted shape rule (pure)", () => {
    const base = {
      repo: 248, hosted: 248,
      versions: ["0245", "0246", "0247", "0248"], skipped: [158],
    };
    const shape = (o: Partial<Parameters<typeof repoHostedShapeViolations>[0]>) =>
      repoHostedShapeViolations({ ...base, pending: [], declaredUnhosted: new Set<string>(), ...o });

    it("PARITY: nothing pending, repo == hosted", () => {
      expect(shape({})).toEqual([]);
    });
    it("a DECLARED unhosted version with a repo file below hosted is admitted (repo == hosted)", () => {
      expect(shape({ pending: ["0247"], declaredUnhosted: new Set(["0247"]) })).toEqual([]);
    });
    it("a declared-below version AND a contiguous suffix above hosted are admitted together", () => {
      expect(shape({
        repo: 250, versions: ["0246", "0247", "0248", "0249", "0250"], skipped: [],
        pending: ["0247", "0249", "0250"], declaredUnhosted: new Set(["0247"]),
      })).toEqual([]);
    });
    it("NEGATIVE CONTROL: an UNDECLARED version below hosted still fails", () => {
      expect(shape({ pending: ["0247"] }).join(" ")).toMatch(/0247.*not declared/);
    });
    it("NEGATIVE CONTROL: the suffix above hosted keeps its contiguity check (a hole fails)", () => {
      expect(shape({
        repo: 251, versions: ["0248", "0250", "0251"], skipped: [],
        pending: ["0250", "0251"],
      }).join(" ")).toMatch(/HOLE/);
    });
    const gap = { repo: 252, hosted: 248, versions: ["0252"], skipped: [] as number[], pending: ["0252"] };
    it("a hole between hosted and the pending suffix is admitted ONLY when every missing number is declared reserved", () => {
      expect(shape({ ...gap }).join(" ")).toMatch(/HOLE/);
      expect(shape({ ...gap, reserved: [249, 250, 251] })).toEqual([]);
    });
    it("NEGATIVE CONTROL: a reservation that leaves one hole undeclared still fails", () => {
      expect(shape({ ...gap, reserved: [249, 251] }).join(" ")).toMatch(/HOLE/);
    });
    it("NEGATIVE CONTROL: hosted ahead of the repo fails", () => {
      expect(shape({ repo: 246, hosted: 248 }).join(" ")).toMatch(/AHEAD/);
    });
    it("NEGATIVE CONTROL: nothing pending but repo ahead of hosted fails", () => {
      expect(shape({ repo: 249, versions: ["0248", "0249"] }).join(" ")).toMatch(/PARITY/);
    });
  });

  it("no UNDECLARED gap below the hosted head, and every out-of-order declaration is true", () => {
    expect(DERIVED.undeclared_gaps, "a migration number below the hosted head is missing and undeclared").toEqual([]);
    expect(DERIVED.invalid_out_of_order_declarations).toEqual([]);
  });

  it("the ledger's current block never claims parity while something is pending", () => {
    if (DERIVED.pending_migrations.length === 0) return;
    expect(
      block,
      "the current ledger block claims parity while migrations are pending",
    ).not.toMatch(/hosted == repo/i);
    expect(
      block,
      "the current ledger block claims nothing is pending while migrations are pending",
    ).not.toMatch(/Nothing pending/i);
    for (const v of DERIVED.pending_migrations) {
      expect(block, `the current block does not name pending migration ${v}`).toContain(v);
    }
  });

  const MUTABLE_RELATIONSHIP_CLAIMS: ReadonlyArray<{ label: string; re: RegExp }> = [
    {
      label: "asserts repo and hosted are at parity / reconcile",
      re: /\brepo(sitory)?\b[^.]{0,40}\band hosted\b[^.]{0,80}\b(are at parity|at parity|reconciles?|reconciled)\b/i,
    },
    {
      label: "asserts nothing is pending",
      re: /\b(migration|repo(sitory)?|hosted)\b[^.]{0,120}\bnothing pending\b/i,
    },
    { label: "asserts no migrations are pending", re: /\bno migrations?\s+(are\s+)?pending\b/i },
    {
      label: "asserts repo and hosted are equal (either operand order)",
      re: /\b(hosted\s*={1,3}\s*repo(sitory)?|repo(sitory)?\s*={1,3}\s*hosted)\b/i,
    },
    {
      label: "asserts a repo/hosted inequality (either operand order)",
      re: /\b(repo(sitory)?\s*[<>]\s*hosted|hosted\s*[<>]\s*repo(sitory)?)\b/i,
    },
    {
      label: "names a specific pending migration",
      re: /\b0\d{3}\b[^.]{0,60}\bis\s+(currently\s+)?pending\b/i,
    },
  ];

  const flatCurrent = (doc: string) => currentProse(doc).replace(/\s+/g, " ");

  const NON_LEDGER_CANONICAL: ReadonlyArray<[string, string]> = [
    ["current-state.md", CURRENT_STATE],
    ["capability-register.md", CAPABILITY_REGISTER],
    ["known-limitations.md", KNOWN_LIMITATIONS],
    ["release-changelog.md (preamble)", changelogPreamble()],
  ];

  function relationshipClaims(text: string): string[] {
    const flat = text.replace(/\s+/g, " ");
    return MUTABLE_RELATIONSHIP_CLAIMS.filter((c) => c.re.test(flat)).map((c) => c.label);
  }

  it("NO canonical current prose outside the ledger copies the migration relationship", () => {
    for (const [name, doc] of NON_LEDGER_CANONICAL) {
      expect(
        relationshipClaims(flatCurrent(doc)),
        `${name} carries its own copy of a mutable migration-state relationship; ` +
          `reference migration-state.json / npm run migration:state / migration-ledger.md instead`,
      ).toEqual([]);
    }
  });

  it("NEGATIVE CONTROL: each stale shape is caught, in EVERY document collection", () => {
    const shapes = [
      "Repo and hosted migration state are at parity, with nothing pending.",
      "Repository and hosted migration state reconcile, with nothing pending and nothing remote-only.",
      "There are no migrations pending.",
      "Migration state: hosted == repo.",
      "Migration state: repo == hosted.",
      "Migration state: repository == hosted.",
      "Migration state: repo > hosted.",
      "Migration state: hosted < repo.",
    ];
    for (const shape of shapes) {
      expect(relationshipClaims(shape), `not caught: ${shape}`).not.toEqual([]);
    }
    for (const [name, doc] of NON_LEDGER_CANONICAL) {
      const poisoned = `${flatCurrent(doc)} ${shapes[0]}`;
      expect(relationshipClaims(poisoned), `${name} would not have been checked`).not.toEqual([]);
    }
  });

  it("operand order alone cannot defeat the equality rule", () => {
    for (const [a, b] of [
      ["Migration state: hosted == repo.", "Migration state: repo == hosted."],
      ["Migration state: hosted = repository.", "Migration state: repository = hosted."],
      ["Migration state: repo > hosted.", "Migration state: hosted < repo."],
    ]) {
      expect(relationshipClaims(a), `not caught: ${a}`).not.toEqual([]);
      expect(relationshipClaims(b), `not caught in reversed order: ${b}`).not.toEqual([]);
    }
  });

  it("ordinary uses of `pending` and `parity` stay legal", () => {
    for (const benign of [
      "12 pending_invitations all-tenant, 5 of them expired.",
      "The reconciled position with apply evidence is migration-ledger.md.",
      "repo max and the next free number are derived by `npm run migration:state`.",
      "Reproduced on a CI-parity database, then independently re-reproduced.",
      "export-emission-parity.test.ts builds a real archive and compares it.",
      "A pending invitation is not an appointment.",
      "The guard asserts `wait_event_type == 'Lock'` before proceeding.",
      "hosted_migration_max is declared in migration-state.json.",
    ]) {
      expect(relationshipClaims(benign), `false positive: ${benign}`).toEqual([]);
    }
  });

  it("historical claims inside an auditable ignore region remain allowed", () => {
    const doc = [
      "# synthetic",
      "<!-- canonical-facts:ignore-start reason=then-state -->",
      "Repo and hosted migration state are at parity, with nothing pending.",
      "<!-- canonical-facts:ignore-end -->",
      "Current prose says nothing about the relationship.",
    ].join("\n");
    expect(relationshipClaims(doc.replace(/\s+/g, " ")), "the control text is not detectable")
      .not.toEqual([]);
    expect(relationshipClaims(flatCurrent(doc))).toEqual([]);
  });

  it("the ledger keeps its authority to state the current relationship", () => {
    expect(relationshipClaims(block.replace(/\s+/g, " ")).length).toBeGreaterThan(0);
  });
});

describe("canonical production docs: whole-session copy is exercised, and L2 stays closed", () => {
  it("no CURRENT-state doc still claims whole-session copy is unexercised", () => {
    for (const [name, doc] of NO_CURRENT_MAX_DOCS) {
      const hits = findStaleExerciseClaims(currentProse(doc));
      expect(
        hits,
        `${name} still says whole-session copy is unexercised. It is: 24 production ` +
          `operations at Willow, 2026-07-28 to 2026-08-23. Offending text: ${JSON.stringify(hits)}`,
      ).toEqual([]);
    }
    expect(findStaleExerciseClaims(currentProse(changelogPreamble()))).toEqual([]);
  });

  it("the frozen #478 changelog row KEEPS its THEN-state wording", () => {
    expect(
      RELEASE_CHANGELOG,
      "PR #478's row must still say what was true when it shipped",
    ).toMatch(/\*\*#478\*\*[\s\S]{0,200}NOT production-exercised/);
  });

  it("L2's heading is preserved verbatim AND marked CLOSED", () => {
    const title = KNOWN_LIMITATIONS.match(L2_TITLE)?.[0];
    expect(title, "L2's historical heading must be preserved, not deleted").toBeTruthy();
    expect(
      title,
      "L2's heading states something that is no longer true, so it may only stand " +
        "while it is marked CLOSED on the same line — the convention L18 and L23 already use",
    ).toMatch(/\bCLOSED\b/);
  });

  it("L1 stays OPEN and keeps exercise separate from acceptance", () => {
    expect(
      KNOWN_LIMITATIONS,
      "L1 must still exist — production exercise did not close it",
    ).toMatch(/^##\s+L1\s+—\s+Chloe's human acceptance testing is outstanding\s*$/m);
    expect(
      currentProse(KNOWN_LIMITATIONS),
      "L1 must state plainly that usage is not acceptance",
    ).toMatch(/evidence of exercise, not of acceptance/i);
    expect(
      currentProse(KNOWN_LIMITATIONS),
      "L1 must not have been quietly marked closed alongside L2",
    ).not.toMatch(/^##\s+L1\s+—[^\n]*\bCLOSED\b/m);
  });

  it("no canonical doc claims Chloe has accepted anything", () => {
    for (const [name, doc] of NO_CURRENT_MAX_DOCS) {
      expect(
        currentProse(doc),
        `${name} must not record an acceptance that has not been given`,
      ).not.toMatch(/Chloe\s+(?:has\s+)?(?:accepted|signed off|validated)\b(?!\s+anything she)/i);
    }
  });
});

describe("canonical production docs: synthetic rows are never customer activity", () => {
  const totals = allTenantTotals();

  function forbiddenCustomerFigures(): number[] {
    const out = [totals.clients, totals.appointments];
    const twin = tenantRow("the synthetic twin");
    if (twin && twin.length >= 2) {
      out.push(totals.clients - twin[0], totals.appointments - twin[1]);
    }
    return [...new Set(out)].filter((n) => Number.isFinite(n) && n > 0);
  }

  it("current-state §0 classifies every tenant, naming the synthetic one", () => {
    const register = currentProse(CURRENT_STATE);
    expect(register, "the tenant register must exist").toMatch(/^##\s+0\.\s+Tenant register/m);
    expect(
      register,
      "the synthetic twin must be classified as synthetic, by name",
    ).toMatch(/the synthetic twin[^|]*\|[^|]*\*\*Synthetic\*\*/);
    expect(
      register,
      "the pilot studio must be classified as the real-customer tenant",
    ).toMatch(/\|\s*the pilot studio\s*\|[^|]*\*\*Real customer\*\*/);
    expect(
      register,
      "the register must warn that the non-synthetic remainder is NOT real-customer activity — " +
        "subtracting the Twin still leaves the controlled test studio",
    ).toMatch(/Non-synthetic is not the same as real-customer/i);
  });

  it("the stated real-customer figures are the pilot studio's row, not a subtraction", () => {
    const pilot = tenantRow("the pilot studio");
    expect(pilot, "§0 must carry a pilot studio row with numbers").toBeTruthy();
    const [clients, appts] = pilot as number[];
    const rule = currentProse(CURRENT_STATE).match(
      /Real-customer activity is (?:`the pilot studio`|the pilot studio) only:\s*\*{0,2}(\d+)\*{0,2}\s*clients,\s*\*{0,2}(\d+)\*{0,2}\s*appointments/i,
    );
    expect(
      rule,
      "§0's reading rule must state the customer figures explicitly, so they are tied to the " +
        "customer-classified tenant rather than inferred by subtracting the Twin",
    ).toBeTruthy();
    expect(Number(rule?.[1]), "customer clients must equal the pilot studio row").toBe(clients);
    expect(Number(rule?.[2]), "customer appointments must equal the pilot studio row").toBe(appts);
  });

  it("no CURRENT-state doc labels an all-tenant total as customer activity", () => {
    for (const [name, doc] of NO_CURRENT_MAX_DOCS) {
      const hits = findSyntheticAsCustomer(currentProse(doc), forbiddenCustomerFigures());
      expect(
        hits,
        `${name} presents an all-tenant total (which includes the Synthetic Twin) as ` +
          `real-customer activity. Label it, or use the Willow-only figure. ` +
          `Offending line(s): ${JSON.stringify(hits)}`,
      ).toEqual([]);
    }
  });

  it("the capability register defers tenant classification rather than restating it", () => {
    expect(
      CAPABILITY_REGISTER,
      "the register must point at current-state §0 rather than keeping a second copy " +
        "of the tenant classification, which is how the counts drifted in the first place",
    ).toMatch(/current-state\.md\)\s*\*\*§0\*\*|§0/);
  });
});

describe("canonical production docs: WAIT-02B's durable waitlist is recorded as ACTIVATED", () => {
  function durableFlagName(): string {
    const name = read("lib/booking/new-client-waitlist.ts").match(
      /DURABLE_SLUGS_ENV\s*=\s*\n?\s*"([A-Z0-9_]+)"/,
    )?.[1];
    expect(name, "the durable-waitlist env var name must be derivable").toBeTruthy();
    return name as string;
  }

  const SCANNED_DOCS = [
    ...NO_CURRENT_MAX_DOCS,
    ["docs/roadmap/CANONICAL_ROADMAP.md", read("docs/roadmap/CANONICAL_ROADMAP.md")],
    ["docs/03_SECURITY_AND_PRIVACY.md", read("docs/03_SECURITY_AND_PRIVACY.md")],
    ["docs/10_DEPLOYMENT_AND_ENV.md", read("docs/10_DEPLOYMENT_AND_ENV.md")],
  ] as const;

  it("current-state records the durable activation as a DATED BOUND, with a non-zero row count", () => {
    const cs = currentProse(CURRENT_STATE);
    expect(
      cs,
      "current-state must record the durable activation as a DATED BOUND -- one studio was " +
        "activated at the measured instants -- never as a current posture. Rows outlive the " +
        "flag, so they can bound an activation in time and can never report configuration now.",
    ).toMatch(/\bWAS activated at every measured instant\b/i);
    const stageA = cs.match(
      /###\s+WAIT-02B Stage A[\s\S]*?(?=\n###\s|\n##\s|$)/,
    )?.[0];
    expect(
      stageA,
      "current-state must still carry a WAIT-02B Stage A section for the durable-waitlist " +
        "posture to live in",
    ).toBeTruthy();
    expect(
      stageA,
      "the Stage A section must carry a MEASURED, NON-ZERO row count. A bare adjective, or a " +
        "count that lives somewhere else in the document, does not establish that production " +
        "is collecting.",
    ).toMatch(/\b[1-9]\d*\s*rows\b/i);
    expect(
      stageA,
      "...and the DATE it was measured, in the same section. A dated 31 is no more a standing " +
        "fact than a dated 0 was; an undated count is the exact defect the previous polarity " +
        "enforced, restated with the opposite number.",
    ).toMatch(/\b20\d\d-\d\d-\d\d\b/);
  });

  it("no canonical doc still calls the durable waitlist dormant, dark or zero-rowed", () => {
    const STALE: RegExp[] = [
      /durable[^.\n]{0,40}waitlist[^.\n]{0,40}\bis\s+(?:dormant|dark)\b/i,
      /durable[^.\n]{0,60}\b(?:reachable by nobody|unreachable|enabled for nobody)\b/i,
      /\b(?:reachable by nobody|enabled for nobody)[^.\n]{0,60}(?:durable|waitlist)/i,
      /waitlist[^.\n]{0,60}\bdormant and enabled for nobody\b/i,
      /\bNO STUDIO ENABLED\b/,
      /durable[^\n]{0,80}\bNOT STARTED\b/i,
      /durable\s+WAIT\s+(?:is|remains|stays)\s+(?:deliberately\s+|intentionally\s+)?OFF\b/i,
      /(?:Willow|the pilot studio)[^.\n]{0,40}durable[^.\n]{0,40}\b(?:is|remains|stays)\s+(?:deliberately\s+|intentionally\s+)?off\b/i,
      /\b(?:is|remains|stays)\b[^.\n]{0,60}\bdurable[-\u2011\s]?OFF\b/i,
      /\bNOT ENABLED anywhere\b/i,
      /durable[^.\n]{0,60}\b0 rows\b/i,
    ];

    const DISABLED_STATE: RegExp[] = [
      /\bNo studio (?:is|has been|was|had been) enabled\b/i,
      /\b(?:Willow|the pilot studio) is\s+\*{0,2}not\s+enabled\*{0,2}/i,
      /activation\s+(?:—|-|--)?\s*is ungranted/i,
      /Stage B2[^.\n]{0,40}\b(?:has not been granted|remains blocked|is ungranted)\b/i,
      /WAIT-01[^.\n]{0,60}\b(?:currently\s+)?serves\s+(?:NO|no|nobody|any)\b/i,
      /\bcurrently serves\s+(?:NO|no|nobody)\s+studio\b/i,
      /(?:allowlist|WAIT-01|durable|waitlist)[^.\n]{0,70}\bcurrently none\b/i,
      /\bcurrently none\b[^.\n]{0,70}(?:allowlist|WAIT-01|durable|waitlist)/i,
      /(?:allowlist|WAIT-01|durable|waitlist)[^.\n]{0,70}\bthere are\s+(?:currently\s+)?none\b/i,
      /\bthere are\s+(?:currently\s+)?none\b[^.\n]{0,70}(?:allowlist|WAIT-01|durable|waitlist)/i,
      /\ballowlist\s+names\s+(?:none|no studio)\b/i,
      /\ballowlist\s+(?:is|remains)\s+empty\b/i,
    ];

    const DATED = /\b(?:as of|as at|20\d\d-\d\d-\d\d)\b/i;
    const sentenceAround = (text: string, at: number): string => {
      const start = Math.max(0, text.lastIndexOf(".", at) + 1, text.lastIndexOf("\n", at) + 1);
      const dot = text.indexOf(".", at);
      const nl = text.indexOf("\n", at);
      const ends = [dot, nl].filter((n) => n !== -1);
      return text.slice(start, ends.length > 0 ? Math.min(...ends) : text.length);
    };
    for (const [name, doc] of SCANNED_DOCS) {
      const prose = currentProse(doc);
      for (const shape of STALE) {
        expect(
          prose.match(shape)?.[0] ?? null,
          `${name} still describes the durable waitlist with a posture production has ` +
            `disproved. Correct it, or move the sentence into an auditable ` +
            `canonical-facts:ignore block if it is being preserved as history.`,
        ).toBeNull();
      }
      for (const shape of DISABLED_STATE) {
        const hit = [...prose.matchAll(new RegExp(shape.source, `${shape.flags}g`))].find(
          (m) => !DATED.test(sentenceAround(prose, m.index ?? 0)),
        );
        expect(
          hit?.[0] ?? null,
          `${name} states a disabled posture as a STANDING claim. The committed rows bound the ` +
            `activation to 2026-08-25T22:27Z - 2026-09-15 and say nothing about what follows, ` +
            `so a later observation is legitimate -- DATE IT ("as of <date>") and it is ` +
            `admissible. What is banned is the undated standing form.`,
        ).toBeNull();
      }
    }
  });

  it("no canonical doc presents WAIT-01's email as Willow's commit point", () => {
    for (const [name, doc] of SCANNED_DOCS) {
      const prose = currentProse(doc);
      for (const shape of [
        /WAIT-01[\s\S]{0,90}?\b(?:enabled|live)\b[^\n]{0,40}?\b(?:at|for)\s+(?:Willow|the pilot studio)\b/i,
        /\b(?:Willow|the pilot studio)\b[^.\n]{0,50}\bWAIT-01\b[^.\n]{0,40}\bcommit point\b/i,
        /WAIT-01[^.\n]{0,40}\bcommit point\b[^.\n]{0,40}\b(?:Willow|the pilot studio)\b/i,
      ]) {
        expect(
          prose.match(shape)?.[0] ?? null,
          `${name} still presents WAIT-01's email as Willow's commit point. Willow has been ` +
            `on the durable commit point since on or before 2026-08-25.`,
        ).toBeNull();
      }
    }
  });

  it("the durable waitlist is never rounded down to flatly unexercised", () => {
    for (const [name, doc] of SCANNED_DOCS) {
      const prose = currentProse(doc);
      const shape =
        /durable[^.\n]{0,50}(?:waitlist|path)[^.\n]{0,60}\b(?:is|remains)\s+(?:still\s+)?not\s+(?:production-)?exercised\b/i;
      expect(
        prose.match(shape)?.[0] ?? null,
        `${name} calls the durable waitlist unexercised. Say "not exercised beyond joining" — ` +
          `31 rows were measured on 2026-09-19.`,
      ).toBeNull();
    }
  });

  it("no canonical doc still instructs enabling durable WAIT for Willow as future work", () => {
    for (const [name, doc] of SCANNED_DOCS) {
      const prose = currentProse(doc);
      for (const shape of [
        /\bthen\s+explicitly\s+enable\s+durable\b/i,
        /\b(?:before|prior to)\s+(?:Willow|the pilot studio)\s+migration\b/i,
        /\bsilently\s+durable-enabling\s+(?:Willow|the pilot studio)\b/i,
        /\b(?:before|prior to)\s+(?:(?:Willow|the pilot studio)\s+)?durable\s+cutover\b/i,
        /\bonly then\s+authoriz\w*[^.\n]{0,40}\bcutover\b/i,
        /\bauthorize\s+(?:Willow|the pilot studio)\s+durable\s+cutover\b/i,
        /\b(?:WAIT|waitlist|continuity)[^.\n]{0,60}\bbefore migration\b/i,
        /\bbefore migration\b[^.\n]{0,60}\b(?:WAIT|waitlist|rollout state)\b/i,
        /\bthen\s+(?:Willow|the pilot studio)\s+cutover\b/i,
        /\b(?:Willow|the pilot studio)\s+cutover\b[^.\n]{0,30}\bremain\w*/i,
        /\bremain\w*[^.\n]{0,40}\b(?:Willow|the pilot studio)\s+cutover\b/i,
      ]) {
        expect(
          prose.match(shape)?.[0] ?? null,
          `${name} carries a pre-cutover Willow instruction. The durable enable happened on ` +
            `or before 2026-08-25; what remains is retrospective reconciliation.`,
        ).toBeNull();
      }
    }
  });

  it("no doc presents 0199 as claimable — it is applied and frozen", () => {
    for (const [name, doc] of SCANNED_DOCS) {
      const prose = currentProse(doc);
      for (const shape of [
        /`?0199`?[^.\n]{0,40}\b(?:is|remains|stays)\s+(?:still\s+)?(?:unclaimed|unallocated|not claimed|not allocated|available|free)\b/i,
        /\bnext[- ]free[^.\n]{0,30}\b0199\b/i,
        /\bnext free (?:number|migration)[^.\n]{0,25}\b0199\b/i,
        /\b0199\b[^.\n]{0,30}\bclaimable\b/i,
      ]) {
        expect(
          prose.match(shape)?.[0] ?? null,
          `${name} presents 0199 as claimable. It was APPLIED to production on 2026-09-18 and ` +
            `is frozen; the next free number is 0200. An allocator acting on this collides ` +
            `with a live migration.`,
        ).toBeNull();
      }
    }
  });

  it("no doc infers CURRENT allowlist configuration from persisted rows", () => {
    for (const [name, doc] of SCANNED_DOCS) {
      const prose = currentProse(doc);
      for (const shape of [
        /\brows?\b[^.\n]{0,70}\b(?:prove|proves|proof|shows?|confirms?)\b[^.\n]{0,50}\b(?:currently|right now|today)\b[^.\n]{0,40}\b(?:named?|enabled|configured)\b/i,
        new RegExp(`${durableFlagName()}\`?\\s+(?:currently\\s+)?names\\b`, "i"),
        /\bproduction\s+(?:currently\s+)?names\s+one\s+studio\b/i,
        /\bPRODUCTION\s+ENABLES\s+ONE\s+STUDIO\b/,
        /\b(?:is|are)\s+ENABLED\s+for\s+one\s+studio\b/i,
        /(?<!\bwas\s)(?<!\bwere\s)\bENABLED\s+for\s+one\s+studio\b(?![^.\n]{0,60}\bat every measured instant\b)/i,
        /\bone studio (?:is|remains) on the durable allowlist\b/i,
        /\bONE STUDIO ENABLED\b(?![^.\n|]{0,80}\b(?:at every measured instant|dated bound|20\d\d-\d\d-\d\d)\b)/i,
        /\bONE STUDIO ON THE DURABLE ALLOWLIST\b(?![^.\n|]{0,80}\b(?:at every measured instant|dated bound|20\d\d-\d\d-\d\d)\b)/i,
        /(?<!\bwas\s)(?<!\bwere\s)\bACTIVATED\s+for\s+one\s+studio\b(?![^.\n|]{0,80}\b(?:at every measured instant|dated bound|20\d\d-\d\d-\d\d)\b)/i,
        /\bCurrent posture:\s*ACTIVATED\b/i,
      ]) {
        expect(
          prose.match(shape)?.[0] ?? null,
          `${name} infers CURRENT allowlist configuration from persisted rows. Rows prove the ` +
            `allowlists matched WHEN THEY WERE WRITTEN — state that dated bound, and confirm ` +
            `present configuration in the product instead.`,
        ).toBeNull();
      }
    }
  });

  it("the activation is never recorded as read from the environment variable", () => {
    const cs = currentProse(CURRENT_STATE);
    const durableFlag = read("lib/booking/new-client-waitlist.ts").match(
      /DURABLE_SLUGS_ENV\s*=\s*\n?\s*"([A-Z0-9_]+)"/,
    )?.[1];
    expect(durableFlag, "the durable-waitlist env var name must be derivable").toBeTruthy();
    expect(
      cs,
      `current-state must not assert that ${durableFlag}'s VALUE was read. Activation is ` +
        `established from committed rows, not from configuration.`,
    ).not.toMatch(new RegExp(`${durableFlag}[\\s\\S]{0,80}\\bvalue (?:was |is )?read\\b`, "i"));
  });
});

const APPLY_HISTORY_ENTRIES = 56;
const APPLY_HISTORY_DIGEST =
  "5b9a6594789b47d66832fba7fc6e7b07e73baa6d24d0934af409df6d4253a9ea";

describe("canonical production docs: the apply history is append-only", () => {
  const comments = CANONICAL_RECORD["$comment"] as unknown;

  it("$comment is an array of dated entries, not a single blob", () => {
    expect(Array.isArray(comments)).toBe(true);
  });

  it("no entry is removed", () => {
    expect(
      (comments as string[]).length,
      "an entry was REMOVED from the apply history. Historical apply records are " +
        "not deleted; if one is wrong, append a dated correction entry as entry [9] " +
        "and entry [11] do",
    ).not.toBeLessThan(APPLY_HISTORY_ENTRIES);
  });

  it("an APPEND must advance the pin, so the new entry is immutable immediately", () => {
    expect(
      (comments as string[]).length,
      "a new apply entry was appended without advancing the pin. Update " +
        "APPLY_HISTORY_ENTRIES and APPLY_HISTORY_DIGEST in the SAME commit, so the " +
        "entry you just recorded becomes immutable immediately rather than staying " +
        "editable until someone notices",
    ).not.toBeGreaterThan(APPLY_HISTORY_ENTRIES);
  });

  it("no existing entry may be rewritten", () => {
    expect(
      createHash("sha256")
        .update(JSON.stringify(comments as string[]))
        .digest("hex"),
      "a recorded apply entry was edited. Historical records are not rewritten -- " +
        "append a dated correction entry instead, as entry [9] and entry [11] do, " +
        "and advance APPLY_HISTORY_ENTRIES with the new DIGEST in the same commit",
    ).toBe(APPLY_HISTORY_DIGEST);
  });
});

describe("canonical production docs: frozen-region markers are explicit and justified", () => {
  const MARKER_VALIDATED_DOCS = [
    ...NO_CURRENT_MAX_DOCS,
    ["docs/production/release-changelog.md", RELEASE_CHANGELOG],
    ["docs/production/migration-ledger.md", MIGRATION_LEDGER],
    ["docs/roadmap/CANONICAL_ROADMAP.md", read("docs/roadmap/CANONICAL_ROADMAP.md")],
    ["docs/03_SECURITY_AND_PRIVACY.md", read("docs/03_SECURITY_AND_PRIVACY.md")],
    ["docs/10_DEPLOYMENT_AND_ENV.md", read("docs/10_DEPLOYMENT_AND_ENV.md")],
  ] as const;

  it("every ignore marker declares a reason", () => {
    for (const [name, doc] of MARKER_VALIDATED_DOCS) {
      for (const marker of ignoreMarkers(doc)) {
        expect(
          marker,
          `${name} has a canonical-facts:ignore block with no reason=. An unexplained ` +
            `exemption is how a guard quietly stops guarding.`,
        ).toMatch(/reason=\S+/);
      }
    }
  });

  it("every ignore block is closed", () => {
    for (const [name, doc] of MARKER_VALIDATED_DOCS) {
      const starts = (doc.match(/canonical-facts:ignore-start/g) ?? []).length;
      const ends = (doc.match(/canonical-facts:ignore-end/g) ?? []).length;
      expect(starts, `${name} has unbalanced ignore markers`).toBe(ends);
    }
  });
});

describe("NEGATIVE CONTROLS — the guard actually goes red", () => {
  it("catches a stale current max in every shape that has actually occurred", () => {
    const shapes = [
      "| **Production migration max** | **0165** — 164 migrations applied |",
      "Production migration max is 0162, applied and verified 2026-08-02.",
      "Repository max and hosted max are both `0163`; repository and hosted match.",
      "The production migration max is **0157** and the runtime-bearing head is `96b28d6…`.",
      "| **Hosted (production) migration max** | **0165** (applied 2026-08-02) |",
      "historical detail — the production max is now 0157 and the newest six are 0152–0157",
      "Repository and hosted migration max are both `0160`.",
    ];
    for (const shape of shapes) {
      expect(
        findCurrentMaxAssertions(shape),
        `the guard MISSED a stale-current-max shape that really shipped: ${shape}`,
      ).not.toEqual([]);
    }
  });

  it("catches a hardcoded next-free number", () => {
    for (const shape of [
      "The next migration number is **`0164`**.",
      "Repo and hosted are at parity; next free number is `0163`.",
      "Next free migration number is 0186.",
    ]) {
      expect(findNextFreeAssertions(shape), `MISSED: ${shape}`).not.toEqual([]);
    }
  });

  it("does NOT fire on historical or descriptive uses of the same numbers", () => {
    for (const shape of [
      "0163 (intake INSERT boundary) was APPLIED to production 2026-08-02T17:37Z and is frozen.",
      "that is how the `0160`/`0163`/`0165` divergence happened",
      "Migration **0185** was applied to production on 2026-08-23 and is frozen.",
      "| #477 | **0156** | Live | Conditional numbing notes |",
      "migration 0159 retires it (nothing dropped)",
      "See migration 0184's least-privilege repair for the same root cause.",
    ]) {
      expect(
        [...findCurrentMaxAssertions(shape), ...findNextFreeAssertions(shape)],
        `FALSE POSITIVE — this is historical or descriptive, not a current-max ` +
          `assertion, and banning it would turn the guard into a number ban: ${shape}`,
      ).toEqual([]);
    }
  });

  it("catches the superseded whole-session-copy claims", () => {
    for (const shape of [
      "**Production exercise: none.** `session_copy_operations` holds **0 rows**.",
      "`session_copy_operations` = **0 rows**",
      "## 2. Whole-session copy\nDB applied · deployed · enabled · NOT production exercised · human acceptance pending.",
      "Do not describe whole-session copy as production-exercised — it is never production exercised.",
    ]) {
      expect(findStaleExerciseClaims(shape), `MISSED: ${shape}`).not.toEqual([]);
    }
  });

  it("does NOT fire on the corrected exercise wording", () => {
    for (const shape of [
      "`session_copy_operations` holds **24 rows**, all at Willow.",
      "**Production exercise: yes.** 24 operations between 2026-07-28 and 2026-08-23.",
      "Whole-session copy is production exercised and not human accepted.",
    ]) {
      expect(findStaleExerciseClaims(shape), `FALSE POSITIVE: ${shape}`).toEqual([]);
    }
  });

  it("leaves 'NOT production exercised' legal for capabilities that really are dormant", () => {
    for (const shape of [
      "## 5b. New-client waitlist\nDB applied · deployed · NOT ENABLED · NOT production exercised.",
      "Phase 2 — corrections & amendments backend (0120) | **RETIRED.** **Never production-exercised**",
    ]) {
      expect(
        findStaleExerciseClaims(shape),
        `FALSE POSITIVE — this is a different capability, truthfully unexercised: ${shape}`,
      ).toEqual([]);
    }
  });

  it("catches an all-tenant total dressed as customer activity", () => {
    for (const shape of [
      "One live studio with real clients: Willow Electrolysis (2 practitioners, 129 clients, 382 appointments).",
      "Real-customer activity: 382 appointments across production.",
    ]) {
      expect(
        findSyntheticAsCustomer(shape, [129, 382]),
        `MISSED — this counts the Synthetic Twin as customer activity: ${shape}`,
      ).not.toEqual([]);
    }
  });

  it("does NOT fire when an all-tenant total is honestly labelled", () => {
    for (const shape of [
      "Willow: 215 appointments. All tenants: 382, which includes synthetic rows.",
      "| **All tenants** *(includes synthetic — not a customer figure)* | — | **129** | **382** |",
      "**215 appointments at Willow**, the live studio",
    ]) {
      expect(
        findSyntheticAsCustomer(shape, [129, 382]),
        `FALSE POSITIVE — this total is labelled: ${shape}`,
      ).toEqual([]);
    }
  });

  it("strips only explicitly-marked frozen regions, and nothing else", () => {
    const doc = [
      "Production migration max is 0999.",
      "<!-- canonical-facts:ignore-start reason=historical-quotation -->",
      "It used to read: Production migration max is 0165.",
      "<!-- canonical-facts:ignore-end -->",
    ].join("\n");
    const stripped = currentProse(doc);
    expect(stripped, "the frozen quotation must be removed").not.toMatch(/0165/);
    expect(stripped, "the live claim must survive stripping").toMatch(/0999/);
    expect(
      findCurrentMaxAssertions(stripped),
      "the live claim must still be caught after stripping",
    ).not.toEqual([]);
  });
});

export function nonCommitShas(shas: string[]): string[] {
  if (shas.length === 0) return [];
  const out = execFileSync("git", ["cat-file", "--batch-check"], { encoding: "utf8", cwd: ROOT, input: shas.join("\n") + "\n", stdio: ["pipe", "pipe", "ignore"] });
  return nonCommitsIn(shas, out);
}

export function nonCommitsIn(shas: string[], batchCheckOutput: string): string[] {
  const lines = batchCheckOutput.split("\n").filter((l) => l.length > 0);
  if (lines.length !== shas.length) throw new Error(`git cat-file --batch-check answered ${lines.length} lines for ${shas.length} SHAs`);
  return shas.filter((_, i) => lines[i].split(" ")[1] !== "commit");
}

export function shasIn(doc: string): string[] {
  return [...new Set(doc.match(/\b[0-9a-f]{40}\b/g) ?? [])];
}

function pinnedRuntimeSha(): string | null {
  const row = currentProse(CURRENT_STATE)
    .split("\n")
    .find((l) => /Last runtime-bearing application HEAD/i.test(l));
  return row?.match(/\b([0-9a-f]{40})\b/)?.[1] ?? null;
}

function currentGitHeadSha(): string | null {
  const row = currentProse(CURRENT_STATE)
    .split("\n")
    .find((l) => /Current Git branch HEAD/i.test(l));
  return row?.match(/\b([0-9a-f]{40})\b/)?.[1] ?? null;
}

describe("RULE A — current-state.md pins a real, current production SHA", () => {
  it("A0: records whether the A-rules could run at all in this environment", () => {
    const mode = !GIT_AVAILABLE ? "no-git" : SHALLOW ? "shallow (A-rules SKIPPED)" : "full history (A-rules ENFORCED)";
    expect(
      ["no-git", "shallow (A-rules SKIPPED)", "full history (A-rules ENFORCED)"],
      `git environment: ${mode}`,
    ).toContain(mode);
  });

  it("A1: every SHA written in current-state.md resolves to a real commit", () => {
    requireUsableGit("A1");
    const named = shasIn(CURRENT_STATE);
    expect(named.length, "the SHA extraction found almost nothing: the check below would be vacuous").toBeGreaterThan(100);
    const unreal = nonCommitShas(named);
    expect(
      unreal,
      "current-state.md names one or more 40-hex SHAs that are not commits in this " +
        "repository. A fabricated or mistyped SHA reads exactly like a real one; this is the " +
        "only thing that tells them apart. Offending: " + JSON.stringify(unreal),
    ).toEqual([]);
    // An explicit budget, not the 5 s default: the record names a few hundred SHAs and every refresh adds more, so this check grows with it. It measured
    // 5.0-5.3 s on a loaded host with one `git cat-file` process per SHA and went red under wide runs while passing alone. The lookups are now ONE
    // `git cat-file --batch-check` call; the 30 s is headroom for a loaded host, not a licence to be slow.
  }, 30_000);

  it("A1 negative control: a fabricated SHA, a non-commit object and a missing SHA are each reported; a real commit is not", () => {
    requireUsableGit("A1 negative control");
    const head = git("rev-parse", "HEAD") as string;
    const tree = git("rev-parse", "HEAD^{tree}") as string;
    const fake = "0123456789abcdef0123456789abcdef01234567";
    expect(nonCommitShas([head])).toEqual([]);
    expect(nonCommitShas([fake])).toEqual([fake]);
    expect(nonCommitShas([tree])).toEqual([tree]);
    expect(nonCommitShas([head, fake, tree, head])).toEqual([fake, tree]);
    expect(nonCommitShas([])).toEqual([]);
  });

  it("A1 a short or long batch answer THROWS instead of passing", () => {
    const sha = (n: number) => String(n).repeat(40).slice(0, 40);
    const shas = [sha(1), sha(2), sha(3)];
    const line = (s: string) => `${s} commit 200`;
    expect(nonCommitsIn(shas, shas.map(line).join("\n") + "\n")).toEqual([]);
    expect(() => nonCommitsIn(shas, line(shas[0]) + "\n")).toThrow(/answered 1 lines for 3 SHAs/);
    expect(() => nonCommitsIn(shas, "")).toThrow(/answered 0 lines for 3 SHAs/);
    expect(() => nonCommitsIn(shas, shas.map(line).join("\n") + "\n" + line(sha(4)) + "\n")).toThrow(/answered 4 lines for 3 SHAs/);
    expect(nonCommitsIn(shas, [line(shas[0]), `${shas[1]} missing`, line(shas[2])].join("\n"))).toEqual([shas[1]]);
  });

  it("A1b: every abbreviated SHA presented as the CURRENT baseline matches the pin", () => {
    const pinned = pinnedRuntimeSha();
    expect(pinned, "current-state.md must pin a runtime-bearing HEAD").toBeTruthy();
    const claims = [...currentProse(CURRENT_STATE).matchAll(/\bAt\s+`([0-9a-f]{7,40})`/g)].map(
      (m) => m[1],
    );
    const stale = claims.filter((c) => !(pinned as string).startsWith(c));
    expect(
      stale,
      'a section says "At `<sha>` ..." about CURRENT behaviour using a commit that is not the ' +
        `pinned runtime baseline ${(pinned as string).slice(0, 8)}. Re-pin the section or the ` +
        `header - they are one fact. Offending: ${JSON.stringify(stale)}`,
    ).toEqual([]);
    expect(claims.length, "at least one section should tie itself to the pin").toBeGreaterThan(0);
  });

  it("A2: the pinned runtime-bearing SHA exists and is an ancestor of HEAD", () => {
    const pinned = pinnedRuntimeSha();
    expect(pinned, "current-state.md must pin a runtime-bearing application HEAD").toBeTruthy();
    requireUsableGit("A2");
    expect(git("cat-file", "-t", pinned as string), `${pinned} is not a commit`).toBe("commit");
    expect(
      git("merge-base", "--is-ancestor", pinned as string, "HEAD"),
      `${pinned} is not an ancestor of HEAD — current-state.md is pinned to a commit that is ` +
        "not in this branch's history at all",
    ).toBe("");
  });

  it(`A3${FRESHNESS_TAG}: nothing SHIPPED to production after the pinned SHA changes the runtime — via the repo's own classifier`, async () => {
    const pinned = pinnedRuntimeSha();
    expect(pinned, "current-state.md must pin a runtime-bearing application HEAD").toBeTruthy();
    requireUsableGit("A3");
    const branch = productionBranch();
    const target = resolveProductionRef(git, branch);
    if (!target) {
      throw new Error(`A3 cannot run: the production ref for ${branch ?? "(no branch recorded)"} is not present in this clone. Fetch it (fetch-depth: 0).`);
    }
    const deployed = await runtimeChangedSince(git, pinned as string, target);
    if (deployed === null) throw new Error(`A3 cannot run: git cannot diff ${String(pinned).slice(0, 8)}..${target.slice(0, 8)}`);

    const recordedHead = currentGitHeadSha();
    const { fresh, covered } = await a3Decision(git, pinned as string, recordedHead, target, loadLateReceipts(target));
    freshnessVerdict(
      "A3",
      fresh,
      `current-state.md pins ${String(pinned).slice(0, 8)} as the runtime-bearing baseline, but ` +
        `${deployed.length} file(s) changed between it and production ${target.slice(0, 8)} are ` +
        "classified as runtime-bearing by scripts/classify-changes.mjs, so the pin is stale: a " +
        "runtime change shipped and the record has not caught up. This is the check the " +
        'document\'s own "verified mechanically, not asserted" sentence describes. Changed: ' +
        JSON.stringify(deployed.slice(0, 12)) +
        (covered && !covered.ok ? `. Receipt coverage: ${covered.reason}` : ""),
    );
  // Explicit timeout (CLAUDE.md §4: a hard timeout must EXCEED its target). Measured alone, three runs on hone-dev-01 at load ~12:
  // 3955, 4040 and 4141 ms against vitest's 5000 ms default. About 2.7 s is runtimeChangedSince (one git diff plus one classify() per
  // changed path), 1.0 s a3Decision (git calls over the first-parent range) and 0.15 s loadLateReceipts. The assertion is unchanged.
  }, 30_000);

  it("A3's deployed decision: runtime paths ship, CI/test/tooling paths do not", async () => {
    const classify = await loadClassifier();
    const deployed = (f: string) => nonShippingReason(f) === null && !classify([f]).docs_only;

    for (const f of [
      "app/(app)/dashboard/page.tsx",
      "lib/export/resource-registry.ts",
      "components/pending-link.tsx",
      "instrumentation.ts",
      "instrumentation-client.ts",
      "sentry.server.config.ts",
      "sentry.edge.config.ts",
      "public/favicon.ico",
      "hooks/use-thing.ts",
      "types/thing.ts",
      "middleware.ts",
      "next.config.ts",
    ]) {
      expect(deployed(f), `${f} must count as deployed runtime`).toBe(true);
    }

    expect(
      PRODUCTION_BUILD_SCRIPTS.length,
      "package.json's build command must name at least one script for this rule to have work",
    ).toBeGreaterThan(0);
    for (const f of PRODUCTION_BUILD_SCRIPTS) {
      expect(deployed(f), `${f} runs in the production build and must count as deployed`).toBe(true);
    }

    for (const f of [
      ".github/workflows/ci.yml",
      "scripts/verify-prepush.mjs",
      "scripts/classify-changes.mjs",
      "e2e/perceived-speed.spec.ts",
      "e2e-payment/checkout.spec.ts",
      "tests/docs/canonical-production-facts.test.ts",
      "tests/db/export-resource-registry.db.test.ts",
      "playwright.config.ts",
      "vitest.config.ts",
      "docs/production/current-state.md",
      "README.md",
      "openwiki/.claims/payments/stripe-payments-and-settlement.json",
      "openwiki/.last-update.json",
      "openwiki/.page-manifest.json",
      ".openwikiignore",
    ]) {
      expect(deployed(f), `${f} must NOT count as deployed runtime`).toBe(false);
    }
  });

  it("A3 uses the repository's classifier, not a private path list", async () => {
    const classify = await loadClassifier();
    for (const f of [
      "instrumentation.ts",
      "instrumentation-client.ts",
      "sentry.server.config.ts",
      "sentry.edge.config.ts",
      "public/favicon.ico",
      "hooks/use-thing.ts",
      "types/thing.ts",
    ]) {
      expect(
        classify([f]).docs_only,
        `${f} must be recognised as runtime-bearing by the shared classifier - it was ` +
          "omitted by the hand-written list this rule used to carry",
      ).toBe(false);
    }
    expect(classify(["docs/production/current-state.md"]).docs_only).toBe(true);
  });
});

const OPEN_PR_SECTION = "### Open pull requests are not production";

function openPrSection(): string {
  const start = CURRENT_STATE.indexOf(OPEN_PR_SECTION);
  if (start === -1) return "";
  const rest = CURRENT_STATE.slice(start + OPEN_PR_SECTION.length);
  const end = rest.search(/\n#{2,3}\s/);
  return end === -1 ? rest : rest.slice(0, end);
}

export function declaredOpenPrs(): string[] {
  const subjects = openPrSection()
    .split("\n")
    .filter((l) => l.trim().startsWith("|") && !/^\|\s*-{2,}/.test(l))
    .map((l) => l.split("|")[1] ?? "")
    .filter((cell) => !/^\s*PR\s*$/i.test(cell));
  return [...new Set(subjects.flatMap((c) => [...c.matchAll(/#(\d{3,5})\b/g)].map((m) => m[1])))];
}

const SHIPPED_WORD = /\b(?:deployed|shipped|is live|in production|production[\s-]exercised|merged to production)\b/i;

const PRE_0169_DML =
  /(?:\bstill\s+holds\b[^.\n|]{0,60}\b(?:DML|INSERT)|(?:row\s+)?DML\b[^.\n|]{0,40}\bis\s+NOT\s+revoked\b|\bis\s+NOT\s+revoked\b[^.\n|]{0,40}\bDML\b)/i;
const CORRECTION_MARKER =
  /\bCORRECTED\b|\bcorrected\b|\bpreviously\s+(?:read|continued|said)\b|\bused\s+to\s+(?:read|carry|say)\b|\bprevious\s+wording\b|\bthis\s+(?:row|passage|clause|bullet|section|entry)\s+(?:previously|used\s+to)\b|\bwithdrawn\s+wording\b/i;

const PREPOSITIVE_BIND =
  /\b(?:this\s+(?:row|passage|clause|bullet|section|entry|parenthetical)\s+(?:previously|used\s+to)\s+(?:read|continued|said|carry|carried|quoted?|stated?)|previously\s+(?:read|continued|said|carried|quoted|stated)|used\s+to\s+(?:read|carry|say|quote)|previous\s+wording|withdrawn\s+wording)\b/gi;

const BINDING_GAP = /^[\s*_:()[\]—–,-]*$/;

const POSTPOSITIVE_MARKER =
  /\b(?:was|were|is|are|has\s+been|have\s+been|had\s+been)\s+(?:corrected|withdrawn|superseded|retracted|amended|replaced)\b/gi;

type MarkerSpan = { start: number; end: number };

function markerSpans(text: string): { pre: MarkerSpan[]; post: MarkerSpan[] } {
  const post: MarkerSpan[] = [...text.matchAll(POSTPOSITIVE_MARKER)].map((m) => ({
    start: m.index ?? 0,
    end: (m.index ?? 0) + m[0].length,
  }));
  const pre: MarkerSpan[] = [];
  for (const m of text.matchAll(PREPOSITIVE_BIND)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (post.some((p) => start < p.end && end > p.start)) continue;
    pre.push({ start, end });
  }
  return { pre, post };
}

function maskQuotedSpans(text: string): string {
  let out = text;
  const quotes = [...text.matchAll(/"[^"\n]*"|“[^”\n]*”/g)];
  const { pre, post } = markerSpans(text);
  for (let i = 0; i < quotes.length; i += 1) {
    const m = quotes[i];
    const start = m.index ?? 0;
    const end = start + m[0].length;

    const lineStart = text.lastIndexOf("\n", start) + 1;
    const cellSep = text.lastIndexOf("|", start);
    const cellStart = Math.max(lineStart, cellSep === -1 ? lineStart : cellSep + 1);
    const previous = i > 0 ? (quotes[i - 1].index ?? 0) + quotes[i - 1][0].length : -1;
    const scanFrom = Math.max(cellStart, previous);

    const nl = text.indexOf("\n", end);
    const lineEnd = nl === -1 ? text.length : nl;
    const nextSep = text.indexOf("|", end);
    const cellEnd = Math.min(lineEnd, nextSep === -1 ? lineEnd : nextSep);
    const next = i + 1 < quotes.length ? (quotes[i + 1].index ?? 0) : cellEnd;
    const scanTo = Math.min(cellEnd, next);

    const introduced = pre.some(
      (k) => k.start >= scanFrom && k.end <= start && BINDING_GAP.test(text.slice(k.end, start)),
    );
    const described = post.some(
      (k) => k.start >= end && k.end <= scanTo && BINDING_GAP.test(text.slice(end, k.start)),
    );
    if (!introduced && !described) continue;
    out = out.slice(0, start) + " ".repeat(m[0].length) + out.slice(start + m[0].length);
  }
  return out;
}

describe("a correction marker owns exactly one ADJACENT quotation", () => {
  const live = "authenticated still holds row INSERT/UPDATE/DELETE";
  const old = "row DML is NOT revoked";
  const isLive = (row: string) => maskQuotedSpans(row).includes(live);
  const flags = (row: string) => PRE_0169_DML.test(maskQuotedSpans(row));

  it("1. POSTPOSITIVE ADJACENT — the described quote is historical", () => {
    expect(maskQuotedSpans(`| "A harmless statement" was corrected. |`)).not.toContain(
      "A harmless statement",
    );
  });

  it("2. POSTPOSITIVE NON-ADJACENT — an unrelated subject's correction does not reach back", () => {
    const row = `| Current posture: "${live}"; an unrelated table was corrected; note: "safe" |`;
    expect(isLive(row), "the DML quotation must stay visible to C2").toBe(true);
    expect(flags(row), "C2 must go red on this row").toBe(true);
  });

  it("3. POSTPOSITIVE DIFFERENT SUBJECT — same shape, one clause away", () => {
    const row = `| "${live}"; the previous migration description was corrected. |`;
    expect(isLive(row)).toBe(true);
    expect(flags(row)).toBe(true);
  });

  it("4. PREPOSITIVE ADJACENT — the introduced quote is historical", () => {
    expect(maskQuotedSpans(`| Corrected previous wording: "${old}" |`)).not.toContain(old);
  });

  it("5. PREPOSITIVE NON-ADJACENT — a marker about another section does not carry forward", () => {
    const row = `| Corrected previous wording in another section; current posture: "${live}" |`;
    expect(isLive(row)).toBe(true);
    expect(flags(row)).toBe(true);
  });

  it("6. SAME CELL, TWO QUOTES — only the introduced one is historical", () => {
    const row = `| Corrected previous wording "${old}"; current posture "${live}" |`;
    const masked = maskQuotedSpans(row);
    expect(masked).not.toContain(old);
    expect(masked).toContain(live);
  });

  it("7. CROSS CELL — a marker in cell A does not license a quotation in cell B", () => {
    expect(isLive(`| Corrected: previously read "${old}" | "${live}" is current |`)).toBe(true);
  });

  it("8. NO MARKER — the document is speaking", () => {
    const row = `| Current posture: "${live}" |`;
    expect(isLive(row)).toBe(true);
    expect(flags(row)).toBe(true);
  });

  it("the supported canonical shapes still read as historical", () => {
    for (const row of [
      `| This row previously read *"${old}"* and 0169 revoked it |`,
      `| This passage previously continued: *"${old}"* |`,
      `| This row used to read *"${old}"* |`,
      `| *(Earlier wording — "${old}" — is superseded.)* |`,
    ]) {
      expect(maskQuotedSpans(row), `must stay historical: ${row.slice(0, 70)}`).not.toContain(old);
    }
  });
});

describe("RULE C2 — no canonical doc says authenticated still holds clinical row DML", () => {
  it.each(NO_CURRENT_MAX_DOCS)("%s carries no live pre-0169 assertion", (name, doc) => {
    const offenders = currentProse(doc)
      .split("\n")
      // Quoted text is the correction's evidence; the rest of the line is the
      // document speaking. Mask the quotes and judge only what remains.
      .filter((l) => PRE_0169_DML.test(maskQuotedSpans(l)))
      // A preserved historical heading is legal while it is marked CLOSED -
      // the same convention L2, L18 and L23 already use.
      .filter((l) => !(/^##\s/.test(l) && /\bCLOSED\b/.test(l)))
      .map((l) => l.trim().slice(0, 150));

    expect(
      offenders,
      `${name} states as CURRENT fact that authenticated holds clinical row DML. ` +
        "Migration 0169 revoked it on all six tables and L18 is CLOSED, so this contradicts " +
        "both the migration and the sibling document it usually cites. Mark it historical or " +
        `remove it. Offending: ${JSON.stringify(offenders)}`,
    ).toEqual([]);
  });

  it("C2 controls: the exemption covers the quoted span, and nothing else", () => {
    const live = (line: string) => PRE_0169_DML.test(maskQuotedSpans(line));

    expect(live("`authenticated` still holds INSERT/UPDATE/DELETE on the clinical tables")).toBe(true);

    expect(live("CORRECTED: authenticated still holds row INSERT/UPDATE/DELETE")).toBe(true);

    expect(
      live('Previous wording: "authenticated still held INSERT/UPDATE/DELETE before 0169"'),
    ).toBe(false);

    expect(
      live(
        '| Clinical | ⚠️ corrected: this read *"row DML is NOT revoked"* | and row DML on the five app-written tables is NOT revoked |',
      ),
    ).toBe(true);

    expect(live('Current posture: "authenticated still holds row INSERT/UPDATE/DELETE"')).toBe(true);

    expect(
      live('This row previously read: "authenticated still holds row INSERT/UPDATE/DELETE"'),
    ).toBe(false);

    expect(
      live("`0169` revoked insert, update and delete from `authenticated` on all six tables"),
    ).toBe(false);
  });

  it("L18 is still recorded as CLOSED, so the correction has something to point at", () => {
    expect(
      KNOWN_LIMITATIONS,
      "L18's heading must remain, marked CLOSED by 0169",
    ).toMatch(/^##\s+L18\s+—[^\n]*\bCLOSED\b[^\n]*0169/m);
  });
});

const CANONICAL_SET = [
  ["docs/production/current-state.md", CURRENT_STATE],
  ["docs/production/capability-register.md", CAPABILITY_REGISTER],
  ["docs/production/known-limitations.md", KNOWN_LIMITATIONS],
  ["docs/production/release-changelog.md", RELEASE_CHANGELOG],
  ["docs/production/migration-ledger.md", MIGRATION_LEDGER],
] as const;

const UNITS: Readonly<Record<string, number>> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7,
  eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13,
  fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18,
  nineteen: 19,
};
const TENS: Readonly<Record<string, number>> = {
  twenty: 20, thirty: 30, forty: 40, fifty: 50,
  sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};

function parseCount(raw: string): number | null {
  const text = raw.trim().toLowerCase();
  if (/^\d+$/.test(text)) return Number(text);
  const tokens = text.split(/[\s-]+/).filter((t) => t && t !== "and");
  if (tokens.length === 0) return null;
  let total = 0;
  let current = 0;
  let sawAny = false;
  for (const t of tokens) {
    if (t === "hundred") {
      if (current === 0) return null;
      current *= 100;
      sawAny = true;
      continue;
    }
    if (t in TENS) {
      current += TENS[t];
      sawAny = true;
      continue;
    }
    if (t in UNITS) {
      current += UNITS[t];
      sawAny = true;
      continue;
    }
    return null;
  }
  if (!sawAny) return null;
  total += current;
  return total;
}

const isCountWord = (w: string) => parseCount(w) !== null;

const NUM_TOKEN = [...Object.keys(UNITS), ...Object.keys(TENS), "hundred"]
  .sort((a, b) => b.length - a.length)
  .join("|");
const COUNT_PHRASE =
  `\\b(?:\\d+|(?:${NUM_TOKEN})(?:[\\s-]+(?:and[\\s-]+)?(?:${NUM_TOKEN}))*)\\b`;

function sentenceUnits(doc: string): string[] {
  const units: string[] = [];
  for (const block of doc.split(/\n\s*\n/)) {
    const lines = block.split("\n");
    if (lines.some((l) => l.trim().startsWith("|"))) {
      units.push(...lines);
      continue;
    }
    const joined = lines.join(" ").replace(/\s+/g, " ").trim();
    if (!joined) continue;
    units.push(...joined.split(/(?<=[.;])\s+/));
  }
  return units;
}

describe("RULE X — canonical documents agree with each other", () => {
  it("X1: F-RET-001's severity is stated in L27 and matched wherever else it appears", () => {
    const sectionStart = KNOWN_LIMITATIONS.indexOf("## L27");
    expect(sectionStart, "L27 must exist").toBeGreaterThan(-1);
    const authority = KNOWN_LIMITATIONS.slice(sectionStart).match(/\*\*(P\d) — OPEN\.\*\*/)?.[1];
    expect(authority, "L27 must state a severity in the form **Pn — OPEN.**").toBeTruthy();

    const wrong: string[] = [];
    for (const [name, doc] of CANONICAL_SET) {
      for (const line of currentProse(doc).split("\n")) {
        if (!/F-RET-001/.test(line)) continue;
        if (!/\bP\d\b/.test(line)) continue;
        if (CORRECTION_MARKER.test(line) || /revision of this entry|\bWas P\d\b/i.test(line)) continue;
        const levels = [...line.matchAll(/\bP(\d)\b/g)].map((m) => "P" + m[1]);
        if (levels.some((l) => l !== authority)) wrong.push(`${name}: ${line.trim().slice(0, 130)}`);
      }
    }
    expect(
      wrong,
      `a canonical document states an F-RET-001 severity other than L27's ${authority}. L27 is ` +
        "the authority; every other mention must match it or be marked as the withdrawn wording. " +
        `Offending: ${JSON.stringify(wrong)}`,
    ).toEqual([]);
  });

  it("X2: only current-state.md names WHICH PR is the current runtime baseline", () => {
    const offenders: string[] = [];
    for (const [name, doc] of CANONICAL_SET) {
      if (name.endsWith("current-state.md") || name.endsWith("release-changelog.md")) continue;
      for (const line of currentProse(doc).split("\n")) {
        if (!/runtime[- ]bearing/i.test(line)) continue;
        if (CORRECTION_MARKER.test(line)) continue;
        if (/#\d{3,4}\b/.test(line) || /\b(?:four|eight|twelve|\d+)\s+(?:runtime|deployed)\s+files?\b/i.test(line)) {
          offenders.push(`${name}: ${line.trim().slice(0, 130)}`);
        }
      }
    }
    expect(
      offenders,
      "a canonical document other than current-state.md names the PR or the runtime file count " +
        "of the current baseline. That is the same derived fact as the SHA and rots the same way. " +
        `Reference current-state.md instead. Offending: ${JSON.stringify(offenders)}`,
    ).toEqual([]);
  });

  it("X3: no canonical document turns a dated measurement into a present-tense one", () => {
    const COUNT = String.raw`(?:\*{0,2}(?:\d+|zero|no)\b)`;
    const STATE_VERB = String.raw`(?:holds?|has|have|contains?|stands?\s+at|is|are|remains?)`;
    const PRESENT_TENSE_MEASURE = new RegExp(
      [
        String.raw`\b(?:currently|now)\b[^.\n|]{0,20}\b${STATE_VERB}\b[^.\n|]{0,20}${COUNT}`,
        String.raw`\b${STATE_VERB}\b[^.\n|]{0,20}\b(?:currently|now)\b[^.\n|]{0,20}${COUNT}`,
        String.raw`\b${STATE_VERB}\s+\*{0,2}\d+\b[^.\n|]{0,30}?(?:rows?|entries|records)\b`,
        String.raw`\b(?:no|zero)\s+\w[\w-]{2,}(?:\s+\w[\w-]{2,})?\s+(?:has|have)\s+been\s+(?:recorded|created|collected|made)\b`,
        String.raw`\bis\s+being\s+collected\b`,
      ].join("|"),
      "i",
    );
    const offenders: string[] = [];
    for (const [name, doc] of CANONICAL_SET) {
      for (const line of sentenceUnits(currentProse(doc))) {
        if (!PRESENT_TENSE_MEASURE.test(line)) continue;
        const DISCLAIMER =
          /\bdoes\s+not\s+prove\b|\bnor\s+that\b|\bis\s+not\s+a\s+claim\b|\bnever\s+a\s+claim\b|\bcannot\s+(?:be\s+)?(?:known|assumed)\b/i;
        if (CORRECTION_MARKER.test(line) || DISCLAIMER.test(line)) continue;
        offenders.push(`${name}: ${line.trim().slice(0, 130)}`);
      }
    }
    expect(
      offenders,
      "a canonical document states a measured figure in the present tense. Every production count " +
        "in this set is dated evidence - none was re-measured at this reconciliation - so say when " +
        `it was measured, not that it holds now. Offending: ${JSON.stringify(offenders)}`,
    ).toEqual([]);
  });

  it("X4: both documents' merge counts equal the count Git actually reports", async () => {
    const cs = currentProse(CURRENT_STATE).match(
      new RegExp(`full merge ancestry back to \`b9e0003f\` \\((${COUNT_PHRASE}) merges\\)`, "i"),
    )?.[1];
    const cr = currentProse(CAPABILITY_REGISTER).match(
      new RegExp(`\\*{0,2}(${COUNT_PHRASE})\\*{0,2}\\s+production merges landed between \`b9e0003f\``, "i"),
    )?.[1];
    expect(cs, "current-state must state the merge count").toBeTruthy();
    expect(cr, "capability-register must state the merge count").toBeTruthy();

    const csN = parseCount(cs as string);
    const crN = parseCount(cr as string);
    expect(csN, `current-state's count is not parseable: ${cs}`).not.toBeNull();
    expect(crN, `capability-register's count is not parseable: ${cr}`).not.toBeNull();

    expect(
      crN,
      "the two documents count the same merges since the same baseline and must agree",
    ).toBe(csN);

    requireUsableGit("X4's Git derivation");
    const baseline = currentGitHeadSha();
    expect(baseline, "current-state must record a Current Git branch HEAD for X4 to count against").toBeTruthy();
    const log = git("log", "--first-parent", "--merges", "--format=%H", `b9e0003f..${baseline}`);
    expect(log, "git could not enumerate the ancestry from b9e0003f").not.toBeNull();
    const actual = (log as string).split("\n").filter(Boolean).length;
    expect(
      actual,
      "b9e0003f must be reachable with merges after it, or this rule proves nothing",
    ).toBeGreaterThan(0);
    expect(
      csN,
      `both documents state ${csN} merges since \`b9e0003f\`, but git log --first-parent ` +
        `--merges b9e0003f..${(baseline as string).slice(0, 8)} reports ${actual}. The graph is the ` +
        `authority; the prose is a ` +
        "copy of it, and this is the copy going stale.",
    ).toBe(actual);
  });

  it(`A5${FRESHNESS_TAG}: the recorded Current Git branch HEAD is the production ref, or only record-only or receipt-covered merges follow it`, async () => {
    const recorded = currentGitHeadSha();
    expect(recorded, "current-state must record a Current Git branch HEAD").toBeTruthy();

    const branch = productionBranch();
    expect(branch, "current-state must name the production branch for this rule to resolve it").toBeTruthy();

    requireUsableGit("A5");
    const ref = resolveProductionRef(git, branch);
    if (!ref) {
      throw new Error(`A5 cannot run: neither origin/${branch} nor ${branch} is present in this clone. Fetch it (fetch-depth: 0).`);
    }
    const since = await coveredSince(git, recorded as string, ref, loadLateReceipts(ref));
    freshnessVerdict(
      "A5",
      since.ok,
      `current-state records the Current Git branch HEAD as ${(recorded as string).slice(0, 8)}, but ` +
        `${branch} points at ${ref.slice(0, 8)} and not everything after the recorded HEAD is ` +
        `record-only or receipt-covered: ${since.ok ? "" : since.reason}. A non-record production merge advances the ` +
        "branch, so this row and every count derived from it are stale until the record is refreshed, " +
        `or until the merge carries a ${PENDING_RELEASES_DIR}/<PR>.json receipt.`,
    );
  });

  it(`A7${FRESHNESS_TAG}: receipt-covered merges after the recorded HEAD stay within the batching bound`, async () => {
    const recorded = currentGitHeadSha();
    expect(recorded, "current-state must record a Current Git branch HEAD").toBeTruthy();
    const branch = productionBranch();
    requireUsableGit("A7");
    const ref = resolveProductionRef(git, branch);
    if (!ref) throw new Error(`A7 cannot run: the production ref for ${branch ?? "(no branch recorded)"} is not present in this clone.`);
    const since = await coveredSince(git, recorded as string, ref, loadLateReceipts(ref));
    const lag = since.ok ? coveredLag(git, since.covered, ref) : ({ ok: true } as const);
    freshnessVerdict(
      "A7",
      lag.ok,
      `the production record is batched past its bound: ${lag.ok ? "" : lag.reason}. Land the batched ` +
        "record PR (narrative, Current Git branch HEAD and runtime pin) before more releases.",
    );
  });

  it("X4's endpoint is the production GIT HEAD, not the runtime pin — they are different facts", () => {
    const head = currentGitHeadSha();
    const pin = pinnedRuntimeSha();
    expect(head, "current-state must record a Current Git branch HEAD").toBeTruthy();
    expect(pin, "current-state must pin a runtime-bearing HEAD").toBeTruthy();

    const rows = currentProse(CURRENT_STATE).split("\n");
    const headRow = rows.findIndex((l) => /Current Git branch HEAD/i.test(l));
    const pinRow = rows.findIndex((l) => /Last runtime-bearing application HEAD/i.test(l));
    expect(headRow, "the Git-head row must exist").toBeGreaterThan(-1);
    expect(pinRow, "the runtime-pin row must exist").toBeGreaterThan(-1);
    expect(
      headRow,
      "the merge-count authority and the runtime-behaviour authority must be separate rows - " +
        "collapsing them is what makes a docs-only production merge invisible to the count",
    ).not.toBe(pinRow);

    requireUsableGit("the endpoint check");
    expect(
      git("merge-base", "--is-ancestor", pin as string, head as string),
      `the runtime pin ${(pin as string).slice(0, 8)} is not an ancestor of the recorded Git ` +
        `head ${(head as string).slice(0, 8)} - one of the two header rows is stale`,
    ).toBe("");
  });

  it("count extraction hands parseCount the WHOLE phrase, at every consumer", () => {
    const cases: ReadonlyArray<readonly [string, number]> = [
      ["27", 27],
      ["250", 250],
      ["4096", 4096],
      ["twenty-seven", 27],
      ["thirty-one", 31],
      ["forty-two", 42],
      ["one hundred and five", 105],
    ];
    const registerRe = new RegExp(
      `\\*{0,2}(${COUNT_PHRASE})\\*{0,2}\\s+production merges landed between \`b9e0003f\``,
      "i",
    );
    const capabilityRe = new RegExp(
      `\\*{0,2}(${COUNT_PHRASE})\\*{0,2}\\s+carry\\s+a\\s+capability`,
      "i",
    );
    for (const [phrase, value] of cases) {
      const reg = `**${phrase}** production merges landed between \`b9e0003f\` and the baseline.`;
      const cap = `**${phrase}**\ncarry a capability that belongs in this register.`;
      expect(parseCount(reg.match(registerRe)?.[1] ?? ""), `register: ${phrase}`).toBe(value);
      expect(parseCount(cap.match(capabilityRe)?.[1] ?? ""), `capability: ${phrase}`).toBe(value);
    }

    const bananaReg = "**banana** production merges landed between \`b9e0003f\` and the baseline.";
    const bananaCap = "**banana**\ncarry a capability that belongs in this register.";
    expect(bananaReg.match(registerRe)?.[1], "banana must not match the register grammar").toBeUndefined();
    expect(bananaCap.match(capabilityRe)?.[1], "banana must not match the capability grammar").toBeUndefined();
    expect(parseCount("banana"), "banana is not a count").toBeNull();
  });

  it("X6: the changelog covers every production PR that actually merged in its range", () => {
    const rows = new Set(
      [...RELEASE_CHANGELOG.matchAll(/^\|\s*\*{0,2}#(\d{3,4})\*{0,2}\s*\|/gm)]
        .map((m) => Number(m[1]))
        .filter((n) => n >= 632),
    );
    expect(rows.size, "the changelog must carry rows in the reconciled range").toBeGreaterThan(0);

    const claims = [...RELEASE_CHANGELOG.matchAll(/#632[–-]#?(\d{3,4})/g)].map((m) => Number(m[1]));
    expect(
      claims.length,
      "the changelog must state the range it covers, so the claim can be checked",
    ).toBeGreaterThan(0);

    const distinct = [...new Set(claims)];
    expect(
      distinct.length,
      `the changelog states more than one coverage upper bound: ${JSON.stringify(distinct)}`,
    ).toBe(1);
    const upper = distinct[0];

    requireUsableGit("X6's completeness check");
    const baseline = currentGitHeadSha();
    expect(baseline, "current-state must record a Current Git branch HEAD").toBeTruthy();
    const subjects = git("log", "--first-parent", "--merges", "--format=%s", `b9e0003f..${baseline}`) ?? "";
    const merged = new Set(
      [...subjects.matchAll(/Merge pull request #(\d{3,4})\b|\(#(\d{3,4})\)\s*$/gm)]
        .map((m) => Number(m[1] ?? m[2]))
        // Lower bound only: this is the reconciliation span. NO upper bound -
        // that is the defect above.
        .filter((n) => n >= 632),
    );
    expect(
      merged.size,
      "no merged production PRs were found in the reconciliation span, so this rule would prove nothing",
    ).toBeGreaterThan(0);

    const missing = [...merged].filter((pr) => !rows.has(pr)).sort((a, b) => a - b);
    expect(
      missing,
      `${missing.length} production PR(s) that actually merged have no changelog row. A range ` +
        "complete at both ends can still be hollow, and a newly merged tail is invisible if the " +
        `document's own claim is allowed to bound the evidence. Missing: ${JSON.stringify(missing)}`,
    ).toEqual([]);

    const highestMerged = Math.max(...merged);
    expect(
      upper,
      `the changelog claims coverage through #${upper}, but the highest production PR that ` +
        `actually merged in this span is #${highestMerged}. The claim is checked against Git; ` +
        "Git is never narrowed by the claim.",
    ).toBe(highestMerged);

    expect(
      rows.has(upper),
      `the changelog claims coverage through #${upper} but carries no row for it`,
    ).toBe(true);
  });

  it("X5: the register's capability section counts what it actually lists, contiguously", () => {
    const start = CAPABILITY_REGISTER.indexOf("## 15. Capabilities added");
    expect(start, "the register must carry its capability section").toBeGreaterThan(-1);
    const rest = CAPABILITY_REGISTER.slice(start);
    const end = rest.indexOf("\n## ", 1);
    const section = end === -1 ? rest : rest.slice(0, end);

    const stated = section.match(
      new RegExp(`\\*{0,2}(${COUNT_PHRASE})\\*{0,2}\\s+carry\\s+a\\s+capability`, "i"),
    )?.[1];
    expect(stated, "the section must state how many capabilities it carries").toBeTruthy();
    expect(isCountWord(stated as string), `unexpected count word: ${stated}`).toBe(true);

    const lines = section.split("\n");
    const headerIdx = lines.findIndex((l) => /^\|\s*Capability\s*\|/i.test(l));
    expect(headerIdx, "the section must carry a capability table").toBeGreaterThan(-1);

    let rows = 0;
    let k = headerIdx + 1;
    for (; k < lines.length; k++) {
      const l = lines[k];
      if (!l.trim().startsWith("|")) break;
      if (/^\|\s*-{2,}/.test(l)) continue;
      rows++;
    }

    const orphans = lines
      .slice(k)
      .filter((l) => l.trim().startsWith("|"))
      .filter((l) => !/^\|\s*-{2,}/.test(l))
      .map((l) => l.trim().slice(0, 110));
    expect(
      orphans,
      "section 15 has table row(s) AFTER its table ends. A blank line severs a Markdown table, " +
        "so these render outside it and no count includes them - which is how the #646 row went " +
        `missing. Re-attach them to the table above. Offending: ${JSON.stringify(orphans)}`,
    ).toEqual([]);

    expect(
      rows,
      `section 15 says it carries ${stated} capabilities but its table holds ${rows} contiguous ` +
        "row(s). Either the count is stale, or a row was appended after a blank line and fell " +
        "out of the table - both have happened here.",
    ).toBe(parseCount(stated as string));
  });
});

describe("RULE A4 — only current-state.md pins the runtime-bearing SHA", () => {
  const SHA_FREE_DOCS = [
    ["docs/production/capability-register.md", CAPABILITY_REGISTER],
    ["docs/production/known-limitations.md", KNOWN_LIMITATIONS],
  ] as const;

  it.each(SHA_FREE_DOCS.map(([n, d]) => [n, d] as const))(
    "%s contains no 40-hex commit SHA at all",
    (name, doc) => {
      const shas = shasIn(currentProse(doc));
      expect(
        shas,
        `${name} names a commit SHA. Only current-state.md may pin one; every other canonical ` +
          "document must reference it, because a second copy is a second thing to go stale and " +
          `nothing validates this one. Offending: ${JSON.stringify(shas)}`,
      ).toEqual([]);
    },
  );

  it("both documents actually point at the authority rather than just omitting it", () => {
    for (const [name, doc] of SHA_FREE_DOCS) {
      expect(
        doc,
        `${name} must reference current-state.md for the runtime-bearing baseline. Silently ` +
          "dropping the SHA without saying where it lives leaves the reader with nothing",
      ).toMatch(/current-state\.md/);
    }
  });
});

describe("RULE F — open PRs are declared, and never described as shipped", () => {
  it("current-state.md declares its open set explicitly", () => {
    expect(
      openPrSection(),
      `current-state.md must carry an "${OPEN_PR_SECTION}" section. Without it there is no ` +
        "record of what was deliberately excluded, and the next reader cannot tell an omission " +
        "from a decision",
    ).not.toBe("");
    expect(
      declaredOpenPrs().length,
      "the open-PR section must name at least one PR, or say plainly that the set is empty",
    ).toBeGreaterThan(0);
  });

  it("every declared-open PR carries a non-production state word", () => {
    for (const line of openPrSection().split("\n")) {
      if (!/#\d{3,5}\b/.test(line) || !line.trim().startsWith("|")) continue;
      expect(
        line,
        `an open-PR row must say what state it is in (OPEN / IN DEVELOPMENT / not merged): ${line.trim().slice(0, 120)}`,
      ).toMatch(/\bOPEN\b|\bIN DEVELOPMENT\b|\bnot merged\b|\bno PR merged\b/i);
    }
  });

  it("no canonical doc OUTSIDE the declaration describes a declared-open PR as shipped", () => {
    const open = declaredOpenPrs();
    const declaration = openPrSection();
    for (const [name, doc] of NO_CURRENT_MAX_DOCS) {
      for (const line of currentProse(doc).split("\n")) {
        if (line.trim() !== "" && declaration.includes(line)) continue;
        for (const pr of open) {
          if (!new RegExp(`#${pr}\\b`).test(line)) continue;
          expect(
            SHIPPED_WORD.test(line),
            `${name} describes OPEN PR #${pr} as shipped. An open PR is not production, ` +
              `however green its CI. Offending line: ${line.trim().slice(0, 160)}`,
          ).toBe(false);
        }
      }
    }
  });

  const NEGATOR =
    /\b(?:not|no|nothing|none|never|neither|nor|cannot|can't|isn't|aren't|without|yet to|unmerged|unreleased|unshipped|undeployed|unavailable)\b/i;

  it("every open-PR ROW is scanned, and a shipped claim there must be negated", () => {
    const rows = openPrSection()
      .split("\n")
      .filter((l) => l.trim().startsWith("|") && /#\d{3,5}\b|IN DEVELOPMENT/i.test(l))
      .filter((l) => !/^\|\s*-{2,}/.test(l));
    expect(rows.length, "the declaration must contain rows to scan").toBeGreaterThan(0);

    for (const row of rows) {
      for (const clause of row.split(/[|.;]/)) {
        if (!SHIPPED_WORD.test(clause)) continue;
        expect(
          NEGATOR.test(clause),
          "an open-PR row asserts, unnegated, that the PR is shipped. This is the exact " +
            "defect Rule F exists to prevent, in the row that is supposed to deny it. " +
            `Offending clause: ${JSON.stringify(clause.trim().slice(0, 140))}`,
        ).toBe(true);
      }
    }
  });

  it("no DECLARED-OPEN PR has actually merged — the converse, and the gap this closes", () => {
    requireUsableGit("the converse check");
    const merged = git("log", "--merges", "--format=%s", "HEAD") ?? "";
    const landed = declaredOpenPrs().filter((pr) =>
      new RegExp(`Merge pull request #${pr}\\b|\\(#${pr}\\)\\s*$`, "m").test(merged),
    );
    expect(
      landed,
      "current-state.md declares PR(s) OPEN that have already merged into this history. " +
        "A shipped PR described as open is the same defect as an open PR described as shipped, " +
        `and production moving creates it by default. Offending: ${JSON.stringify(landed)}`,
    ).toEqual([]);
  });

  it("the changelog carries no row for a declared-open PR", () => {
    for (const pr of declaredOpenPrs()) {
      expect(
        RELEASE_CHANGELOG,
        `release-changelog.md has a table row for OPEN PR #${pr}. The changelog records what ` +
          "SHIPPED; adding a row before the merge is how an intention becomes a fact",
      ).not.toMatch(new RegExp(`^\\|\\s*\\*{0,2}#${pr}\\*{0,2}\\s*\\|`, "m"));
    }
  });
});

describe("RULE G — no canonical doc is evidence for itself", () => {
  it("current-state.md states plainly that it is not self-evidence", () => {
    expect(
      currentProse(CURRENT_STATE),
      "current-state.md must say that it is not evidence for itself. Without that sentence a " +
        "reader re-verifying one section by reading another is following the document's own " +
        "instructions, and a self-consistent document can be entirely wrong",
    ).toMatch(/not evidence for (?:itself|any other document)|is not evidence for itself/i);
  });

  it("the re-verify block orders external sources, and puts documentation last", () => {
    const cs = currentProse(CURRENT_STATE);
    expect(cs, "a source-of-truth order must be stated").toMatch(/Source-of-truth order:/i);
    const order = cs.slice(cs.indexOf("Source-of-truth order:"));
    expect(
      order,
      "existing documentation must be named LAST and explicitly as claims to verify, never " +
        "as evidence",
    ).toMatch(/existing documentation \(as claims to verify, never as evidence\)/i);
  });

  it("capability-register defers to current-state rather than re-deciding tenancy", () => {
    expect(
      CAPABILITY_REGISTER,
      "the register and current-state must not both be authorities for the same fact",
    ).toMatch(/neither document is evidence for the other/i);
  });
});

function ledgerMasked(): string {
  return MIGRATION_LEDGER.replace(IGNORE_BLOCK_G, (m) => " ".repeat(m.length));
}
const IGNORE_BLOCK_G =
  /<!--\s*canonical-facts:ignore-start([^>]*)-->[\s\S]*?<!--\s*canonical-facts:ignore-end\s*-->/g;

function ledgerSectionAt(offset: number): string {
  const lines = MIGRATION_LEDGER.split("\n");
  const lineNo = MIGRATION_LEDGER.slice(0, offset).split("\n").length - 1;
  let heading = "(preamble)";
  for (let i = 0; i <= lineNo && i < lines.length; i++) {
    if (lines[i].startsWith("## ")) heading = lines[i];
  }
  return heading;
}

const LEDGER_FROZEN_SECTION = /^##\s+(?:Current state|Previous state|Recent tail)\b/;

describe("RULE H — the ledger states a current maximum only under '## Current state'", () => {
  it("no current-max assertion sits in ledger prose outside a frozen section", () => {
    const masked = ledgerMasked();
    const strays: string[] = [];
    for (const re of CURRENT_MAX_PATTERNS) {
      for (const m of masked.matchAll(new RegExp(re.source, re.flags))) {
        const section = ledgerSectionAt(m.index ?? 0);
        if (LEDGER_FROZEN_SECTION.test(section)) continue;
        strays.push(`${section.slice(0, 40)} :: ${m[0].replace(/\s+/g, " ").trim().slice(0, 80)}`);
      }
    }
    expect(
      strays,
      "migration-ledger.md asserts a current migration maximum outside its '## Current state' " +
        "block and outside frozen history. A correction must state that something is SUPERSEDED, " +
        "not name a replacement maximum — three corrections in this file did the latter and all " +
        "three went stale. Offending: " + JSON.stringify(strays),
    ).toEqual([]);
  });

  it("the frozen sections KEEP their literals — this is not a number ban", () => {
    const masked = ledgerMasked();
    let frozenHits = 0;
    for (const re of CURRENT_MAX_PATTERNS) {
      for (const m of masked.matchAll(new RegExp(re.source, re.flags))) {
        if (LEDGER_FROZEN_SECTION.test(ledgerSectionAt(m.index ?? 0))) frozenHits++;
      }
    }
    expect(
      frozenHits,
      "the ledger's frozen apply records must still carry their own maxima. If this reaches " +
        "zero the rule above has become a number ban and history has been rewritten to satisfy it",
    ).toBeGreaterThan(10);
  });
});

const MUST_STAY_OPEN = [
  ["L27", /^##\s+L27\s+—\s+`F-RET-001`.*$/m, "retention and deletion commitments with no implementing code"],
  ["L19", /^##\s+L19\s+—\s+`TRUNCATE`.*$/m, "TRUNCATE breadth outside the clinical tables"],
  ["L20", /^##\s+L20\s+—\s+`service_role`.*$/m, "service_role retains TRIGGER on the clinical tables"],
  ["L25", /^##\s+L25\s+—\s+The durable new-client waitlist.*$/m, "durable waitlist activation"],
] as const;

const MUST_BE_MARKED_CLOSED = ["L2", "L18", "L23", "L30"] as const;

function limitationIds(doc: string): string[] {
  return [...doc.matchAll(/^##\s+(L\d+)\s+—/gm)].map((m) => m[1]);
}

describe("RULE D0 — limitation identifiers are unique across the whole document", () => {
  it("no `## Lnn` identifier appears twice", () => {
    const ids = limitationIds(KNOWN_LIMITATIONS);
    expect(ids.length, "known-limitations.md must carry limitation headings").toBeGreaterThan(0);
    const seen = new Map<string, number>();
    for (const id of ids) seen.set(id, (seen.get(id) ?? 0) + 1);
    const duplicated = [...seen.entries()].filter(([, n]) => n > 1).map(([id, n]) => `${id}x${n}`);
    expect(
      duplicated,
      "known-limitations.md issues the same limitation identifier more than once. Two different " +
        "limitations under one id is not a formatting slip: every per-id rule below resolves by " +
        "FIRST match, so the second one is invisible to all of them. Production moving is what " +
        `creates this, by merging cleanly. Offending: ${JSON.stringify(duplicated)}`,
    ).toEqual([]);
  });

  it("goes RED on the exact collision that escaped, where a first-match lookup stays green", () => {
    const collided = KNOWN_LIMITATIONS.replace(
      /^##\s+L31\s+—/m,
      "## L25 —",
    );
    expect(
      collided,
      "the fixture must actually differ, or this control proves nothing",
    ).not.toBe(KNOWN_LIMITATIONS);

    const ids = limitationIds(collided);
    const dupes = ids.filter((id, i) => ids.indexOf(id) !== i);
    expect(dupes, "the reproduced collision must contain a duplicate id").toContain("L25");

    const firstMatch = collided.match(/^##\s+L25\s+—\s+The durable new-client waitlist.*$/m)?.[0];
    expect(
      firstMatch,
      "the first-match lookup must still succeed on the collided document - if it did not, D+ " +
        "would already have caught this and RULE D0 would be unnecessary",
    ).toBeTruthy();
  });

  it("does NOT fire on a document whose identifiers are merely out of order", () => {
    const shuffled = ["L3", "L1", "L2"];
    const seen = new Map<string, number>();
    for (const id of shuffled) seen.set(id, (seen.get(id) ?? 0) + 1);
    expect([...seen.values()].filter((n) => n > 1)).toEqual([]);
  });
});

describe("RULE D+ — open limitations persist, closed ones stay labelled", () => {
  it.each(MUST_STAY_OPEN.map(([id, re, what]) => [id, re, what] as const))(
    "%s is still present and is not marked closed",
    (id, re, what) => {
      const heading = KNOWN_LIMITATIONS.match(re)?.[0];
      expect(
        heading,
        `${id} (${what}) has disappeared from known-limitations.md. A limitation leaves this ` +
          "file by being CLOSED with evidence on its own heading, never by deletion",
      ).toBeTruthy();
      expect(
        heading,
        `${id} (${what}) has been marked CLOSED in its heading. Closing it requires evidence in ` +
          "the row, and this guard requires a deliberate edit here to acknowledge that",
      ).not.toMatch(/\bCLOSED\b/);
    },
  );

  it("F-RET-001 states a severity, and says it is downgraded rather than closed", () => {
    const start = KNOWN_LIMITATIONS.indexOf("## L27");
    const rest = KNOWN_LIMITATIONS.slice(start);
    const end = rest.indexOf("\n## ");
    const section = end === -1 ? rest : rest.slice(0, end);
    expect(section, "L27 must state its severity explicitly").toMatch(/\*\*P2 — OPEN\.\*\*/);
    expect(
      section,
      "L27 must record that the P1 framing was WITHDRAWN, not merely edited away - " +
        "a severity that drops without its reason is indistinguishable from one dropped to " +
        "make a gate go green",
    ).toMatch(/WITHDRAWN|withdrawn/);
    expect(
      section,
      "L27 must state that it is downgraded rather than closed, and that the implementation " +
        "gap is untouched",
    ).toMatch(/downgraded, not closed/i);
  });

  it.each(MUST_BE_MARKED_CLOSED)(
    "%s's preserved heading is marked CLOSED on the same line",
    (id) => {
      const heading = KNOWN_LIMITATIONS.match(new RegExp(`^##\\s+${id}\\s+—.*$`, "m"))?.[0];
      expect(heading, `${id}'s heading must be preserved, not deleted`).toBeTruthy();
      expect(
        heading,
        `${id}'s heading states something that is no longer true, so it may only stand while it ` +
          "is marked CLOSED on the same line",
      ).toMatch(/\bCLOSED\b/);
    },
  );
});

describe("NEGATIVE CONTROLS — rules A, F and G go red on the shapes they target", () => {
  it("shasIn finds every 40-hex SHA, and nothing shorter", () => {
    const doc = "head `6786b07be57a9c01ff4421378f22d7dbca68a5c9`, short `6786b07b`, dpl_5jGQkF";
    expect(shasIn(doc)).toEqual(["6786b07be57a9c01ff4421378f22d7dbca68a5c9"]);
  });

  it("shasIn does not treat a deployment id or a checksum sentence as a commit", () => {
    const doc = "dpl_nZ6UBkGhK8vTAs8butVWwqNFXqmb and sha256 " + "a".repeat(64);
    expect(shasIn(doc)).toEqual([]);
  });

  it("the shipped-word pattern catches every phrasing that has actually been used", () => {
    for (const shape of [
      "#646 is deployed",
      "#646 shipped on 2026-08-26",
      "the FIN surface (#646) is live",
      "#646 is in production",
      "#646 is production-exercised",
      "#646 merged to production",
    ]) {
      expect(SHIPPED_WORD.test(shape), `MISSED a shipped claim: ${shape}`).toBe(true);
    }
  });

  it("the shipped-word pattern does NOT fire on truthful open-PR wording", () => {
    for (const shape of [
      "#646 is OPEN, not draft, mergeable, CI green",
      "its head b03611ac is not an ancestor of 6786b07b",
      "#646 carries no migration; nothing it adds is live yet",
      "TRUTH-01B-1 is in development, no PR merged",
    ]) {
      const fires = SHIPPED_WORD.test(shape);
      if (shape.includes("nothing it adds is live")) {
        expect(fires, "documented false positive; handled by section exclusion").toBe(true);
      } else {
        expect(fires, `FALSE POSITIVE on truthful open-PR wording: ${shape}`).toBe(false);
      }
    }
  });

  it("declaredOpenPrs reads the declared set from the document, not from a literal", () => {
    const open = declaredOpenPrs();
    expect(open.length, "the open set must be derived from current-state.md").toBeGreaterThan(0);
    expect(
      open.every((n) => /^\d{3,5}$/.test(n)),
      "every declared-open entry must be a PR number",
    ).toBe(true);
  });
});

describe("freshness policy controls (#825 6215529089)", () => {
  function throwaway() {
    const dir = mkdtempSync(path.join(tmpdir(), "canon-fresh-"));
    const g: Git = (...args) => {
      try {
        return execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
      } catch {
        return null;
      }
    };
    const run = (...args: string[]) =>
      execFileSync("git", ["-c", "user.email=t@example.invalid", "-c", "user.name=t", ...args], { cwd: dir, stdio: "ignore" });
    const write = (f: string, body: string) => {
      mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      writeFileSync(path.join(dir, f), body);
    };
    const head = () => g("rev-parse", "HEAD") as string;
    run("init", "-q", "-b", "prod");
    write("app/page.tsx", "v1\n");
    write("docs/production/current-state.md", "r1\n");
    run("add", "-A");
    run("commit", "-qm", "baseline");
    let n = 0;
    const land = (files: Record<string, string>) => {
      const br = `b${++n}`;
      run("checkout", "-q", "-b", br, "prod");
      for (const [f, body] of Object.entries(files)) write(f, body);
      run("add", "-A");
      run("commit", "-qm", br);
      run("checkout", "-q", "prod");
      run("merge", "-q", "--no-ff", br, "-m", `Merge pull request #${n} from x/${br}`);
      return head();
    };
    return { dir, g, run, write, head, land };
  }

  it("1. an application PR's OWN diff does not violate A3 (production boundary, not PR HEAD)", async () => {
    const r = throwaway();
    const pinned = r.head();
    const prod = r.land({ "docs/production/current-state.md": "r2\n" });
    r.run("checkout", "-q", "-b", "pr", "prod");
    r.write("app/page.tsx", "v2 (unmerged)\n");
    r.run("add", "-A");
    r.run("commit", "-qm", "pr");
    expect(await runtimeChangedSince(r.g, pinned, prod)).toEqual([]);
    expect(await runtimeChangedSince(r.g, pinned, r.head())).toEqual(["app/page.tsx"]);
    const src = read("tests/docs/canonical-production-facts.test.ts");
    const a3 = src.slice(src.indexOf("it(`A3${FRESHNESS_TAG}"), src.indexOf("it(\"A3's deployed decision"));
    expect(a3).toMatch(/const target = resolveProductionRef\(git, branch\);/);
    expect(a3).toMatch(/runtimeChangedSince\(git, pinned as string, target\)/);
    expect(a3).not.toMatch(/"HEAD"/);
  });

  it("2. a runtime change SHIPPED after the pin IS caught by A3", async () => {
    const r = throwaway();
    const pinned = r.head();
    const prod = r.land({ "app/page.tsx": "v2 shipped\n" });
    expect(await runtimeChangedSince(r.g, pinned, prod)).toEqual(["app/page.tsx"]);
  });

  it("3. record-only merges after the recorded HEAD pass A5", () => {
    const r = throwaway();
    const recorded = r.head();
    r.land({ "docs/production/current-state.md": "r2\n" });
    const prod = r.land({ "docs/production/release-changelog.md": "c\n" });
    expect(recordOnlySince(r.g, recorded, prod)).toEqual({ ok: true, commits: 2 });
    expect(recordOnlySince(r.g, prod, prod)).toEqual({ ok: true, commits: 0 });
  });

  it("4. ANY non-record later change IS caught by A5 — application, guide, or mixed", () => {
    const nonRecord: Array<Record<string, string>> = [
      { "app/page.tsx": "v2\n" },
      { "CLAUDE.md": "guide\n" },
      { "docs/production/current-state.md": "r2\n", "lib/x.ts": "x\n" },
      { "docs/marketing/x.md": "m\n" },
    ];
    for (const files of nonRecord) {
      const r = throwaway();
      const recorded = r.head();
      r.land({ "docs/production/release-changelog.md": "c\n" });
      const prod = r.land(files);
      const out = recordOnlySince(r.g, recorded, prod);
      expect(out.ok, JSON.stringify(files)).toBe(false);
    }
  });

  it("5b. the production branch rename: the record resolves before, during and after it, and a wrong name still FAILS", () => {
    const r = throwaway();
    const before = r.head();
    const OLD = OLD_PRODUCTION_BRANCH as string;
    const NEW = NEW_PRODUCTION_BRANCH as string;
    expect(OLD).toBe("claude/build-hone-saas-hOex7");
    expect(NEW).toBe("main");
    r.run("update-ref", `refs/remotes/origin/${OLD}`, before);
    expect(resolveProductionRef(r.g, OLD)).toBe(before);
    expect(resolveProductionRef(r.g, NEW)).toBeNull();
    const after = r.land({ "app/page.tsx": "v2\n" });
    r.run("update-ref", "-d", `refs/remotes/origin/${OLD}`);
    r.run("update-ref", `refs/remotes/origin/${NEW}`, after);
    expect(resolveProductionRef(r.g, OLD)).toBe(after);
    expect(resolveProductionRef(r.g, NEW)).toBe(after);
    r.run("update-ref", `refs/remotes/origin/${OLD}`, before);
    expect(resolveProductionRef(r.g, OLD)).toBe(after);
    expect(resolveProductionRef(r.g, "no-such-branch")).toBeNull();
    r.run("update-ref", "-d", `refs/remotes/origin/${OLD}`);
    r.run("update-ref", "-d", `refs/remotes/origin/${NEW}`);
    expect(resolveProductionRef(r.g, OLD)).toBeNull();
    expect(resolveProductionRef(r.g, NEW)).toBeNull();
  });

  it("5. missing or unusable refs FAIL: no branch, unknown ref, non-ancestor, shallow history", () => {
    const r = throwaway();
    expect(resolveProductionRef(r.g, null)).toBeNull();
    expect(resolveProductionRef(r.g, "no-such-branch")).toBeNull();
    expect(resolveProductionRef(r.g, "prod")).toBe(r.head());
    r.run("checkout", "-q", "--orphan", "elsewhere");
    r.write("x.md", "x\n");
    r.run("add", "-A");
    r.run("commit", "-qm", "unrelated");
    const stranger = r.head();
    r.run("checkout", "-q", "prod");
    expect(recordOnlySince(r.g, stranger, r.head()).ok).toBe(false);
    expect(recordOnlySince(r.g, "0".repeat(40), r.head()).ok).toBe(false);
    const recorded = r.head();
    const prod = r.land({ "docs/production/current-state.md": "r2\n" });
    const shallowDir = mkdtempSync(path.join(tmpdir(), "canon-shallow-"));
    execFileSync("git", ["clone", "-q", "--depth", "1", "--branch", "prod", `file://${r.dir}`, shallowDir], { stdio: "ignore" });
    const sg: Git = (...args) => {
      try {
        return execFileSync("git", args, { cwd: shallowDir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
      } catch {
        return null;
      }
    };
    expect(sg("rev-parse", "--is-shallow-repository")).toBe("true");
    expect(recordOnlySince(sg, recorded, prod).ok).toBe(false);
    expect(gitPrerequisiteError("A5", true, true)).toMatch(/SHALLOW.*failure, not a pass/);
    expect(gitPrerequisiteError("A5", false, false)).toMatch(/git is not available/);
    expect(gitPrerequisiteError("A5", true, false)).toBeNull();
  });

  it("the STABLE required aggregator carries the record check, failing closed (Codex P1 4296967177)", () => {
    const ci = read(".github/workflows/ci.yml");
    const agg = ci.slice(ci.indexOf("\n  browser-e2e:\n"), ci.indexOf("\n  payment-browser-e2e:"));
    expect(agg).toMatch(/needs: \[changes, browser-e2e-shard, canonical-record\]/);
    expect(agg).toMatch(/RECORD_RESULT: \$\{\{ needs\.canonical-record\.result \}\}/);
    const steps = aggregatorSteps(ci);
    const exitOf = (env: Record<string, string>) =>
      runAggregatorSteps(steps, {
        CHANGES_RESULT: "success",
        SHARD_RESULT: "",
        BROWSER_RUN: "false",
        FULL_MATRIX: "false",
        EXTENDED: "false",
        SHARDS: "[1]",
        ...env,
      }).code;
    const record = { DOCS_ONLY: "true", PRODUCTION_RECORD: "true" };
    expect(exitOf({ ...record, RECORD_RESULT: "success" })).toBe(0);
    for (const bad of ["failure", "cancelled", "skipped", ""]) {
      expect(exitOf({ ...record, RECORD_RESULT: bad }), `record change, result "${bad}"`).toBe(1);
    }
    expect(exitOf({ DOCS_ONLY: "false", PRODUCTION_RECORD: "false", RECORD_RESULT: "skipped" })).toBe(0);
    expect(exitOf({ DOCS_ONLY: "false", PRODUCTION_RECORD: "true", RECORD_RESULT: "failure" })).toBe(1);
  });

  it("measure mode WARNS distinctly and never reads as clean; enforce FAILS", () => {
    expect(freshnessOutcome("measure", "A5", true, "x")).toEqual({ kind: "fresh" });
    const warn = freshnessOutcome("measure", "A5", false, "stale\nrecord");
    expect(warn).toEqual({ kind: "warn", line: "::warning title=Canonical record STALE (non-blocking, A5)::stale record" });
    expect(freshnessOutcome("enforce", "A5", false, "stale")).toEqual({ kind: "fail", message: "A5 (enforced): stale" });
    let written = "";
    emitWorkflowCommand((warn as { line: string }).line, (t) => (written += t));
    const lines = written.split("\n");
    expect(lines.some((l) => l.startsWith("::warning title=Canonical record STALE"))).toBe(true);
    expect(written.startsWith("\n")).toBe(true);
    expect(read("tests/docs/canonical-production-facts.test.ts")).not.toMatch(/console\.log\(out\.line\)/);
  });

  function ciChangedFiles(dir: string, base: string, head: string) {
    const ci = read(".github/workflows/ci.yml");
    const diffLine = ci.split("\n").find((l) => /git diff --name-only[^\n]*> changed\.txt/.test(l));
    expect(diffLine, "ci.yml's PR changed-files command").toBeTruthy();
    execFileSync("bash", ["-c", (diffLine as string).trim()], {
      cwd: dir,
      env: { NODE_ENV: "test", PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "/tmp", MB: base, HEAD_SHA: head },
      stdio: "ignore",
    });
    const changed = readFileSync(path.join(dir, "changed.txt"), "utf8").split("\n").filter(Boolean);
    const recordStep = ci.slice(ci.indexOf("id: record"), ci.indexOf("- name: Classify"));
    const grepBlock = recordStep.slice(recordStep.indexOf("run: |\n") + "run: |\n".length)
      .split("\n").map((l) => l.replace(/^ {10}/, "")).join("\n");
    const out = path.join(dir, "gh-output");
    writeFileSync(out, "");
    execFileSync("bash", ["-c", grepBlock], {
      cwd: dir,
      env: { NODE_ENV: "test", PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "/tmp", GITHUB_OUTPUT: out },
      stdio: "ignore",
    });
    const productionRecord = /production_record=true/.test(readFileSync(out, "utf8"));
    const classified = execFileSync("node", [path.join(ROOT, "scripts/classify-changes.mjs"), "--files-from", path.join(dir, "changed.txt")], {
      encoding: "utf8",
    });
    const flag = (k: string) => new RegExp(`^${k}=true$`, "m").test(classified);
    return { changed, productionRecord, docsOnly: flag("docs_only"), database: flag("database") };
  }

  it("R1. moving docs/production/x.md to docs/x.md is a production-record change; the record job runs", () => {
    const r = throwaway();
    r.write("docs/production/x.md", "l1\nl2\nl3\nl4\n");
    r.run("add", "-A");
    r.run("commit", "-qm", "x");
    const base = r.head();
    r.run("mv", "docs/production/x.md", "docs/x.md");
    r.run("commit", "-qm", "move");
    const ci = ciChangedFiles(r.dir, base, r.head());
    expect(ci.changed).toEqual(expect.arrayContaining(["docs/production/x.md", "docs/x.md"]));
    expect(ci.productionRecord).toBe(true);
    expect(ci.docsOnly).toBe(true);
  });

  it("R2. moving a migration into docs/ is NOT docs-only: the database lane is selected", () => {
    const r = throwaway();
    r.write("supabase/migrations/0300_x.sql", "create table t();\n-- a\n-- b\n");
    r.run("add", "-A");
    r.run("commit", "-qm", "m");
    const base = r.head();
    r.run("mv", "supabase/migrations/0300_x.sql", "docs/0300_x.sql");
    r.run("commit", "-qm", "move");
    const ci = ciChangedFiles(r.dir, base, r.head());
    expect(ci.changed).toContain("supabase/migrations/0300_x.sql");
    expect(ci.docsOnly).toBe(false);
    expect(ci.database).toBe(true);
  });

  it("R3. A5: moving an application file INTO docs/production/ is not record-only", () => {
    const r = throwaway();
    const recorded = r.head();
    r.run("checkout", "-q", "-b", "mv", "prod");
    r.run("mv", "app/page.tsx", "docs/production/page.md");
    r.run("commit", "-qm", "move");
    r.run("checkout", "-q", "prod");
    r.run("merge", "-q", "--no-ff", "mv", "-m", "Merge mv");
    expect(recordOnlySince(r.g, recorded, r.head()).ok).toBe(false);
  });

  it("R4. A3: moving a runtime file into docs/ is a shipped runtime change", async () => {
    const r = throwaway();
    const pinned = r.head();
    r.run("checkout", "-q", "-b", "mv", "prod");
    r.run("mv", "app/page.tsx", "docs/page.md");
    r.run("commit", "-qm", "move");
    r.run("checkout", "-q", "prod");
    r.run("merge", "-q", "--no-ff", "mv", "-m", "Merge mv");
    expect(await runtimeChangedSince(r.g, pinned, r.head())).toEqual(["app/page.tsx"]);
  });

  it("R5. EVERY changed-file producer sees both rename endpoints — grepped, not pinned", () => {
    for (const wf of [".github/workflows/ci.yml", ".github/workflows/nightly.yml"]) {
      const exec = read(wf).split("\n").filter((l) => !l.trim().startsWith("#"));
      for (const l of exec.filter((x) => /--name-only/.test(x) && /\b(diff|show|log)\b/.test(x))) {
        expect(l, `${wf}: a --name-only producer without --no-renames`).toMatch(/--no-renames/);
      }
    }
    const ci = read(".github/workflows/ci.yml");
    expect((ci.match(/> changed\.txt/g) ?? []).length, "changed.txt producers").toBe(2);
    const plan = read("scripts/ci-plan.mjs");
    expect(plan).toMatch(/"diff", "--name-only", "--no-renames"/);
    expect(plan).not.toMatch(/"diff", "--name-only", base/);
    const src = read("tests/docs/canonical-production-facts.test.ts");
    expect(src).toMatch(/g\("diff", "--name-only", "--no-renames", pinned, target\)/);
    expect(src).toMatch(/g\("diff", "--name-only", "--no-renames", parents\[1\], c\)/);
  });

  it("6. the strict paths really run: docs-PR job, push/record validate, nightly — all with full history", () => {
    const ci = read(".github/workflows/ci.yml");
    const nightly = read(".github/workflows/nightly.yml");
    const job = (src: string, name: string) => {
      const start = src.indexOf(`\n  ${name}:\n`);
      expect(start, `${name} job must exist`).toBeGreaterThan(-1);
      const rest = src.slice(start + 1);
      const next = rest.slice(1).search(/\n {2}[a-z0-9_-]+:\n/);
      return next === -1 ? rest : rest.slice(0, next + 1);
    };
    const changes = job(ci, "changes");
    expect(changes).toMatch(/production_record: \$\{\{ steps\.record\.outputs\.production_record \}\}/);
    expect(changes).toMatch(/grep -q '\^docs\/production\/' changed\.txt/);
    const validate = job(ci, "validate");
    expect(validate).toMatch(/fetch-depth: 0/);
    expect(validate).toMatch(
      /CANONICAL_FRESHNESS: \$\{\{ \(github\.event_name != 'pull_request' \|\| needs\.changes\.outputs\.production_record == 'true'\) && 'enforce' \|\| 'measure' \}\}/,
    );
    const record = job(ci, "canonical-record");
    expect(record).toMatch(/docs_only == 'true' && needs\.changes\.outputs\.production_record == 'true'/);
    expect(record).toMatch(/fetch-depth: 0/);
    expect(record).toMatch(/run: npx vitest run tests\/docs/);
    expect(record).toMatch(/CANONICAL_FRESHNESS: enforce/);
    expect(record).toMatch(/persist-credentials: false/);
    expect(nightly).toMatch(/persist-credentials: false\n(?:\s*#[^\n]*\n)*\s*fetch-depth: 0/);
    expect(nightly).toMatch(/run: \$\{\{ matrix\.command \}\}\n\s*env:\n\s*#[^\n]*\n\s*CANONICAL_FRESHNESS: enforce/);
  });
});

describe("pending-release receipt controls (HON-18 39ad5aaf)", () => {
  function receiptRepo() {
    const dir = mkdtempSync(path.join(tmpdir(), "canon-receipt-"));
    const g: Git = (...args) => {
      try {
        return execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
      } catch {
        return null;
      }
    };
    let clock = 1_800_000_000;
    const run = (args: string[], at?: number, committer?: { name: string; email: string }) => {
      const when = `${at ?? clock} +0000`;
      execFileSync("git", ["-c", "user.email=t@example.invalid", "-c", "user.name=t", ...args], {
        cwd: dir,
        stdio: "ignore",
        env: {
          ...process.env,
          GIT_AUTHOR_DATE: when,
          GIT_COMMITTER_DATE: when,
          ...(committer ? { GIT_COMMITTER_NAME: committer.name, GIT_COMMITTER_EMAIL: committer.email } : {}),
        },
      });
    };
    const write = (f: string, body: string) => {
      mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      writeFileSync(path.join(dir, f), body);
    };
    const head = () => g("rev-parse", "HEAD") as string;
    run(["init", "-q", "-b", "prod"]);
    write("app/page.tsx", "v1\n");
    write("app/x.ts", "x1\n");
    write("docs/production/current-state.md", "r1\n");
    run(["add", "-A"]);
    run(["commit", "-qm", "baseline"]);
    let n = 0;
    const land = (pr: number, files: Record<string, string>, opts: { at?: number; mv?: [string, string]; rm?: string[] } = {}) => {
      const br = `b${++n}`;
      clock += 60;
      run(["checkout", "-q", "-b", br, "prod"]);
      for (const f of opts.rm ?? []) run(["rm", "-q", f]);
      if (opts.mv) {
        mkdirSync(path.dirname(path.join(dir, opts.mv[1])), { recursive: true });
        run(["mv", opts.mv[0], opts.mv[1]]);
      }
      for (const [f, body] of Object.entries(files)) write(f, body);
      run(["add", "-A"]);
      run(["commit", "-qm", br], opts.at);
      run(["checkout", "-q", "prod"]);
      run(["merge", "-q", "--no-ff", br, "-m", `Merge pull request #${pr} from x/${br}`], opts.at);
      return head();
    };
    const direct = (files: Record<string, string>, subject = "direct push") => {
      clock += 60;
      for (const [f, body] of Object.entries(files)) write(f, body);
      run(["add", "-A"]);
      run(["commit", "-qm", subject]);
      return head();
    };
    const GITHUB = { name: "GitHub", email: "noreply@github.com" };
    const squash = (pr: number, files: Record<string, string>, opts: { subject?: string; committer?: { name: string; email: string } } = {}) => {
      const br = `b${++n}`;
      clock += 60;
      run(["checkout", "-q", "-b", br, "prod"]);
      for (const [f, body] of Object.entries(files)) write(f, body);
      run(["add", "-A"]);
      run(["commit", "-qm", br]);
      run(["checkout", "-q", "prod"]);
      run(["merge", "-q", "--squash", br]);
      run(["commit", "-qm", opts.subject ?? `title (#${pr})`], undefined, opts.committer ?? GITHUB);
      return head();
    };
    return { g, land, direct, squash, head };
  }
  const receipt = (pr: number, runtime: boolean, migrations: string[] = [], merge?: string) =>
    JSON.stringify({ pr, ...(merge ? { merge } : {}), runtime, migrations, release_receipt: `01-ops/${pr}-release-receipt.json` });
  const file = (pr: number) => `${PENDING_RELEASES_DIR}/${pr}.json`;
  const late = (text: string) => {
    const p = parseReceipt(text);
    if (!p.ok) throw new Error(p.reason);
    return p.receipt;
  };

  it("P1. a CI-only merge with a correct runtime:false receipt (the #1048 shape) is covered — and was RED before", async () => {
    const r = receiptRepo();
    const recorded = r.head();
    const prod = r.land(11, { ".github/workflows/ci.yml": "ci\n", "tests/ci/x.test.ts": "t\n", [file(11)]: receipt(11, false) });
    expect(recordOnlySince(r.g, recorded, prod).ok).toBe(false);
    expect(await coveredSince(r.g, recorded, prod, [])).toEqual({ ok: true, commits: 1, covered: [prod] });
    expect(await runtimeChangedSince(r.g, recorded, prod)).toEqual([]);
  });

  it("P2. a runtime merge with a correct runtime:true receipt is covered by A5 and A3 — and both were RED before", async () => {
    const r = receiptRepo();
    const pinned = r.head();
    const prod = r.land(12, { "app/page.tsx": "v2\n", [file(12)]: receipt(12, true) });
    expect(recordOnlySince(r.g, pinned, prod).ok).toBe(false);
    expect(await runtimeChangedSince(r.g, pinned, prod)).toEqual(["app/page.tsx"]);
    expect(await runtimeCoveredSince(r.g, pinned, pinned, prod, [])).toEqual({ ok: true });
    const since = await coveredSince(r.g, pinned, prod, []);
    expect(since).toEqual({ ok: true, commits: 1, covered: [prod] });
    expect(coveredLag(r.g, (since as { covered: string[] }).covered, prod)).toEqual({ ok: true });
  });

  it("N1. THE #1042 SHAPE: a runtime merge (lib/stripe/account.ts) with NO receipt stays red on A3 and A5", async () => {
    const r = receiptRepo();
    const pinned = r.head();
    const prod = r.land(1042, { "lib/stripe/account.ts": "guard\n" });
    const a5 = await coveredSince(r.g, pinned, prod, []);
    expect(a5.ok).toBe(false);
    expect((a5 as { reason: string }).reason).toMatch(/has no receipt/);
    expect((await runtimeCoveredSince(r.g, pinned, pinned, prod, [])).ok).toBe(false);
    const t = receiptRepo();
    const tPinned = t.head();
    const tProd = t.land(1042, { "lib/stripe/account.ts": "guard\n", [file(1042)]: receipt(1042, true) });
    expect((await coveredSince(t.g, tPinned, tProd, [])).ok).toBe(true);
    expect((await runtimeCoveredSince(t.g, tPinned, tPinned, tProd, [])).ok).toBe(true);
  });

  it("N2. a receipt that says runtime:false for a merge that ships lib/x.ts is a lie: A3 and A5 red", async () => {
    const r = receiptRepo();
    const pinned = r.head();
    const prod = r.land(21, { "lib/x.ts": "x\n", [file(21)]: receipt(21, false) });
    const a3 = await runtimeCoveredSince(r.g, pinned, pinned, prod, []);
    expect(a3.ok).toBe(false);
    expect((a3 as { reason: string }).reason).toMatch(/receipt says runtime:false, but its diff is runtime:true/);
    expect((await coveredSince(r.g, pinned, prod, [])).ok).toBe(false);
    const c = receiptRepo();
    const cr = c.head();
    const cp = c.land(22, { ".github/workflows/ci.yml": "ci\n", [file(22)]: receipt(22, true) });
    expect((await coveredSince(c.g, cr, cp, [])).ok).toBe(false);
  });

  it("N3. a receipt already present before the merge (reused or backdated) does not cover it", async () => {
    const r = receiptRepo();
    const recorded = r.head();
    r.land(30, { [file(31)]: receipt(31, true) });
    const prod = r.land(31, { "app/page.tsx": "v2\n" });
    const out = await coveredSince(r.g, recorded, prod, []);
    expect(out.ok).toBe(false);
    expect((out as { reason: string }).reason).toMatch(/already existed before this merge/);
    const t = receiptRepo();
    const tr = t.head();
    const tp = t.land(31, { "app/page.tsx": "v2\n", [file(31)]: receipt(31, true) });
    expect((await coveredSince(t.g, tr, tp, [])).ok).toBe(true);
  });

  it("N4. a direct (single-parent) commit not made by GitHub is never covered, even carrying a receipt and a (#N) subject", async () => {
    const r = receiptRepo();
    const recorded = r.head();
    const prod = r.direct({ "app/page.tsx": "v2\n", [file(40)]: receipt(40, true) });
    const out = await coveredSince(r.g, recorded, prod, []);
    expect(out.ok).toBe(false);
    expect((out as { reason: string }).reason).toMatch(/not a GitHub pull-request merge or squash merge/);
    expect((await coveredSince(r.g, recorded, prod, [late(receipt(40, true, [], prod))])).ok).toBe(false);
    const f = receiptRepo();
    const fr = f.head();
    const fp = f.direct({ "app/page.tsx": "v2\n", [file(99)]: receipt(99, true) }, "direct push (#99)");
    const fo = await coveredSince(f.g, fr, fp, []);
    expect(fo.ok).toBe(false);
    expect((fo as { reason: string }).reason).toMatch(/committer is not GitHub <noreply@github\.com>/);
    const t = receiptRepo();
    const tr = t.head();
    expect((await coveredSince(t.g, tr, t.squash(99, { "app/page.tsx": "v2\n", [file(99)]: receipt(99, true) }, { subject: "direct push (#99)" }), [])).ok).toBe(true);
    const u = receiptRepo();
    const ur = u.head();
    const up = u.squash(99, { "app/page.tsx": "v2\n", [file(99)]: receipt(99, true) }, { committer: { name: "x", email: "x@users.noreply.github.com" } });
    expect((await coveredSince(u.g, ur, up, [])).ok).toBe(false);
  });

  it("N5. a receipt for a different PR number than the merge subject does not cover it", async () => {
    const a = receiptRepo();
    const ar = a.head();
    const ap = a.land(50, { "app/page.tsx": "v2\n", [file(51)]: receipt(51, true) });
    expect((await coveredSince(a.g, ar, ap, [])).ok).toBe(false);
    const b = receiptRepo();
    const br = b.head();
    const bp = b.land(50, { "app/page.tsx": "v2\n", [file(50)]: receipt(51, true) });
    const out = await coveredSince(b.g, br, bp, []);
    expect(out.ok).toBe(false);
    expect((out as { reason: string }).reason).toMatch(/merges #50 but its receipt is for #51/);
    expect((await coveredSince(a.g, ar, ap, [late(receipt(51, true, [], ap))])).ok).toBe(false);
  });

  it("N6. an undeclared migration (migrations: [] but the merge adds 0251) is refused", async () => {
    const mig = "supabase/migrations/0251_x.sql";
    const r = receiptRepo();
    const recorded = r.head();
    const prod = r.land(60, { [mig]: "select 1;\n", [file(60)]: receipt(60, true, []) });
    const out = await coveredSince(r.g, recorded, prod, []);
    expect(out.ok).toBe(false);
    expect((out as { reason: string }).reason).toMatch(/declares migrations \[\], but it changes \["supabase\/migrations\/0251_x\.sql"\]/);
    const t = receiptRepo();
    const tr = t.head();
    const tp = t.land(60, { [mig]: "select 1;\n", [file(60)]: receipt(60, true, [mig]) });
    expect((await coveredSince(t.g, tr, tp, [])).ok).toBe(true);
  });

  it("N7. A7: more than 8 covered merges, or the oldest more than 72h behind the tip, is out of bound", async () => {
    expect(MAX_COVERED_MERGES).toBe(8);
    expect(MAX_COVERED_LAG_SECONDS).toBe(72 * 60 * 60);
    const r = receiptRepo();
    const recorded = r.head();
    let prod = recorded;
    for (let i = 0; i < 9; i += 1) {
      prod = r.land(70 + i, { [`tests/ci/x${i}.test.ts`]: "t\n", [file(70 + i)]: receipt(70 + i, false) });
    }
    const nine = await coveredSince(r.g, recorded, prod, []);
    expect(nine.ok).toBe(true);
    expect(coveredLag(r.g, (nine as { covered: string[] }).covered, prod).ok).toBe(false);
    const eight = (nine as { covered: string[] }).covered.slice(-8);
    expect(coveredLag(r.g, eight, prod)).toEqual({ ok: true });
    const t = receiptRepo();
    const tr = t.head();
    t.land(80, { "tests/ci/a.test.ts": "t\n", [file(80)]: receipt(80, false) }, { at: 1_900_000_000 });
    const tp = t.land(81, { "tests/ci/b.test.ts": "t\n", [file(81)]: receipt(81, false) }, { at: 1_900_000_000 + 80 * 3600 });
    const aged = await coveredSince(t.g, tr, tp, []);
    expect(aged.ok).toBe(true);
    expect((coveredLag(t.g, (aged as { covered: string[] }).covered, tp) as { reason: string }).reason).toMatch(/trails production by 80h/);
    const u = receiptRepo();
    const ur = u.head();
    u.land(80, { "tests/ci/a.test.ts": "t\n", [file(80)]: receipt(80, false) }, { at: 1_900_000_000 });
    const up = u.land(81, { "tests/ci/b.test.ts": "t\n", [file(81)]: receipt(81, false) }, { at: 1_900_000_000 + 71 * 3600 });
    const fresh = await coveredSince(u.g, ur, up, []);
    expect(coveredLag(u.g, (fresh as { covered: string[] }).covered, up)).toEqual({ ok: true });
  // Three fixture repositories and eleven merges of real git: 2.4 s alone, and it hit the 5 s default under full-suite load.
  }, 20_000);

  it("N8. moving app/x.ts INTO docs/production/pending-releases/ is neither record-only nor covered", async () => {
    const r = receiptRepo();
    const recorded = r.head();
    const prod = r.land(90, {}, { mv: ["app/x.ts", `${PENDING_RELEASES_DIR}/x.ts`] });
    expect(recordOnlySince(r.g, recorded, prod).ok).toBe(false);
    const out = await coveredSince(r.g, recorded, prod, []);
    expect(out.ok).toBe(false);
    expect((await runtimeChangedSince(r.g, recorded, prod))).toEqual(["app/x.ts"]);
  });

  it("S1. a squash with a correct receipt is covered by A5, A3 and A7 — and was RED before", async () => {
    const r = receiptRepo();
    const pinned = r.head();
    const prod = r.squash(70, { "app/page.tsx": "v2\n", [file(70)]: receipt(70, true) });
    expect(recordOnlySince(r.g, pinned, prod).ok).toBe(false);
    expect(await runtimeChangedSince(r.g, pinned, prod)).toEqual(["app/page.tsx"]);
    expect(await runtimeCoveredSince(r.g, pinned, pinned, prod, [])).toEqual({ ok: true });
    const since = await coveredSince(r.g, pinned, prod, []);
    expect(since).toEqual({ ok: true, commits: 1, covered: [prod] });
    expect(coveredLag(r.g, (since as { covered: string[] }).covered, prod)).toEqual({ ok: true });
  });

  it("S2. a squash whose receipt is for another PR does not cover it", async () => {
    const a = receiptRepo();
    const ar = a.head();
    const ap = a.squash(71, { "app/page.tsx": "v2\n", [file(72)]: receipt(72, true) });
    expect((await coveredSince(a.g, ar, ap, [])).ok).toBe(false);
    const b = receiptRepo();
    const br = b.head();
    const bp = b.squash(71, { "app/page.tsx": "v2\n", [file(71)]: receipt(72, true) });
    const out = await coveredSince(b.g, br, bp, []);
    expect(out.ok).toBe(false);
    expect((out as { reason: string }).reason).toMatch(/merges #71 but its receipt is for #72/);
    const t = receiptRepo();
    const tr = t.head();
    expect((await coveredSince(t.g, tr, t.squash(71, { "app/page.tsx": "v2\n", [file(71)]: receipt(71, true) }), [])).ok).toBe(true);
  });

  it("S3. a squash whose receipt already existed before it (reused or backdated) does not cover it", async () => {
    const r = receiptRepo();
    const recorded = r.head();
    r.land(73, { [file(74)]: receipt(74, true) });
    const prod = r.squash(74, { "app/page.tsx": "v2\n" });
    const out = await coveredSince(r.g, recorded, prod, []);
    expect(out.ok).toBe(false);
    expect((out as { reason: string }).reason).toMatch(/already existed before this merge/);
  });

  it("S4. a squash whose receipt understates runtime, or omits a migration, is refused", async () => {
    const mig = "supabase/migrations/0251_x.sql";
    const a = receiptRepo();
    const ar = a.head();
    const ap = a.squash(75, { "app/page.tsx": "v2\n", [file(75)]: receipt(75, false) });
    const ao = await coveredSince(a.g, ar, ap, []);
    expect(ao.ok).toBe(false);
    expect((ao as { reason: string }).reason).toMatch(/receipt says runtime:false, but its diff is runtime:true/);
    const b = receiptRepo();
    const br = b.head();
    const bp = b.squash(76, { [mig]: "select 1;\n", [file(76)]: receipt(76, true, []) });
    const bo = await coveredSince(b.g, br, bp, []);
    expect(bo.ok).toBe(false);
    expect((bo as { reason: string }).reason).toMatch(/declares migrations \[\], but it changes/);
    const t = receiptRepo();
    const tr = t.head();
    expect((await coveredSince(t.g, tr, t.squash(76, { [mig]: "select 1;\n", [file(76)]: receipt(76, true, [mig]) }), [])).ok).toBe(true);
  });

  it("S5. a revert subject never covers: Revert \"… (#N)\" is not a squash of #N", async () => {
    const r = receiptRepo();
    const recorded = r.head();
    const prod = r.squash(77, { "app/page.tsx": "v2\n", [file(77)]: receipt(77, true) }, { subject: 'Revert "title (#77)"' });
    const out = await coveredSince(r.g, recorded, prod, []);
    expect(out.ok).toBe(false);
    expect((out as { reason: string }).reason).toMatch(/not a GitHub pull-request merge or squash merge/);
    for (const subject of ["title (#77) extra", "title #77", "(#77) title"]) {
      const x = receiptRepo();
      const xr = x.head();
      expect((await coveredSince(x.g, xr, x.squash(77, { "app/page.tsx": "v2\n", [file(77)]: receipt(77, true) }, { subject }), [])).ok).toBe(false);
    }
  });

  it("S6. a squash with no receipt is refused; a late receipt naming its exact SHA covers it only when correct", async () => {
    const r = receiptRepo();
    const recorded = r.head();
    const prod = r.squash(78, { "app/page.tsx": "v2\n" });
    expect((await coveredSince(r.g, recorded, prod, [])).ok).toBe(false);
    expect((await coveredSince(r.g, recorded, prod, [late(receipt(78, true, [], prod))])).ok).toBe(true);
    expect((await coveredSince(r.g, recorded, prod, [late(receipt(78, false, [], prod))])).ok).toBe(false);
  });

  it("S7. POSITIVE CONTROL on the real squashes #1444 (a7a825b94) and #1447 (2d69bc6a8)", async () => {
    if (!GIT_USABLE) return;
    for (const [sha, pr, runtime] of [
      ["a7a825b942f5dec930d6c3860154bdfaea2320ad", 1444, true],
      ["2d69bc6a890f7aab8d6eb14072d631fd6bd328b4", 1447, true],
    ] as const) {
      if (git("cat-file", "-t", sha) !== "commit") continue;
      const parents = git("rev-list", "--parents", "-n", "1", sha)?.split(" ").slice(1) ?? [];
      expect(parents.length, `${sha} is a one-parent squash`).toBe(1);
      expect(git("log", "-1", "--format=%cn <%ce>", sha), `${sha} carries the GitHub committer`).toBe("GitHub <noreply@github.com>");
      const out = await receiptCoverage(git, sha, []);
      expect(out, `${pr}: ${JSON.stringify(out)}`).toEqual({ ok: true, runtime });
    }
  });

  it("late receipts: an exact-SHA receipt covers a merge that landed without one; one for another SHA does not", async () => {
    const r = receiptRepo();
    const recorded = r.head();
    const prod = r.land(95, { ".github/workflows/ci.yml": "ci\n" });
    expect((await coveredSince(r.g, recorded, prod, [])).ok).toBe(false);
    expect((await coveredSince(r.g, recorded, prod, [late(receipt(95, false, [], prod))])).ok).toBe(true);
    expect((await coveredSince(r.g, recorded, prod, [late(receipt(95, false, [], recorded))])).ok).toBe(false);
    const twice = [late(receipt(95, false, [], prod)), late(receipt(95, false, [], prod))];
    expect((await coveredSince(r.g, recorded, prod, twice)).ok).toBe(false);
  });

  it("a malformed receipt is refused, never ignored", () => {
    const good = JSON.parse(receipt(7, false));
    expect(parseReceipt(JSON.stringify(good)).ok).toBe(true);
    for (const bad of [
      "not json",
      "[]",
      JSON.stringify({ ...good, extra: 1 }),
      JSON.stringify({ ...good, pr: 0 }),
      JSON.stringify({ ...good, runtime: "false" }),
      JSON.stringify({ ...good, migrations: "none" }),
      JSON.stringify({ ...good, release_receipt: "01-ops/8-release-receipt.json" }),
      JSON.stringify({ ...good, merge: "a1164b9b" }),
    ]) {
      expect(parseReceipt(bad).ok, bad).toBe(false);
    }
  });

  it("every receipt in this repository parses, and the only README is documentation", () => {
    const dir = path.join(ROOT, PENDING_RELEASES_DIR);
    const names = readdirSync(dir);
    expect(names).toContain("README.md");
    for (const f of names.filter((n) => n.endsWith(".json"))) {
      const parsed = parseReceipt(readFileSync(path.join(dir, f), "utf8"));
      expect(parsed.ok, `${f}: ${parsed.ok ? "" : parsed.reason}`).toBe(true);
      expect(f, "a receipt is named for its PR").toBe(`${(parsed as { receipt: PendingReceipt }).receipt.pr}.json`);
    }
    expect(names.filter((n) => !n.endsWith(".json") && n !== "README.md")).toEqual([]);
  });

  it("A5 and A3 consult receipts only through coveredSince / runtimeCoveredSince (wiring, grepped)", () => {
    const src = read("tests/docs/canonical-production-facts.test.ts");
    const a5 = src.slice(src.indexOf("it(`A5${FRESHNESS_TAG}"), src.indexOf("it(`A7${FRESHNESS_TAG}"));
    expect(a5).toMatch(/await coveredSince\(git, recorded as string, ref, loadLateReceipts\(ref\)\)/);
    const a3 = src.slice(src.indexOf("it(`A3${FRESHNESS_TAG}"), src.indexOf("it(\"A3's deployed decision"));
    expect(a3).toMatch(/await a3Decision\(git, pinned as string, recordedHead, target, loadLateReceipts\(target\)\)/);
    expect(a3).toMatch(/freshnessVerdict\(\n\s*"A3",\n\s*fresh,/);
  });

  it("F1 (Privacy, #1052 peer review): a refresh that moves the recorded HEAD past a runtime merge but leaves the pin FAILS A3", async () => {
    const r = receiptRepo();
    const P = r.head();
    const M1 = r.land(100, { "app/page.tsx": "v2\n", [file(100)]: receipt(100, true) });
    expect((await runtimeCoveredSince(r.g, P, P, M1, [])).ok).toBe(true);
    const R = r.land(101, { "docs/production/current-state.md": "head=M1 pin=P\n" }, { rm: [file(100)] });
    const a5 = await coveredSince(r.g, M1, R, []);
    expect(a5.ok).toBe(true);
    expect(coveredLag(r.g, (a5 as { covered: string[] }).covered, R)).toEqual({ ok: true });
    expect(await runtimeChangedSince(r.g, P, R)).toEqual(["app/page.tsx"]);
    const a3 = await runtimeCoveredSince(r.g, P, M1, R, []);
    expect(a3.ok).toBe(false);
    expect((a3 as { reason: string }).reason).toMatch(/lies at or before the recorded Current Git branch HEAD/);
    const M2 = r.land(102, { "lib/x.ts": "x\n", [file(102)]: receipt(102, true) });
    expect((await runtimeCoveredSince(r.g, P, M1, M2, [])).ok).toBe(false);
    expect(await runtimeCoveredSince(r.g, M1, M1, M2, [])).toEqual({ ok: true });
  });

  it("F2 (Privacy, #1052 peer review): the same late receipt read from the checkout AND production counts once", async () => {
    const r = receiptRepo();
    const recorded = r.head();
    const prod = r.land(110, { ".github/workflows/ci.yml": "ci\n" });
    const text = receipt(110, false, [], prod);
    const both = new Map([[`checkout:110.json`, text], [`production:110.json`, `${JSON.stringify(JSON.parse(text), null, 2)}\n`]]);
    const loaded = collectLateReceipts(both);
    expect(loaded).toHaveLength(1);
    expect(await coveredSince(r.g, recorded, prod, loaded)).toEqual({ ok: true, commits: 1, covered: [prod] });
    const differ = new Map([[`checkout:110.json`, text], [`production:110.json`, receipt(110, true, [], prod)]]);
    const two = collectLateReceipts(differ);
    expect(two).toHaveLength(2);
    const out = await coveredSince(r.g, recorded, prod, two);
    expect(out.ok).toBe(false);
    expect((out as { reason: string }).reason).toMatch(/named by 2 late receipts/);
  });

  it("Codex P2 4355228345: a covered runtime merge REVERTED by a later covered merge still requires the pin to move", async () => {
    const r = receiptRepo();
    const P = r.head();
    r.land(120, { "app/page.tsx": "v2\n", [file(120)]: receipt(120, true) });
    const M2 = r.land(121, { "app/page.tsx": "v1\n", [file(121)]: receipt(121, true) });
    const R = r.land(122, { "docs/production/current-state.md": "head=M2 pin=P\n" }, { rm: [file(120), file(121)] });
    const deployed = await runtimeChangedSince(r.g, P, R);
    expect(deployed).toEqual([]);
    expect((await coveredSince(r.g, M2, R, [])).ok).toBe(true);
    const a3 = await a3Decision(r.g, P, M2, R, []);
    expect(a3.fresh, "A3 must not pass while the pin is behind two shipped runtime merges").toBe(false);
    expect((a3.covered as { reason: string }).reason).toMatch(/lies at or before the recorded Current Git branch HEAD/);
    const b = await a3Decision(r.g, P, P, M2, []);
    expect(b.fresh).toBe(true);
    const c = await a3Decision(r.g, M2, M2, R, []);
    expect(c.fresh).toBe(true);
  });
});
