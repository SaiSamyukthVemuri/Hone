import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { makeTmpDir } from "../helpers/tmp-dir";
// @ts-expect-error - .mjs utility ships without type declarations
import { BROWSER_LANES, currentRuns, newestRunPerName, parseEvidence } from "../../scripts/eng/readiness.mjs";
// @ts-expect-error - .mjs utility ships without type declarations
import { readReadiness } from "../../scripts/eng/readiness-read.mjs";
// @ts-expect-error - .mjs utility ships without type declarations
import { renderHtml, renderText } from "../../scripts/eng/readiness-render.mjs";

const HEAD = "a".repeat(40);
const OLD = "b".repeat(40);
const NOW = new Date("2026-12-22T15:00:00Z");
const CLI = path.resolve(__dirname, "../../scripts/eng/cli.mjs");
const REQUIRED = ["changed-path detection", "browser e2e (local stack)", "payment browser e2e (fake stripe)"];
const MIGRATION = "supabase/migrations/0600_example.sql";
const CODEX = { id: 199175422, type: "Bot", login: "chatgpt-codex-connector[bot]" };

type Json = Record<string, unknown>;
type Row = { id: string; state: string; detail: string; source: string };
type Report = { rows: Row[]; openCount: number; error?: string; complete: boolean; engineer: string | null; firstOpen: string | null };

const SHARD = "browser shard 1 (extended)";
const UNEXPANDED_SHARD = "browser shard ${{ matrix.shard }} (${{ needs.changes.outputs.browser_extended }})";
const run = (name: string, conclusion: string | null = "success", suite = 1) => ({
  name, status: conclusion === null ? "in_progress" : "completed", conclusion, head_sha: HEAD, started_at: "2026-12-22T10:00:00Z",
  app: { slug: "github-actions" }, check_suite: { id: suite },
});
const workflowRun = (suite: number, startedAt = "2026-12-22T10:00:00Z", over: Json = {}) => ({
  id: suite, check_suite_id: suite, workflow_id: 5, event: "pull_request", head_branch: "feat/x", run_started_at: startedAt, ...over,
});
const summaryComment = (code_review: Json, user: Json = CODEX) => ({
  id: 2, user, created_at: "2026-12-22T11:00:00Z",
  body: "<!-- codex-review-state:v1 " + JSON.stringify({ code_review }) + " -->\nReviews are triggered when you comment \"@codex review\".",
});
const verdict = (sha: string) => ({
  id: 1, user: CODEX, created_at: "2026-12-22T11:00:00Z", body: "Codex Review: Didn't find any major issues.\n\n**Reviewed commit:** `" + sha.slice(0, 10) + "`",
});
const asFile = (value: unknown) => ({ encoding: "base64", content: Buffer.from(JSON.stringify(value)).toString("base64") });
const productionRecord = (max: string) => asFile({ hosted_migration_max: max });

type Over = { pull?: Json; checks?: Json[]; workflows?: Json[]; onBase?: string[]; issues?: Json[]; inline?: Json[]; files?: Json[]; receipt?: Json | null; max?: string; routes?: Json };

function world(over: Over = {}): Json {
  const files = over.files ?? [{ filename: "app/page.tsx" }];
  const migrations = files.map((f) => String(f.filename)).filter((f) => f.startsWith("supabase/migrations/"));
  const pull = {
    number: 7, title: "feat: example", state: "open", draft: false, merged_at: null, mergeable: true, changed_files: files.length,
    head: { sha: HEAD }, base: { ref: "main", sha: OLD }, ...over.pull,
  };
  const checks = over.checks ?? [...REQUIRED, SHARD].map((name) => run(name));
  const workflows = over.workflows ?? [workflowRun(1)];
  const receipt = over.receipt === undefined ? { pr: 7, runtime: true, migrations } : over.receipt;
  const contents = "repos/{repo}/contents/docs/production/";
  return {
    "repos/{repo}/pulls/7": pull,
    "repos/{repo}/pulls/7/reviews": [[]],
    "repos/{repo}/pulls/7/comments": [over.inline ?? []],
    "repos/{repo}/issues/7/comments": [over.issues ?? [verdict(HEAD)]],
    ["repos/{repo}/commits/" + HEAD + "/check-runs"]: [{ total_count: checks.length, check_runs: checks }],
    ["repos/{repo}/actions/runs?head_sha=" + HEAD]: [{ total_count: workflows.length, workflow_runs: workflows }],
    ["repos/{repo}/git/trees/" + encodeURIComponent("main:supabase/migrations")]: { truncated: false, tree: (over.onBase ?? []).map((name) => ({ path: name })) },
    "repos/{repo}/rules/branches/main": [{ type: "deletion" }, { type: "required_status_checks", parameters: { required_status_checks: REQUIRED.map((context) => ({ context })) } }],
    "repos/{repo}/pulls/7/files": [files],
    ...(receipt ? { [contents + "pending-releases/7.json?ref=" + HEAD]: asFile(receipt) } : {}),
    [contents + "migration-state.json?ref=" + HEAD]: productionRecord(over.max ?? "0590"),
    [contents + "migration-state.json?ref=main"]: productionRecord(over.max ?? "0590"),
    ...over.routes,
  };
}

const fetcherFor = (routes: Json) => (p: string) => {
  if (routes[p] === undefined) return { ok: false, reason: "gh: Not Found (HTTP 404)" };
  if (routes[p] === "DOWN") return { ok: false, reason: "gh: Server Error (HTTP 502)" };
  return { ok: true, data: routes[p] };
};

const entry = (over: Json = {}) => ({ commit: HEAD, result: "passed", by: "Release engineer", at: "2026-12-22", ...over });
const KINDS = ["other_reviews", "staging", "rollback", "owner_acceptance", "authorization"];
const fullEvidence = (over: Json = {}) => ({ ...Object.fromEntries(KINDS.map((k) => [k, entry()])), ...over });

let dir: string;
beforeEach(() => {
  dir = makeTmpDir("readiness-");
});

const record = (file: Json) => writeFileSync(path.join(dir, "7.json"), JSON.stringify({ pr: 7, ...file }));
const read = (over?: Over): Report => readReadiness({ pr: 7, fetcher: fetcherFor(world(over)), evidenceDir: dir });
const state = (r: Report, id: string) => r.rows.find((x) => x.id === id)?.state;
const detail = (r: Report, id: string) => r.rows.find((x) => x.id === id)?.detail ?? "";

describe("evidence belongs to one exact commit", () => {
  it("counts nothing open only when every item holds at this commit, and still does not call it approved", () => {
    record({ evidence: fullEvidence(), engineer: "Release engineer" });
    const r = read();
    expect(r.rows.filter((x) => !["done", "not_needed"].includes(x.state))).toEqual([]);
    expect(r.openCount).toBe(0);
    expect(r.complete).toBe(true);
    for (const page of [renderText([r], NOW), renderHtml([r], NOW)]) {
      expect(page).toContain("Nothing open here. A person still decides.");
      expect(page).not.toMatch(/\bapproved\b|ready to (merge|release|ship)/i);
    }
  });

  it.each(KINDS)("shows %s recorded for another commit as out of date", (kind) => {
    for (const result of [{ result: "passed" }, { result: "not_needed", note: "Not used" }]) {
      record({ evidence: fullEvidence({ [kind]: entry({ commit: OLD, ...result }) }) });
      const r = read();
      expect(state(r, kind)).toBe("stale");
      expect(detail(r, kind)).toContain(OLD.slice(0, 10));
      expect(r.openCount).toBe(1);
    }
  });

  it("does not take a Codex verdict for another commit as a review of this one", () => {
    expect(state(read({ issues: [verdict(OLD)] }), "review")).toBe("stale");
    expect(state(read({ issues: [] }), "review")).toBe("missing");
  });

  it("keeps a blocker recorded for another commit open, marked to check", () => {
    record({ evidence: fullEvidence(), blockers: [{ commit: OLD, text: "Texting is not verified" }], next_decision: { commit: OLD, text: "Choose a date" } });
    const r = read();
    expect(r.openCount).toBe(1);
    expect(r.firstOpen).toBe("Texting is not verified");
    const text = renderText([r], NOW);
    expect(text).toContain("Texting is not verified (recorded for " + OLD.slice(0, 10) + ", check it still applies)");
    expect(text).toContain("Choose a date (recorded for " + OLD.slice(0, 10));
  });

  it("refuses to mix two commits when one arrives during the read", () => {
    const routes = world();
    const base = fetcherFor(routes);
    let reads = 0;
    const fetcher = (p: string) => {
      if (p !== "repos/{repo}/pulls/7") return base(p);
      reads += 1;
      return { ok: true, data: { ...(routes[p] as Json), head: { sha: reads === 1 ? HEAD : OLD } } };
    };
    const r: Report = readReadiness({ pr: 7, fetcher, evidenceDir: dir });
    expect(r.error).toMatch(/new commit/i);
    expect(r.rows).toBeUndefined();
  });
});

describe("the evidence file", () => {
  it("shows nothing recorded when there is no file", () => {
    const r = read();
    for (const kind of KINDS) expect(state(r, kind)).toBe("missing");
    expect(r.engineer).toBeNull();
    expect(r.complete).toBe(true);
  });

  const staging = (over: Json) => JSON.stringify({ pr: 7, evidence: { staging: entry(over) } });
  it.each([
    ["not JSON", "{", "not valid JSON"],
    ["another pull request", JSON.stringify({ pr: 8 }), "the file.pr"],
    ["a short commit", staging({ commit: "aaaaaaaaaa" }), "evidence.staging.commit"],
    ["nobody named", staging({ by: " " }), "evidence.staging.by"],
    ["a date that does not exist", staging({ at: "2026-13-40" }), "evidence.staging.at"],
    ["a result it does not know", staging({ result: "approved" }), "evidence.staging.result"],
    ["an inherited result name", staging({ result: "constructor" }), "evidence.staging.result"],
    ["not needed without a reason", staging({ result: "not_needed" }), "note must say why"],
    ["checks recorded by hand", JSON.stringify({ pr: 7, evidence: { ci: entry() } }), "unknown field: ci"],
    ["a blocker with no commit", JSON.stringify({ pr: 7, blockers: [{ text: "x" }] }), "blockers[0].commit"],
  ])("cannot be used with %s, and says why", (_name, text, why) => {
    expect(parseEvidence(text, 7)).toMatchObject({ ok: false, problem: expect.stringContaining(why) });
    writeFileSync(path.join(dir, "7.json"), text);
    const r = read();
    expect(state(r, "authorization")).toBe("unknown");
    expect(detail(r, "authorization")).toContain(why);
    expect(r.complete).toBe(false);
  });

  it("cannot say a migration needs no authorization", () => {
    record({ evidence: fullEvidence({ authorization: entry({ result: "not_needed", note: "Routine" }) }) });
    expect(state(read(), "authorization")).toBe("not_needed");
    expect(state(read({ files: [{ filename: MIGRATION }] }), "authorization")).toBe("failed");
    const unread = read({ files: [{ filename: MIGRATION }], routes: { "repos/{repo}/pulls/7/files": "DOWN" } });
    expect(state(unread, "authorization")).toBe("unknown");
    expect(detail(unread, "authorization")).toContain("Recorded as not needed, but the changed files could not be read.");
  });
});

describe("checks", () => {
  it("is not done while a required check has not started, even when all that started passed", () => {
    const r = read({ checks: [run("Vercel"), run(REQUIRED[0])] });
    expect(state(r, "ci")).toBe("waiting");
    expect(detail(r, "ci")).toContain("browser e2e (local stack)");
    expect(state(r, "browser")).toBe("waiting");
  });

  const gateRuns = [workflowRun(1), workflowRun(2, "2026-12-22T09:00:00Z", { workflow_id: 6 }), workflowRun(3, "2026-12-22T12:00:00Z", { workflow_id: 6 })];

  it("lets the newest run of a workflow decide, in both directions", () => {
    const twice = (first: string, second: string | null) =>
      read({ workflows: gateRuns, checks: [...REQUIRED.map((name) => run(name)), run("gate", first, 2), run("gate", second, 3)] });
    expect(state(twice("failure", "success"), "ci")).toBe("done");
    expect(detail(twice("failure", "success"), "ci")).toContain("Failed at first, then passed when run again: gate");
    expect(state(twice("success", "failure"), "ci")).toBe("failed");
    expect(state(twice("failure", null), "ci")).toBe("waiting");
  });

  const cancelledThenNew = [workflowRun(1, "2026-12-22T09:00:00Z"), workflowRun(2, "2026-12-22T09:00:22Z")];
  const cancelled = [run(REQUIRED[0], "cancelled"), run(UNEXPANDED_SHARD, "cancelled"), run(REQUIRED[1], "failure")];

  it("drops every check of a cancelled older run, even one the newer run names differently", () => {
    const r = read({ workflows: cancelledThenNew, checks: [...cancelled, ...[...REQUIRED, SHARD].map((name) => run(name, "success", 2))] });
    expect([state(r, "ci"), state(r, "browser")]).toEqual(["done", "done"]);
  });

  it("waits for a check the newest run has not created yet, instead of using the older failure", () => {
    const r = read({ workflows: cancelledThenNew, checks: [...cancelled, run(REQUIRED[0], "success", 2), run(REQUIRED[2], "skipped", 2), run(SHARD, null, 2)] });
    expect([state(r, "ci"), state(r, "browser")]).toEqual(["waiting", "waiting"]);
    expect(detail(r, "ci")).toContain("Not started: browser e2e (local stack)");
    expect(detail(r, "browser")).toBe("Still running: " + SHARD + ".");
    const vercel = { ...run("Vercel"), app: { slug: "vercel" }, check_suite: { id: 90 } };
    const queued = read({ workflows: cancelledThenNew, checks: [...cancelled, vercel] });
    expect([state(queued, "ci"), state(queued, "browser")]).toEqual(["waiting", "waiting"]);
  });

  it("counts an older run that was started again as the newest", () => {
    const again = [workflowRun(1, "2026-12-22T12:00:00Z"), workflowRun(2, "2026-12-22T09:00:00Z")];
    expect(state(read({ workflows: again, checks: [...REQUIRED, SHARD].flatMap((name) => [run(name, "failure"), run(name, "success", 2)]) }), "ci")).toBe("failed");
  });

  it("does not let a run for another branch or event stand in for this one", () => {
    for (const over of [{ head_branch: "feat/y" }, { event: "workflow_dispatch" }]) {
      const workflows = [workflowRun(1), workflowRun(2, "2026-12-22T12:00:00Z", over)];
      const checks = [...REQUIRED, SHARD].flatMap((name) => [run(name, "failure"), run(name, "success", 2)]);
      expect(state(read({ workflows, checks }), "ci")).toBe("failed");
    }
  });

  it("says not known when it cannot tell which workflow run a check belongs to", () => {
    const route = "repos/{repo}/actions/runs?head_sha=" + HEAD;
    for (const r of [read({ routes: { [route]: "DOWN" } }), read({ routes: { [route]: [{ total_count: 2, workflow_runs: [workflowRun(1)] }] } }), read({ workflows: [workflowRun(9)] })]) {
      expect([state(r, "ci"), state(r, "browser")]).toEqual(["unknown", "unknown"]);
      expect(r.complete).toBe(false);
    }
  });

  it("keeps the newest check by name for checks that are not workflow jobs", () => {
    const at = (startedAt: string, conclusion: string) => ({ name: "CodeQL", app: "github-advanced-security", suiteId: 50, startedAt, conclusion });
    const kept = currentRuns([at("2026-12-22T09:00:00Z", "failure"), at("2026-12-22T10:00:00Z", "success")], []).kept;
    expect(kept.map((r: { conclusion: string }) => r.conclusion)).toEqual(["success"]);
  });

  it("keeps a failure when it cannot tell which run is newest", () => {
    const at = "2026-12-22T09:00:00Z";
    const pair = (failedAt: string | null) => [
      { name: "gate", conclusion: "failure", startedAt: failedAt },
      { name: "gate", conclusion: "success", startedAt: at },
    ];
    expect(newestRunPerName(pair(null)).kept).toHaveLength(2);
    expect(newestRunPerName(pair(at)).kept).toHaveLength(2);
  });

  it("shows failed browser checks, and names the ones skipped as not needed", () => {
    const failed = read({ checks: [run(REQUIRED[0]), run(REQUIRED[1]), run(REQUIRED[2], "failure")] });
    expect(state(failed, "browser")).toBe("failed");
    const skipped = read({ checks: [run(REQUIRED[0]), run(REQUIRED[1]), run(REQUIRED[2], "skipped"), run(SHARD)] });
    expect(state(skipped, "browser")).toBe("done");
    expect(detail(skipped, "browser")).not.toContain("payment");
    expect(detail(skipped, "ci")).toContain("Skipped as not needed for this change: payment browser e2e");
  });

  it("says no browser test ran when every one was skipped, and passed only for one that ran", () => {
    const none = read({ checks: [run(REQUIRED[0]), run(REQUIRED[1]), run(REQUIRED[2], "skipped"), run(UNEXPANDED_SHARD, "skipped")] });
    expect(state(none, "browser")).toBe("not_needed");
    expect(detail(none, "browser")).toBe("No browser test ran. The checks judged none was needed for this change.");
    const ran = read({ checks: [run(REQUIRED[0]), run(REQUIRED[1]), run(REQUIRED[2], "skipped"), run(SHARD)] });
    expect(state(ran, "browser")).toBe("done");
    expect(detail(ran, "browser")).toBe("Passed: " + SHARD + ".");
    const unseen = read({ checks: [run(REQUIRED[0]), run(REQUIRED[1]), run(REQUIRED[2], "skipped")] });
    expect(state(unseen, "browser")).toBe("unknown");
  });

  it("knows every browser job in the CI workflow", () => {
    const ci = readFileSync(path.resolve(__dirname, "../../.github/workflows/ci.yml"), "utf8");
    const jobs = ci.slice(ci.indexOf("\njobs:")).split(/\n(?= {2}[a-z][\w-]*:\n)/).filter((job) => job.includes("playwright-system-deps.sh"));
    expect(jobs.length).toBeGreaterThan(4);
    for (const job of jobs) expect(/^ {4}name: (.+)$/m.exec(job)?.[1]).toMatch(BROWSER_LANES);
  });

  it("never reads a failed request as done", () => {
    const checks = "repos/{repo}/commits/" + HEAD + "/check-runs";
    const down = read({ routes: { [checks]: "DOWN", "repos/{repo}/pulls/7/comments": "DOWN", "repos/{repo}/pulls/7/files": "DOWN" } });
    for (const id of ["ci", "browser", "review", "earlier_findings", "receipt", "migrations"]) expect(state(down, id)).toBe("unknown");
    expect(down.complete).toBe(false);
    const rules = read({ routes: { "repos/{repo}/rules/branches/main": "DOWN" } });
    expect(state(rules, "ci")).toBe("unknown");
    expect(rules.complete).toBe(false);
    expect(state(read({ pull: { changed_files: 3001 } }), "migrations")).toBe("unknown");
    const receipt = "repos/{repo}/contents/docs/production/pending-releases/7.json?ref=" + HEAD;
    expect(state(read({ routes: { [receipt]: "DOWN" } }), "receipt")).toBe("unknown");
    expect(read({ routes: { "repos/{repo}/pulls/7": "DOWN" } }).error).toContain("HTTP 502");
  });
});

describe("the pull request, its findings and its receipt", () => {
  it.each([
    [{ draft: true }, "waiting"],
    [{ mergeable: false }, "failed"],
    [{ mergeable: null }, "unknown"],
    [{ state: "closed" }, "failed"],
    [{ state: "closed", merged_at: "2026-12-22T09:00:00Z" }, "done"],
  ])("reads %j as %s", (pull, expected) => {
    expect(state(read({ pull }), "pull_request")).toBe(expected);
  });

  it("leaves findings from earlier commits open, because it cannot see the threads", () => {
    const finding = { id: 5, user: CODEX, commit_id: HEAD, original_commit_id: OLD, path: "a.ts", line: 1, body: "**<sub><sub>![P2 Badge](x)</sub></sub>  Title**" };
    const r = read({ inline: [finding] });
    expect(state(r, "review")).toBe("done");
    expect(state(r, "earlier_findings")).toBe("unknown");
    expect(state(read({ inline: [{ ...finding, original_commit_id: HEAD }] }), "review")).toBe("failed");
  });

  it("reads the state Codex keeps in its own summary, and never counts that comment as a request", () => {
    const at = (code: Json, user?: Json) => read({ issues: [summaryComment({ commit_sha: HEAD, ...code }, user)] });
    const clean = { status: "completed", has_any_findings: false };
    expect(state(at(clean), "review")).toBe("done");
    expect(state(at({ status: "running", has_any_findings: null }), "review")).toBe("waiting");
    expect(detail(at({ status: "running", has_any_findings: null }), "review")).toBe("Codex is reviewing this commit now.");
    expect(state(at({ status: "completed", has_any_findings: true }), "review")).toBe("unknown");
    expect(state(at({ status: "constructor" }), "review")).toBe("missing");
    expect(state(at({ ...clean, commit_sha: OLD }), "review")).toBe("stale");
    expect(state(at(clean, { id: 1, type: "User", login: "someone" }), "review")).not.toBe("done");
  });

  it("waits while Codex reviews this commit again, and lets a finding here win over its summary", () => {
    const running = summaryComment({ commit_sha: HEAD, status: "running", has_any_findings: null });
    expect(state(read({ issues: [verdict(HEAD), running] }), "review")).toBe("waiting");
    const finding = { id: 5, user: CODEX, commit_id: HEAD, original_commit_id: HEAD, path: "a.ts", line: 1, body: "**<sub><sub>![P2 Badge](x)</sub></sub>  Title**" };
    expect(state(read({ inline: [finding], issues: [summaryComment({ commit_sha: HEAD, status: "completed", has_any_findings: false })] }), "review")).toBe("failed");
  });

  it("still waits for an answer a person asked for", () => {
    const asked = { id: 3, user: { id: 1, type: "User", login: "someone" }, created_at: "2026-12-22T11:00:00Z", body: "@codex review" };
    expect(state(read({ issues: [asked] }), "review")).toBe("waiting");
  });

  it("asks for a receipt unless only production records change", () => {
    expect(state(read({ receipt: null }), "receipt")).toBe("missing");
    expect(state(read({ receipt: null, files: [{ filename: "docs/production/current-state.md" }] }), "receipt")).toBe("not_needed");
    expect(state(read({ receipt: { pr: 8, migrations: [] } }), "receipt")).toBe("failed");
    expect(state(read({ receipt: { pr: 7, migrations: [MIGRATION] } }), "receipt")).toBe("failed");
  });
});

describe("migrations", () => {
  const files = [{ filename: MIGRATION, status: "added" }];
  const receipt = (deploy: string) => ({ pr: 7, runtime: true, migrations: [MIGRATION], deploy_before_apply: deploy });
  const applyFirst = { files, receipt: receipt("requires_apply_first") };
  const checks = (...more: Json[]) => [...REQUIRED.map((name) => run(name)), ...more];

  it("waits for an apply-first migration until the signed proof passes at this commit", () => {
    const gate = "production apply evidence";
    expect(state(read({ ...applyFirst, checks: checks() }), "migrations")).toBe("waiting");
    expect(state(read({ ...applyFirst, checks: checks(run(gate, "failure")) }), "migrations")).toBe("waiting");
    const workflows = [workflowRun(1), workflowRun(2, "2026-12-22T09:00:00Z", { workflow_id: 6 }), workflowRun(3, "2026-12-22T10:00:00Z", { workflow_id: 6 })];
    expect(state(read({ ...applyFirst, workflows, checks: checks(run(gate, "failure", 2), run(gate, "success", 3)) }), "migrations")).toBe("done");
  });

  it("does not hold the merge for a migration the app does not need first", () => {
    expect(state(read({ files, receipt: receipt("safe") }), "migrations")).toBe("after_merge");
    expect(state(read({ files, receipt: { pr: 7, migrations: [MIGRATION] } }), "migrations")).toBe("unknown");
  });

  it("knows a migration production already has, and says when the record cannot be read", () => {
    expect(state(read({ ...applyFirst, max: "0600", onBase: ["0600_example.sql"] }), "migrations")).toBe("done");
    const r = read({ ...applyFirst, routes: { "repos/{repo}/contents/docs/production/migration-state.json?ref=main": "DOWN" } });
    expect(state(r, "migrations")).toBe("unknown");
    expect(r.complete).toBe(false);
  });

  const other = "supabase/migrations/0600_other.sql";
  it.each([
    ["edits", { filename: MIGRATION, status: "modified" }],
    ["removes", { filename: MIGRATION, status: "removed" }],
    ["renames", { filename: "supabase/migrations/0700_example.sql", previous_filename: MIGRATION, status: "renamed" }],
    ["moves away", { filename: "docs/x.sql", previous_filename: MIGRATION, status: "renamed" }],
    ["adds a second file numbered like", { filename: other, status: "added" }],
  ])("does not pass a change that %s a migration production already has", (_name, file) => {
    const r = read({ files: [file], max: "0600", onBase: ["0600_example.sql"] });
    expect(state(r, "migrations")).toBe("failed");
    expect(detail(r, "migrations")).toBe("0600 is already applied and must not change. Write a new migration.");
    expect(state(read({ files: [file], max: "0599", onBase: ["0600_example.sql"] }), "migrations")).not.toBe("failed");
  });

  it("does not call a new file applied only because its number is below the newest one in production", () => {
    expect(state(read({ ...applyFirst, max: "0700" }), "migrations")).toBe("waiting");
    const tree = "repos/{repo}/git/trees/" + encodeURIComponent("main:supabase/migrations");
    for (const answer of ["DOWN", { truncated: true, tree: [] }]) {
      const r = read({ ...applyFirst, max: "0700", routes: { [tree]: answer } });
      expect(state(r, "migrations")).toBe("unknown");
      expect(r.complete).toBe(false);
    }
  });

  it("sees a migration that was renamed away", () => {
    expect(state(read({ files: [{ filename: "docs/x.sql", previous_filename: MIGRATION }] }), "receipt")).toBe("failed");
  });
});

describe("the page", () => {
  it("shows text from GitHub and the file as text, never as markup or terminal codes", () => {
    record({ engineer: "<img src=x>", evidence: { staging: entry({ note: "\x1b[2Jgone" }) } });
    const r = read({ pull: { title: '<script>alert("x")</script>' } });
    const page = renderHtml([r], NOW);
    expect(page).not.toMatch(/<script|<img/);
    expect(page).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
    expect(renderText([r], NOW)).not.toContain("\x1b");
  });

  it("has no form, script or outside file, and says it cannot approve", () => {
    const page = renderHtml([read(), { pr: 9, repo: "o/r", error: "GitHub could not be read: x" }], NOW);
    expect(page).not.toMatch(/<(form|button|input|script|iframe|link)\b/);
    expect(page).toContain("It cannot approve, merge or change anything.");
    expect(page).toContain('href="#pr-9"');
    expect(page).toContain(HEAD);
  });
});

describe("the command", () => {
  function runCli(args: string[]) {
    const [bin, cwd, evidence] = ["bin", "cwd", "evidence"].map((d) => path.join(dir, d));
    for (const d of [bin, cwd, evidence]) mkdirSync(d, { recursive: true });
    const log = path.join(dir, "calls.log");
    const routesFile = path.join(dir, "routes.json");
    writeFileSync(path.join(evidence, "7.json"), JSON.stringify({ pr: 7, evidence: fullEvidence() }));
    writeFileSync(routesFile, JSON.stringify(world()).replaceAll("{repo}", "SaiSamyukthVemuri/Hone"));
    const fake = path.join(bin, "gh");
    writeFileSync(
      fake,
      [
        "#!" + process.execPath,
        'const fs = require("node:fs");',
        "const args = process.argv.slice(2);",
        "fs.appendFileSync(" + JSON.stringify(log) + ', JSON.stringify(args) + "\\n");',
        "const data = JSON.parse(fs.readFileSync(" + JSON.stringify(routesFile) + ', "utf8"))[args[1]];',
        'if (data === undefined) { console.error("gh: Not Found (HTTP 404)"); process.exit(1); }',
        "console.log(JSON.stringify(data));",
      ].join("\n"),
    );
    chmodSync(fake, 0o755);
    const result = spawnSync(process.execPath, [CLI, "readiness", ...args, "--evidence", evidence], { cwd, encoding: "utf8", env: { ...process.env, HOME: cwd, PATH: bin } });
    const calls: string[][] = readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    return { result, calls, left: [readdirSync(cwd), readdirSync(evidence)], file: readFileSync(path.join(evidence, "7.json"), "utf8") };
  }

  it.each([[["7"]], [["7", "--html"]], [["--json"]]])("only reads with %j: plain GitHub reads, no file left behind", (args) => {
    const { result, calls, left, file } = runCli(args);
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(HEAD);
    expect(calls.length).toBeGreaterThan(5);
    for (const call of calls) {
      expect(call[0]).toBe("api");
      expect(call[1]).toMatch(/^repos\/SaiSamyukthVemuri\/Hone\//);
      expect(call.slice(2).filter((a) => !["--paginate", "--slurp"].includes(a))).toEqual([]);
    }
    expect(left).toEqual([[], ["7.json"]]);
    expect(JSON.parse(file)).toEqual({ pr: 7, evidence: fullEvidence() });
  });

  it("refuses words it does not know, such as approve or merge, before it reads anything", () => {
    const cli = (...args: string[]) => spawnSync(process.execPath, [CLI, "readiness", ...args], { encoding: "utf8", env: { ...process.env, PATH: dir } });
    for (const word of ["approve", "merge", "--approve", "constructor"]) expect(cli("7", word).status).toBe(2);
    const none = cli("--evidence", dir);
    expect(none.status).toBe(2);
    expect(none.stderr).toContain("no evidence files");
    writeFileSync(path.join(dir, "plain.txt"), "");
    for (const wrong of ["typo", "plain.txt"]) {
      for (const args of [["7"], []]) {
        const r = cli(...args, "--evidence", path.join(dir, wrong));
        expect(r.status).toBe(2);
        expect(r.stderr).toContain("There is no evidence folder at " + path.join(dir, wrong));
      }
    }
  });
});
