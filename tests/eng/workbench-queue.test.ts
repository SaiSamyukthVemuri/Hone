import { describe, expect, it } from "vitest";
// @ts-expect-error - operator-only Node module
import { liveQueue, offlineQueue } from "../../scripts/eng/workbench/queue.mjs";
// @ts-expect-error - operator-only Node module
import { board } from "../../scripts/eng/workbench/board.mjs";

const a = "a".repeat(40);
const b = "b".repeat(40);
const c = "c".repeat(40);
const first = { number: 1, title: "First", base: a, head: b, headRef: "topic", baseRef: "main", draft: false, files: ["app/a.ts"] };
const second = { ...first, number: 2, title: "Follow-up", base: b, head: c, baseRef: "topic", headRef: "next" };
const overlap = { inputs: [first, second], pairs: [{ pair: [1, 2], merge: "clean", included: 1, identical: ["app/a.ts"], sameResult: [], different: [] }] };
const actor = { id: 199175422, login: "chatgpt-codex-connector[bot]", type: "Bot" };
const expected = ["changed-path detection", "typecheck / lint / build / test / safety gates",
  "records pre-flight (ledger + receipt)", "browser e2e (local stack)"];
const runs = expected.map(name => ({ name, status: "completed", head_sha: b, conclusion: "success" }));

const applyRun = {
  id: 77, run_number: 30, status: "completed", conclusion: "success", event: "pull_request_target",
  path: ".github/workflows/production-apply-evidence.yml", repository: { full_name: "SaiSamyukthVemuri/Hone" },
  head_sha: a, pull_requests: [{ number: 1, head: { sha: b, ref: "topic" }, base: { sha: a, ref: "main" } }],
};

function github(options: { apply?: unknown[] | null; docs?: boolean; move?: boolean; checks?: typeof runs; total?: number; draft?: boolean;
  reviewer?: number; unavailable?: boolean; count?: number; currentFinding?: boolean; priorReview?: boolean } = {}) {
  const repo = { full_name: "SaiSamyukthVemuri/Hone" };
  let reads = 0;
  const items = options.checks ?? runs;
  return (path: string) => {
    if (path === "repos/{repo}/pulls/1") {
      reads++;
      return { ok: true, data: { number: 1, title: "Example", state: "open", draft: options.draft ?? false,
        head: { sha: reads === 3 && options.move ? c : b, ref: "topic", repo }, base: { sha: a, ref: "main", repo },
        changed_files: options.count ?? 1 } };
    }
    if (path === "repos/{repo}/actions/workflows/production-apply-evidence.yml/runs?event=pull_request_target&per_page=100") {
      return options.apply === null ? { ok: false } : { ok: true, data: { workflow_runs: options.apply ?? [applyRun] } };
    }
    if (options.docs && path.endsWith("/files?per_page=100")) return { ok: true, data: [[{ filename: "docs/engineering/workbench.md" }]] };
    if (path.endsWith("/files?per_page=100")) return { ok: true, data: [[{ filename: "scripts/a.mjs", previous_filename: "scripts/b.mjs" }]] };
    if (path.endsWith("/reviews")) return options.unavailable ? { ok: false, reason: "unavailable" } : { ok: true, data: [[{
      id: 1, user: { ...actor, id: options.reviewer ?? actor.id }, commit_id: options.priorReview ? a : b, body: "Didn't find any major issues",
    }]] };
    if (path.endsWith("/pulls/1/comments") && options.currentFinding) return { ok: true, data: [[{
      body: "![P1 Badge]", commit_id: b, original_commit_id: b, id: 33,
    }]] };
    if (path.endsWith("/comments")) return { ok: true, data: [[]] };
    if (path.endsWith("/check-runs")) return { ok: true, data: [{ total_count: options.total ?? items.length, check_runs: items }] };
    throw new Error("Unexpected GitHub read " + path);
  };
}

describe("OPS queue", () => {
  it("orders stacks, shows assignments and retains every partially overlapping PR", () => {
    const agents = [{ agent: "ui", task: "HON-109-interactions", branch: "app", paths: ["app/"], state: "active" }];
    const report = offlineQueue([second, first], { agents, overlap });
    expect(report.rows).toMatchObject([
      { number: 1, status: "UNKNOWN", shared: [{ with: 2, paths: 1 }], assignments: [{ agent: "ui" }] },
      { number: 2, status: "DEPENDENT", after: [1], evidence: { ci: "UNKNOWN" } },
    ]);
    expect(offlineQueue([second]).rows[0].status).toBe("DEPENDENT");
    expect(offlineQueue([{ ...first, draft: true }]).rows[0].status).toBe("DRAFT");
  });

  it("rejects stale, partial or inconsistent comparison results and flags Git conflicts", () => {
    const conflict = { ...overlap.pairs[0], merge: "conflict" };
    const report = offlineQueue([first, second], { overlap: { ...overlap, pairs: [conflict] } });
    expect(report.rows).toMatchObject([{ status: "HOLD", conflicts: [2] }, { status: "HOLD", conflicts: [1] }]);
    expect(() => offlineQueue([{ ...first, head: c }, second], { overlap })).toThrow(/stale/);
    for (const pairs of [[], [conflict, conflict], [{ ...conflict, pair: [1, 9] }]]) {
      expect(() => offlineQueue([first, second], { overlap: { ...overlap, pairs } })).toThrow();
    }
  });

  it("honours explicit whole-PR decisions only at the pinned revisions", () => {
    const alternate = { ...second, base: a, baseRef: "main" };
    const replacement = { number: 2, head: c };
    const plan = [{ number: 1, head: b, supersededBy: replacement }, { ...replacement, hold: "Await OPS" }];
    expect(offlineQueue([first, alternate], { plan }).rows).toMatchObject([
      { number: 2, status: "HOLD" }, { number: 1, status: "SUPERSEDED", supersededBy: 2 },
    ]);
    expect(() => offlineQueue([first, { ...alternate, head: a }], { plan })).toThrow(/stale/);
    expect(() => offlineQueue([first, second], { plan: [{ number: 1, head: b, after: [replacement] }] })).toThrow(/Circular/);
    expect(() => offlineQueue([first, first])).toThrow(/distinct/);
    expect(() => offlineQueue([{ ...first, head: b.slice(0, 10) }])).toThrow(/Invalid/);
  });

  it("treats HTML and old evidence as data, even inside imported snapshots", () => {
    const value = { ...first, title: "<script>alert('bad')</script>", evidence: { ci: "GREEN" } };
    const report = offlineQueue([value]);
    expect(report.rows[0].evidence.ci).toBe("UNKNOWN");
    const html = board(report);
    expect(html).not.toContain("<script");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("default-src");
    expect(html).toContain("have not been checked");
  });

  it("uses the existing GitHub reader and retains both paths of a rename", () => {
    const row = liveQueue([1], {}, github()).rows[0];
    expect(row).toMatchObject({ status: "OPS_REVIEW", evidence: { ci: "GREEN", review: "COMPLETE_CLEAN" },
      files: ["scripts/a.mjs", "scripts/b.mjs"] });
    expect(liveQueue([1], {}, github({ currentFinding: true })).rows[0].status).toBe("ACTION");
    expect(liveQueue([1], {}, github({ draft: true })).rows[0].status).toBe("DRAFT");
  });

  it("cannot promote missing checks, partial collections, stale reviews or unavailable evidence", () => {
    const cases = [
      { total: 30 }, { checks: [] }, { checks: runs.slice(0, -1) }, { unavailable: true }, { reviewer: 55 },
      { priorReview: true }, { checks: runs.map(row => ({ ...row, conclusion: "skipped" })) },
      { checks: runs.map(row => ({ ...row, head_sha: a })) }, { checks: runs.map(row => ({ ...row, status: "in_progress" })) },
    ];
    for (const options of cases) expect(liveQueue([1], {}, github(options)).rows[0].status).not.toBe("OPS_REVIEW");
    const checks = runs.map(row => ({ ...row, conclusion: "failure" }));
    expect(liveQueue([1], {}, github({ checks })).rows[0].status).toBe("ACTION");
  }, 15_000);

  it("binds the latest production workflow to the PR identity, base branch and head, independently of head checks", () => {
    const read = (apply: unknown[] | null) => liveQueue([1], {}, github({ apply })).rows[0];
    expect(read([applyRun]).evidence.apply).toEqual({ run: 77, state: "success" });
    const pr = applyRun.pull_requests[0];
    for (const bad of [null, [], [{ ...applyRun, event: "push" }], [{ ...applyRun, path: "other.yml" }],
      [{ ...applyRun, pull_requests: [] }], [{ ...applyRun, pull_requests: [{ ...pr, number: 2 }] }],
      [{ ...applyRun, pull_requests: [{ ...pr, head: { sha: c, ref: "topic" } }] }],
      [{ ...applyRun, pull_requests: [{ ...pr, base: { sha: a, ref: "other" } }] }]]) {
      expect(read(bad).status).toBe("UNKNOWN");
    }
    const newer = { ...applyRun, id: 78, run_number: 31, conclusion: "failure" };
    expect(read([applyRun, newer]).status).toBe("ACTION");
    expect(read([{ ...newer, status: "in_progress" }, applyRun]).status).toBe("RUNNING");
  });

  it("allows a skipped records preflight only for docs while requiring the browser aggregator", () => {
    const checks = runs.map(row => row.name.startsWith("records") ? { ...row, conclusion: "skipped" } : row);
    expect(liveQueue([1], {}, github({ checks })).rows[0].status).toBe("UNKNOWN");
    const docs = checks.filter(row => !row.name.startsWith("typecheck"));
    expect(liveQueue([1], {}, github({ docs: true, checks: docs })).rows[0].status).toBe("OPS_REVIEW");
    expect(liveQueue([1], {}, github({ docs: true, checks: docs.slice(0, -1) })).rows[0].status).toBe("UNKNOWN");
  });

  it("stops when a live branch moves or the file list is incomplete", () => {
    expect(() => liveQueue([1], {}, github({ move: true }))).toThrow(/moved/);
    expect(() => liveQueue([1], {}, github({ count: 2 }))).toThrow(/Incomplete/);
    expect(() => liveQueue([1, 1], {}, github())).toThrow(/distinct/);
  });
});
