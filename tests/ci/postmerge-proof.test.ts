import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
// @ts-expect-error - .mjs utility ships without type declarations
import { browserShardTotal as untypedShardTotal, EXTENDED_SHARDS as untypedExtendedShards } from "../../scripts/browser-groups.mjs";
import { makeTmpDir } from "@/tests/helpers/tmp-dir";

// js-yaml ships no types; reached the way tests/ci/ci-config.test.ts reaches it.
const yaml = createRequire(path.resolve("package.json"))("js-yaml") as { load(src: string): unknown };

// HON-73 post-merge dedupe, SHADOW MODE. On a push to the production branch the
// `postmerge-proof` job asks, read-only, whether each heavy job this push could
// run already concluded `success` on the exact tree at the merged PR's head.
// It only LOGS the answer (job summary + artifact). Nothing needs it and every
// job still runs, so a week of records can price the skip before anything is
// skipped. These tests pin that it cannot skip, cannot write, holds its token
// in one step only, and proves nothing unless every link of the proof holds.

const ROOT = path.resolve(__dirname, "../..");
type Step = { name?: string; id?: string; uses?: string; run?: string; if?: string; with?: Record<string, unknown>; env?: Record<string, string>; "continue-on-error"?: boolean };
type Job = { name?: string; needs?: string | string[]; if?: string; permissions?: Record<string, string>; "timeout-minutes"?: number; steps: Step[] };
const CI_YML = readFileSync(path.join(ROOT, ".github/workflows/ci.yml"), "utf8");
const jobs = (yaml.load(CI_YML) as { jobs: Record<string, Job> }).jobs;
const proof = jobs["postmerge-proof"];
const proofStep = () => proof.steps.find((s) => s.id === "proof")!;

const REPO = "SaiSamyukthVemuri/Hone";
const BRANCH = "claude/build-hone-saas-hOex7";
// Real values: #1947, a full-matrix CI PR merged as a38bb1b1 on top of 755a1d64
// with the PR head's tree; every heavy job passed in run 47415188201.
const S = "a38bb1b1dfee0d2c4faf0328c5bfcb6f2f27c141";
const BEFORE = "755a1d64bf5442e0d0a9a2bdda2aa7455cf09554";
const H = "d963e2a63da045d8e2f0a0689a1753a2f9cc045b";
const TREE = "f20a0d9e7114e6834501934f8c99364b4254b8e6";
const RUN = 47415188201;

const browserShardTotal = untypedShardTotal as (o: { extended: boolean; specCount: number }) => number;
const EXTENDED_SHARDS = untypedExtendedShards as number;
// Every shard ci.yml can schedule, from the function that schedules them
// (scripts/browser-groups.mjs). A hand-written [1, 2, 3] missed the 4th targeted
// shard a selection past 75 specs gets (Codex P2 on #1967).
const TARGETED_MAX = Math.max(...Array.from({ length: 2001 }, (_, n) => browserShardTotal({ extended: false, specCount: n })));
const EXTENDED = Array.from({ length: EXTENDED_SHARDS }, (_, i) => `browser shard ${i + 1} (extended)`);
const TARGETED = Array.from({ length: TARGETED_MAX }, (_, i) => `browser shard ${i + 1} (targeted)`);
const LANES = [
  "db integration (local supabase)",
  "payment browser shard 1 (fake stripe)",
  "payment browser shard 2 (fake stripe)",
  "mobile completion e2e (chromium iphone-profile)",
  "google browser e2e (fake google)",
  "storage photos (not required)",
  "webkit time inputs (HON-62, not required)",
];
const NEVER = [
  "changed-path detection",
  "typecheck / lint / build / test / safety gates",
  "records pre-flight (ledger + receipt)",
  "canonical production record (docs-only)",
  "browser e2e (local stack)",
  "payment browser e2e (fake stripe)",
];

type Hit = { status?: number; body?: unknown; headers?: Record<string, string> } | "THROW";
type Fixtures = Record<string, Hit>;

function job(name: string, conclusion = "success", stepName = tested(), run_attempt = 1) {
  const steps = name === "changed-path detection" ? [{ name: "Checkout repository" }, { name: stepName }] : [];
  return { name, conclusion, run_attempt, started_at: "2026-12-04T20:10:00Z", completed_at: "2026-12-04T20:20:00Z", steps };
}

/** The #1947 world: a complete proof. Each test flips exactly one link. */
function world(): Fixtures {
  const tree = (entries: [string, string][]) => ({ body: { tree: entries.map(([p, sha]) => ({ path: p, type: "tree", sha })) } });
  return {
    [`/git/commits/${S}`]: { body: { tree: { sha: TREE }, parents: [{ sha: BEFORE }] } },
    [`/commits/${S}/pulls`]: {
      body: [{ number: 1947, merged_at: "2026-12-04T21:03:37Z", merge_commit_sha: S, base: { ref: BRANCH }, head: { sha: H, repo: { full_name: REPO } } }],
    },
    [`/git/commits/${H}`]: { body: { tree: { sha: TREE }, parents: [{ sha: BEFORE }] } },
    [`/git/trees/${TREE}`]: tree([[".github", "a1"], ["scripts", "b1"]]),
    ["/git/trees/a1"]: tree([["workflows", "wf1"]]),
    ["/git/trees/b1"]: tree([["ci", "sc1"]]),
    [`/compare/${BEFORE}...${H}`]: { body: { status: "ahead" } },
    [`/actions/runs?head_sha=${H}&event=pull_request&per_page=100`]: {
      body: {
        workflow_runs: [
          { id: RUN, run_attempt: 1, event: "pull_request", path: ".github/workflows/ci.yml", head_sha: H, status: "completed", created_at: "2026-12-04T20:06:35Z", head_repository: { full_name: REPO } },
        ],
      },
    },
    [`/actions/runs/${RUN}/jobs?filter=all&per_page=100`]: {
      body: { total_count: NEVER.length + EXTENDED.length + LANES.length, jobs: [...NEVER, ...EXTENDED, ...LANES].map((n) => job(n)) },
    },
  };
}

/** The step the PR run's changed-path detection job renders: what that run actually tested. */
const tested = (o: Partial<{ pr: string; base: string; base_sha: string; head: string; tree: string }> = {}) =>
  `PR tested merge pr=${o.pr ?? "1947"} base=${o.base ?? BRANCH} base_sha=${o.base_sha ?? "c".repeat(40)} head=${o.head ?? H} tree=${o.tree ?? TREE}`;

type Candidate = { job: string; proven: boolean; reason: string; pr_head_seconds: number | null };
type ProofRecord = {
  pr?: number | null;
  reason?: string;
  tree?: { push: string | null; head: string | null };
  inputs?: Record<string, { push: string | null; head: string | null }>;
  candidates: Candidate[];
  runs: { id: number; used: boolean }[];
  requests: { get: string; status: number; accepted: string | null }[];
};
type Result = { status: number | null; stderr: string; record: ProofRecord; outputs: Record<string, string>; summary: string; calls: { url: string; auth: string; method: string }[] };

function runProof(fx: Fixtures, env: Record<string, string> = {}): Result {
  const dir = makeTmpDir("hone-postmerge-proof-");
  try {
    const fxFile = path.join(dir, "fixtures.json");
    const callFile = path.join(dir, "calls.jsonl");
    writeFileSync(fxFile, JSON.stringify(fx));
    writeFileSync(callFile, "");
    const stub = path.join(dir, "stub.mjs");
    // A fake fetch: serves the fixture for the request path, records the call,
    // and refuses any non-GET outright.
    writeFileSync(stub, `
import { readFileSync, appendFileSync } from "node:fs";
const fx = JSON.parse(readFileSync(${JSON.stringify(fxFile)}, "utf8"));
globalThis.fetch = async (url, init = {}) => {
  const method = (init.method || "GET").toUpperCase();
  const auth = (init.headers && (init.headers.authorization || init.headers.Authorization)) || "";
  appendFileSync(${JSON.stringify(callFile)}, JSON.stringify({ url: String(url), auth, method }) + "\\n");
  if (method !== "GET") throw new Error("non-GET " + method);
  const u = new URL(url);
  const key = u.pathname.replace(/^\\/repos\\/[^/]+\\/[^/]+/, "") + u.search;
  const hit = fx[key];
  if (hit === "THROW") throw new Error("network down");
  if (!hit) return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
  return new Response(JSON.stringify(hit.body ?? null), { status: hit.status ?? 200, headers: hit.headers ?? {} });
};
`);
    const out = path.join(dir, "out.txt");
    const summary = path.join(dir, "summary.md");
    writeFileSync(out, "");
    writeFileSync(summary, "");
    const r = spawnSync("bash", ["-e", "-c", proofStep().run!], {
      cwd: dir,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH ?? "",
        HOME: process.env.HOME ?? dir,
        NODE_OPTIONS: `--import=${pathToFileURL(stub).href}`,
        GITHUB_OUTPUT: out,
        GITHUB_STEP_SUMMARY: summary,
        PROOF_READ_TOKEN: "test-token",
        PROOF_REPO: REPO,
        PROOF_SHA: S,
        PROOF_BEFORE: BEFORE,
        PROOF_REF: BRANCH,
        PROOF_API: "https://api.github.test",
        PROOF_OUT: "postmerge-proof.json",
        PROOF_EXTENDED_SHARDS: String(EXTENDED_SHARDS),
        PROOF_TARGETED_SHARD_MAX: String(TARGETED_MAX),
        ...env,
      } as Record<string, string> as NodeJS.ProcessEnv,
    });
    const outputs: Record<string, string> = {};
    for (const line of readFileSync(out, "utf8").split("\n")) {
      const i = line.indexOf("=");
      if (i > 0) outputs[line.slice(0, i)] = line.slice(i + 1);
    }
    let record: ProofRecord = { candidates: [], runs: [], requests: [] };
    try {
      record = JSON.parse(readFileSync(path.join(dir, "postmerge-proof.json"), "utf8"));
    } catch {
      record = { candidates: [], runs: [], requests: [] };
    }
    const calls = readFileSync(callFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    return { status: r.status, stderr: r.stderr, record, outputs, summary: readFileSync(summary, "utf8"), calls };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const proven = (r: Result) => JSON.parse(r.outputs.proven_jobs ?? "null") as string[] | null;

describe("HON-73 post-merge proof job: shape (shadow mode)", () => {
  it("exists, runs only on a non-docs push, and has a finite timeout", () => {
    expect(proof, "postmerge-proof job").toBeDefined();
    expect(proof.name).toBe("post-merge proof (shadow, skips nothing)");
    expect(proof.needs).toBe("changes");
    expect(proof.if).toBe("${{ github.event_name == 'push' && needs.changes.result == 'success' && needs.changes.outputs.docs_only != 'true' }}");
    expect(proof["timeout-minutes"]).toBe(5);
  });

  it("holds exactly three READ scopes, job-level, and nothing else", () => {
    expect(proof.permissions).toEqual({ contents: "read", actions: "read", "pull-requests": "read" });
  });

  it("SHADOW: no job needs it and no job condition reads it, so it cannot skip anything", () => {
    for (const [name, def] of Object.entries(jobs)) {
      const needs = ([] as string[]).concat(def.needs ?? []);
      expect(needs, `${name} must not need postmerge-proof`).not.toContain("postmerge-proof");
      if (name === "postmerge-proof") continue;
      expect(JSON.stringify(def), `${name} must not read the proof`).not.toMatch(/postmerge-proof|proven_jobs|proof_head/);
    }
    expect(jobs["browser-e2e"].needs).toEqual(["changes", "browser-e2e-shard", "canonical-record"]);
  });

  it("checks out nothing and runs no repository code; its only action is the pinned artifact upload", () => {
    const uses = proof.steps.filter((s) => s.uses).map((s) => s.uses);
    expect(uses).toEqual(["actions/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a"]);
    const run = proofStep().run!;
    expect(run).not.toMatch(/\bscripts\/[\w./-]+\.(mjs|cjs|js|ts|sh)\b|\bnpm |\bnpx |\bbash |\.sh\b|\bgit (clone|fetch|checkout|pull)\b|actions\/checkout/);
    expect(run.trimStart().startsWith("node --input-type=module <<'PROOF_JS'")).toBe(true);
  });

  it("is read-only by construction: no HTTP method other than fetch's default GET is ever named", () => {
    const run = proofStep().run!;
    expect(run).not.toMatch(/\bmethod\b/i);
    expect(run).not.toMatch(/\b(POST|PUT|PATCH|DELETE)\b/);
  });

  it("receives the token in exactly one env entry of exactly one step", () => {
    expect(proofStep().env?.PROOF_READ_TOKEN).toBe("${{ github.token }}");
    const others = proof.steps.filter((s) => s.id !== "proof");
    expect(JSON.stringify(others)).not.toMatch(/token/i);
    expect(proofStep()["continue-on-error"]).toBe(true);
  });

  it("keeps its record: summary always, artifact uploaded even when the proof step fails", () => {
    const up = proof.steps.find((s) => s.uses?.startsWith("actions/upload-artifact@"))!;
    expect(up.if).toBe("always()");
    expect(up.with).toMatchObject({ name: "postmerge-proof", path: "postmerge-proof.json", "retention-days": 30, "if-no-files-found": "warn" });
  });
});

describe("HON-73 post-merge proof: every PR run states what it tested", () => {
  const steps = (jobs.changes.steps ?? []) as Step[];
  it("the changed-path detection job records the merge it tested, on pull requests only", () => {
    const rec = steps.find((s) => s.id === "tested")!;
    expect(rec.if).toBe("${{ github.event_name == 'pull_request' }}");
    expect(rec.run).toContain("git rev-parse HEAD^1");
    expect(rec.run).toContain("git rev-parse HEAD^2");
    expect(rec.run).toContain("git rev-parse 'HEAD^{tree}'");
    const shown = steps.find((s) => (s.name ?? "").startsWith("PR tested merge "))!;
    expect(shown.name).toBe(
      "PR tested merge pr=${{ github.event.pull_request.number }} base=${{ github.event.pull_request.base.ref }} base_sha=${{ steps.tested.outputs.base_sha }} head=${{ steps.tested.outputs.head }} tree=${{ steps.tested.outputs.tree }}",
    );
    expect(shown.if).toBe("${{ github.event_name == 'pull_request' }}");
    expect(shown.run).toBe("true");
    expect(steps.indexOf(rec)).toBeLessThan(steps.indexOf(shown));
  });
});

describe("HON-73 post-merge proof: behaviour", () => {
  it("a complete proof (the real #1947 merge) would skip every heavy job, and says so", () => {
    const r = runProof(world());
    expect(r.status).toBe(0);
    expect(r.outputs.decision).toBe("SHADOW_WOULD_SKIP");
    expect(r.outputs.proof_head).toBe(H);
    expect(proven(r)!.sort()).toEqual([...EXTENDED, ...TARGETED, ...LANES].sort());
    expect(r.record.pr).toBe(1947);
    expect(r.record.tree).toEqual({ push: TREE, head: TREE });
    expect(r.record.inputs).toEqual({ workflows: { push: "wf1", head: "wf1" }, scripts_ci: { push: "sc1", head: "sc1" } });
    expect(r.summary).toMatch(/every job still runs/i);
    expect(r.summary).toContain(`proven at PR head ${H.slice(0, 12)}`);
    for (const n of NEVER) expect(r.summary).toContain(n);
    const lane = r.record.candidates.find((c) => c.job === "db integration (local supabase)");
    expect(lane!.pr_head_seconds).toBe(600);
  });

  it("never names a guard job as a candidate", () => {
    const r = runProof(world());
    const names = r.record.candidates.map((c) => c.job);
    for (const n of NEVER) expect(names).not.toContain(n);
  });

  it("a green payment check cannot prove a missing shard", () => {
    const fx = world();
    const listed = [job("changed-path detection"), job("payment browser e2e (fake stripe)"), job("payment browser shard 1 (fake stripe)")];
    fx[`/actions/runs/${RUN}/jobs?filter=all&per_page=100`] = { body: { total_count: listed.length, jobs: listed } };
    expect(proven(runProof(fx))).toEqual(["payment browser shard 1 (fake stripe)"]);
  });

  it("sends the token as a bearer header and only ever GETs", () => {
    const r = runProof(world());
    expect(r.calls.length).toBeGreaterThan(5);
    for (const c of r.calls) {
      expect(c.method).toBe("GET");
      expect(c.auth).toBe("Bearer test-token");
      expect(c.url.startsWith(`https://api.github.test/repos/${REPO}/`)).toBe(true);
    }
    expect(r.record.requests.every((q) => q.status === 200)).toBe(true);
  });

  const runAll = (fx: Fixtures, reason: RegExp, env: Record<string, string> = {}) => {
    const r = runProof(fx, env);
    expect(r.status, r.stderr).toBe(0);
    expect(r.outputs.decision).toBe("RUN_ALL");
    expect(proven(r)).toEqual([]);
    expect(r.record.reason).toMatch(reason);
    expect(r.summary).toMatch(/RUN_ALL/);
    return r;
  };

  it("RUN_ALL: the pushed tree differs from the PR head's (PR was not up to date)", () => {
    const fx = world();
    fx[`/git/commits/${H}`] = { body: { tree: { sha: "0".repeat(40) }, parents: [{ sha: BEFORE }] } };
    runAll(fx, /tree differs/);
  });

  it("RUN_ALL: a merge commit (two parents) or a parent that is not `before`", () => {
    const two = world();
    two[`/git/commits/${S}`] = { body: { tree: { sha: TREE }, parents: [{ sha: BEFORE }, { sha: H }] } };
    runAll(two, /not one commit on top of before/);
    const other = world();
    other[`/git/commits/${S}`] = { body: { tree: { sha: TREE }, parents: [{ sha: "1".repeat(40) }] } };
    runAll(other, /not one commit on top of before/);
  });

  it("RUN_ALL: an incomplete push payload (new branch, no before)", () => {
    runAll(world(), /push payload incomplete/, { PROOF_BEFORE: "not-a-sha" });
    runAll(world(), /push payload incomplete/, { PROOF_BEFORE: "" });
  });

  it("RUN_ALL: no PR, two PRs, an unmerged PR, or a PR merged as another commit", () => {
    const base = (world()[`/commits/${S}/pulls`] as { body: Record<string, unknown>[] }).body[0];
    for (const pulls of [[], [base, { ...base, number: 2000 }], [{ ...base, merged_at: null }], [{ ...base, merge_commit_sha: H }]]) {
      const fx = world();
      fx[`/commits/${S}/pulls`] = { body: pulls };
      runAll(fx, /exactly one PR merged as/);
    }
  });

  it("RUN_ALL: the PR targeted another branch, or came from a fork", () => {
    const base = (world()[`/commits/${S}/pulls`] as { body: Record<string, unknown>[] }).body[0];
    const other = world();
    other[`/commits/${S}/pulls`] = { body: [{ ...base, base: { ref: "feat/stack" } }] };
    runAll(other, /base is feat\/stack/);
    const fork = world();
    fork[`/commits/${S}/pulls`] = { body: [{ ...base, head: { sha: H, repo: { full_name: "someone/Hone" } } }] };
    runAll(fork, /head is not in/);
  });

  it("RUN_ALL: `before` is not an ancestor of the PR head, so the PR run may have tested another merge", () => {
    const fx = world();
    fx[`/compare/${BEFORE}...${H}`] = { body: { status: "diverged" } };
    runAll(fx, /not an ancestor .*diverged/);
  });

  it("RUN_ALL: any refused request, with the exact path, status and the permission GitHub asks for", () => {
    const fx = world();
    fx[`/actions/runs?head_sha=${H}&event=pull_request&per_page=100`] = {
      status: 403,
      body: { message: "Resource not accessible by integration" },
      headers: { "x-accepted-github-permissions": "actions=read" },
    };
    const r = runAll(fx, /GET \/actions\/runs\?head_sha=.* -> 403 \(accepted permissions: actions=read\)/);
    expect(r.record.requests.at(-1)).toEqual({ get: `/actions/runs?head_sha=${H}&event=pull_request&per_page=100`, status: 403, accepted: "actions=read" });
  });

  it("RUN_ALL, exit 0: a network failure never turns the push run red", () => {
    const fx = world();
    fx[`/compare/${BEFORE}...${H}`] = "THROW";
    runAll(fx, /GET \/compare\/.* -> -1/);
  });

  it("RUN_ALL: a run that does not say what it tested, or tested another PR, base, head or tree (Codex P2: two PRs can share a head)", () => {
    for (const stepName of [
      "Checkout repository",
      tested({ pr: "2000" }),
      tested({ base: "feat/stack" }),
      tested({ head: BEFORE }),
      tested({ tree: "0".repeat(40) }),
      tested({ base_sha: "not-a-sha" }),
    ]) {
      const fx = world();
      fx[`/actions/runs/${RUN}/jobs?filter=all&per_page=100`] = {
        body: { total_count: NEVER.length + EXTENDED.length + LANES.length, jobs: [...NEVER, ...EXTENDED, ...LANES].map((n) => job(n, "success", stepName)) },
      };
      const r = runAll(fx, /no PR run at the head is bound to PR #1947 into claude\/build-hone-saas-hOex7 on the pushed tree/);
      expect(r.record.runs[0].used).toBe(false);
    }
  });

  it("records the base the bound run tested", () => {
    const r = runProof(world());
    expect(r.record.runs[0]).toMatchObject({ id: RUN, used: true, tested_base: "c".repeat(40) });
  });

  it("ignores runs of another workflow, another event, another repository or still in progress", () => {
    const base = (world()[`/actions/runs?head_sha=${H}&event=pull_request&per_page=100`] as { body: { workflow_runs: Record<string, unknown>[] } }).body.workflow_runs[0];
    for (const flip of [{ path: ".github/workflows/nightly.yml" }, { event: "push" }, { head_repository: { full_name: "someone/Hone" } }, { status: "in_progress" }, { head_sha: BEFORE }]) {
      const fx = world();
      fx[`/actions/runs?head_sha=${H}&event=pull_request&per_page=100`] = { body: { workflow_runs: [{ ...base, ...flip }] } };
      runAll(fx, /no PR run at the head is bound/);
    }
  });

  it("a job skipped or failed at the head is not proven; one missing extended shard un-proves every targeted shard", () => {
    const fx = world();
    fx[`/actions/runs/${RUN}/jobs?filter=all&per_page=100`] = {
      body: {
        total_count: NEVER.length + EXTENDED.length + LANES.length,
        jobs: [...NEVER, ...EXTENDED, ...LANES].map((n) =>
          job(n, n === "browser shard 3 (extended)" ? "failure" : n === "google browser e2e (fake google)" ? "skipped" : "success")),
      },
    };
    const r = runProof(fx);
    expect(r.outputs.decision).toBe("SHADOW_WOULD_SKIP");
    const p = proven(r)!;
    expect(p).not.toContain("browser shard 3 (extended)");
    expect(p).not.toContain("google browser e2e (fake google)");
    for (const t of TARGETED) expect(p).not.toContain(t);
    expect(p).toContain("browser shard 1 (extended)");
    expect(p).toContain("db integration (local supabase)");
  });

  it("a partial rerun keeps the proof: the tested-merge line comes from attempt 1, the rerun shard's latest attempt passed (Codex P2)", () => {
    const fx = world();
    const first = [...NEVER, ...EXTENDED, ...LANES].map((n) => job(n, n === "browser shard 3 (extended)" ? "failure" : "success"));
    const rerun = [job("browser shard 3 (extended)", "success", tested(), 2), job("browser e2e (local stack)", "success", tested(), 2)];
    fx[`/actions/runs/${RUN}/jobs?filter=all&per_page=100`] = { body: { total_count: first.length + rerun.length, jobs: [...rerun, ...first] } };
    const r = runProof(fx);
    expect(r.outputs.decision).toBe("SHADOW_WOULD_SKIP");
    expect(proven(r)!.sort()).toEqual([...EXTENDED, ...TARGETED, ...LANES].sort());
    expect(r.record.runs[0]).toMatchObject({ used: true, tested_base: "c".repeat(40) });
  });

  it("RUN_ALL: a job that passed in attempt 1 but failed in a later attempt is not proven", () => {
    const fx = world();
    const first = [...NEVER, ...EXTENDED, ...LANES].map((n) => job(n));
    const later = [...EXTENDED, ...LANES].map((n) => job(n, "failure", tested(), 2));
    fx[`/actions/runs/${RUN}/jobs?filter=all&per_page=100`] = { body: { total_count: first.length + later.length, jobs: [...first, ...later] } };
    runAll(fx, /no heavy job passed at the PR head/);
    const one = world();
    const laterDb = [job("db integration (local supabase)", "failure", tested(), 2)];
    one[`/actions/runs/${RUN}/jobs?filter=all&per_page=100`] = { body: { total_count: first.length + 1, jobs: [...laterDb, ...first] } };
    const r = runProof(one);
    expect(proven(r)).not.toContain("db integration (local supabase)");
    expect(proven(r)).toContain("payment browser shard 2 (fake stripe)");
  });

  it("RUN_ALL: attempts that disagree on what was tested bind nothing", () => {
    const fx = world();
    const first = [...NEVER, ...EXTENDED, ...LANES].map((n) => job(n));
    const other = [job("changed-path detection", "success", tested({ tree: "0".repeat(40) }), 2)];
    fx[`/actions/runs/${RUN}/jobs?filter=all&per_page=100`] = { body: { total_count: first.length + 1, jobs: [...first, ...other] } };
    runAll(fx, /no PR run at the head is bound/);
  });

  it("a targeted shard at the head never proves a targeted shard on push (the selections may differ)", () => {
    const fx = world();
    fx[`/actions/runs/${RUN}/jobs?filter=all&per_page=100`] = { body: { total_count: 8, jobs: [...NEVER, ...TARGETED].map((n) => job(n)) } };
    runAll(fx, /no heavy job passed at the PR head/);
  });

  it("RUN_ALL: a run whose jobs do not fit one page", () => {
    const fx = world();
    fx[`/actions/runs/${RUN}/jobs?filter=all&per_page=100`] = { body: { total_count: 150, jobs: [job("db integration (local supabase)")] } };
    runAll(fx, /more jobs than one page/);
  });
});

describe("HON-73 post-merge proof: candidates are every shard ci.yml can schedule (Codex P2)", () => {
  const browserStep = () => ((jobs.changes.steps ?? []) as Step[]).find((s) => s.id === "browser")!;
  // Run the changed-path job's own "Select browser groups" step, unchanged but
  // for where it finds the module and the changed-file list.
  function shardOutputs(): Record<string, string> {
    const dir = makeTmpDir("hone-postmerge-shards-");
    try {
      writeFileSync(path.join(dir, "changed.txt"), "app/(app)/settings/waitlist/page.tsx\n");
      const out = path.join(dir, "out.txt");
      writeFileSync(out, "");
      const script = browserStep().run!.replace("./scripts/browser-groups.mjs", pathToFileURL(path.join(ROOT, "scripts/browser-groups.mjs")).href);
      const r = spawnSync("bash", ["-e", "-c", script], {
        cwd: dir,
        encoding: "utf8",
        env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? dir, GITHUB_OUTPUT: out } as Record<string, string> as NodeJS.ProcessEnv,
      });
      expect(r.status, r.stderr).toBe(0);
      const o: Record<string, string> = {};
      for (const line of readFileSync(out, "utf8").split("\n")) {
        const i = line.indexOf("=");
        if (i > 0) o[line.slice(0, i)] = line.slice(i + 1);
      }
      return o;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it("the candidates include the widest targeted shard a selection can be given", () => {
    // The #1563 4th targeted shard is gone with saturate-then-shard: targeted
    // never runs more shards than extended, and extended is now 3 at 2 workers.
    expect(TARGETED_MAX).toBe(EXTENDED_SHARDS);
    expect(TARGETED).toContain(`browser shard ${TARGETED_MAX} (targeted)`);
  });

  it("the changed-path job publishes the shard bounds from browser-groups.mjs, and the proof reads exactly those", () => {
    const o = shardOutputs();
    expect(o.browser_extended_shards).toBe(String(EXTENDED_SHARDS));
    expect(o.browser_targeted_shard_max).toBe(String(TARGETED_MAX));
    const outs = (jobs.changes as unknown as { outputs: Record<string, string> }).outputs;
    expect(outs.browser_extended_shards).toBe("${{ steps.browser.outputs.browser_extended_shards }}");
    expect(outs.browser_targeted_shard_max).toBe("${{ steps.browser.outputs.browser_targeted_shard_max }}");
    expect(proofStep().env?.PROOF_EXTENDED_SHARDS).toBe("${{ needs.changes.outputs.browser_extended_shards }}");
    expect(proofStep().env?.PROOF_TARGETED_SHARD_MAX).toBe("${{ needs.changes.outputs.browser_targeted_shard_max }}");
    // No hand-written shard list left in the proof.
    expect(proofStep().run!).not.toMatch(/\[\s*1\s*,\s*2\s*,\s*3/);
  });

  it("the shard matrix itself is the same function's output: no shard name can exist that is not a candidate", () => {
    for (let n = 0; n <= 2000; n++) {
      expect(browserShardTotal({ extended: false, specCount: n })).toBeLessThanOrEqual(TARGETED_MAX);
    }
    expect(browserShardTotal({ extended: true, specCount: 0 })).toBe(EXTENDED.length);
  });

  it("every schedulable targeted shard, the widest included, is a candidate in the record", () => {
    const r = runProof(world());
    const targeted = r.record.candidates.map((c) => c.job).filter((j) => j.endsWith("(targeted)"));
    expect(targeted).toEqual(TARGETED);
    expect(proven(r)).toContain(`browser shard ${TARGETED_MAX} (targeted)`);
  });

  it("RUN_ALL: missing or malformed shard bounds prove nothing", () => {
    const bads: Record<string, string>[] = [{ PROOF_TARGETED_SHARD_MAX: "" }, { PROOF_EXTENDED_SHARDS: "" }, { PROOF_TARGETED_SHARD_MAX: "x" }, { PROOF_EXTENDED_SHARDS: "0" }, { PROOF_TARGETED_SHARD_MAX: "999" }];
    for (const bad of bads) {
      const r = runProof(world(), bad);
      expect(r.status).toBe(0);
      expect(r.outputs.decision, JSON.stringify(bad)).toBe("RUN_ALL");
      expect(r.record.reason ?? "", JSON.stringify(bad)).toMatch(/shard count/);
    }
  });
});
