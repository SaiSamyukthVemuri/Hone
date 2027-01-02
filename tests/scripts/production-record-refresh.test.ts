import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
// @ts-expect-error plain .mjs utility without type declarations
import * as refresh from "../../scripts/production-record/refresh.mjs";
import { mergeChanges } from "../../scripts/production-record/deployed.mjs";
import { makeTmpDir } from "@/tests/helpers/tmp-dir";

// Automated production record refresh (Sam, 2026-12-13).
//
// Part 1 drives scripts/production-record/refresh.mjs against throwaway git
// repositories shaped like production: squash merges by GitHub, in-PR and late
// receipts, record-only merges. Part 2 runs the workflow's two credentialed
// bash steps, exactly as written in the YAML, against a local mock of the
// GitHub API and a local bare remote, so the publish path (create, update,
// close, a lost lease) is exercised without GitHub.
//
// The generator's real-history check, writing a refresh at past main commits
// and running the full canonical guard on it, is in the PR description: it
// needs production's whole history and takes minutes, so it is not a unit test.

const ROOT = path.resolve(__dirname, "../..");
const require = createRequire(import.meta.url);
const yaml = require("js-yaml") as { load: (s: string) => unknown };

const HOUR = 3600;

/** A minimal child environment: no inherited git config, no inherited credentials. */
const cleanEnv = (home: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({
  NODE_ENV: "test",
  PATH: process.env.PATH ?? "",
  HOME: home,
  GIT_CONFIG_NOSYSTEM: "1",
  ...extra,
});
const T0 = 1_797_000_000; // 2026-12-11, roughly

type Commit = { sha: string; pr: number };

/** A throwaway production repository. Times are explicit so lag is deterministic. */
function makeRepo() {
  const dir = makeTmpDir("record-refresh-");
  let clock = T0;
  const run = (args: string[], env: Record<string, string> = {}) =>
    execFileSync("git", args, {
      cwd: dir,
      encoding: "utf8",
      env: cleanEnv(dir, env),
    }).trim();
  run(["init", "-q", "-b", "main"]);
  run(["config", "user.name", "dev"]);
  run(["config", "user.email", "dev@example.com"]);
  const write = (files: Record<string, string | null>) => {
    for (const [f, content] of Object.entries(files)) {
      const p = path.join(dir, f);
      if (content === null) {
        rmSync(p, { force: true });
      } else {
        mkdirSync(path.dirname(p), { recursive: true });
        writeFileSync(p, content);
      }
    }
  };
  /** A GitHub squash merge of PR `pr`, `hours` after the previous commit. */
  const squash = (
    pr: number,
    files: Record<string, string | null>,
    opts: { hours?: number; receipt?: false | Record<string, unknown>; committer?: string; subject?: string } = {},
  ): Commit => {
    clock += (opts.hours ?? 1) * HOUR;
    const receipt =
      opts.receipt === false
        ? {}
        : opts.receipt || !Object.keys(files).every((f) => f.startsWith("docs/production/"))
          ? {
              [`docs/production/pending-releases/${pr}.json`]: JSON.stringify({
                pr,
                runtime: Object.keys(files).some((f) => f.startsWith("app/") || f.startsWith("lib/")),
                migrations: Object.keys(files).filter((f) => f.startsWith("supabase/migrations/")),
                release_receipt: `01-ops/${pr}-release-receipt.json`,
                ...(opts.receipt || {}),
              }),
            }
          : {};
    write({ ...files, ...receipt });
    run(["add", "-A"]);
    const [name, email] = (opts.committer ?? "GitHub <noreply@github.com>").match(/^(.*) <(.*)>$/)!.slice(1);
    run(["commit", "-q", "--allow-empty", "-m", opts.subject ?? `feat: change ${pr} (#${pr})`], {
      GIT_COMMITTER_NAME: name,
      GIT_COMMITTER_EMAIL: email,
      GIT_COMMITTER_DATE: `@${clock} +0000`,
      GIT_AUTHOR_DATE: `@${clock} +0000`,
    });
    return { sha: run(["rev-parse", "HEAD"]), pr };
  };
  const record = (head: Commit, pin: Commit, refresh_no = 10) =>
    [
      "# Current state",
      "",
      "| Field | Value |",
      "|---|---|",
      `| **Reconciliation date** | 2026-12-10 batched record refresh #${refresh_no}. Earlier batch. |`,
      "| **Production branch** | `main` |",
      `| **Current Git branch HEAD at this sync** | **\`${head.sha}\` (#${head.pr}).** |`,
      `| **Last runtime-bearing application HEAD at this sync** | **\`${pin.sha}\` (#${pin.pr}).** Earlier narrative. |`,
      "| **Current Vercel Production deployment evidence** | Earlier evidence. |",
      "",
      "## Runtime pins",
      "",
      `- At \`${pin.sha.slice(0, 9)}\` the runtime pin covers the earlier batch.`,
      "- Through `0000000aa` (the previous runtime pin), older text.",
      "",
    ].join("\n");
  const changelog = "# Changelog\n\n| PR | Receipt | State | Title | Evidence |\n|---|---|---|---|---|\n| **#100** | `01-ops/100-release-receipt.json` | Squash-merged | Base | `aaaaaaaaa`. |\n";
  // The baseline: #100 ships, record-only #101 records it.
  const base = squash(100, { "app/a.ts": "a\n" }, { receipt: false });
  const rec = squash(101, { "docs/production/current-state.md": record(base, base), "docs/production/release-changelog.md": changelog, "docs/production/pending-releases/README.md": "receipts\n" });
  const g = refresh.makeGit(dir);
  return { dir, run, write, squash, record, base, rec, g, now: () => clock };
}

const covered = (n: number, from = 200, hours = 1) => (r: ReturnType<typeof makeRepo>) =>
  Array.from({ length: n }, (_, i) => r.squash(from + i, { [`lib/f${from + i}.ts`]: `${i}\n` }, { hours }));

describe("A7 bounds are the guard's, and the due point sits below them", () => {
  it("the restated hard bounds equal the guard's exported constants", () => {
    const guard = readFileSync(path.join(ROOT, "tests/docs/canonical-production-facts.test.ts"), "utf8");
    const merges = Number(guard.match(/export const MAX_COVERED_MERGES = (\d+);/)?.[1]);
    const lag = guard.match(/export const MAX_COVERED_LAG_SECONDS = ([\d\s*]+);/)?.[1];
    expect(refresh.MAX_COVERED_MERGES).toBe(merges);
    expect(refresh.MAX_COVERED_LAG_SECONDS).toBe(lag!.split("*").reduce((a, b) => a * Number(b), 1));
    expect(refresh.DUE_COVERED_MERGES).toBe(6);
    expect(refresh.DUE_LAG_SECONDS).toBe(48 * HOUR);
    expect(refresh.DUE_COVERED_MERGES).toBeLessThan(refresh.MAX_COVERED_MERGES);
    expect(refresh.DUE_LAG_SECONDS).toBeLessThan(refresh.MAX_COVERED_LAG_SECONDS);
  });
});

describe("plan: when a refresh is due", () => {
  it("5 covered merges are not due, 6 are", () => {
    const r = makeRepo();
    covered(5)(r);
    let p = refresh.plan(r.g, { now: r.now(), ref: "HEAD" });
    expect([p.covered, p.due, p.blocked]).toEqual([5, false, null]);
    covered(1, 300)(r);
    p = refresh.plan(r.g, { now: r.now(), ref: "HEAD" });
    expect([p.covered, p.due]).toEqual([6, true]);
    expect(p.reason).toMatch(/6 receipt-covered merges .*due at 6, hard bound 8/);
  });

  it("47h of wall-clock lag is not due, 48h is, with no new merge (a quiet weekend)", () => {
    const r = makeRepo();
    const [first] = covered(2)(r);
    const t = Number(r.run(["log", "-1", "--format=%ct", first.sha]));
    expect(refresh.plan(r.g, { now: t + 47 * HOUR, ref: "HEAD" }).due).toBe(false);
    const p = refresh.plan(r.g, { now: t + 48 * HOUR, ref: "HEAD" });
    expect(p.due).toBe(true);
    expect(p.reason).toMatch(/waited 48h/);
  });

  it("record-only merges are not counted, so the refresh's own merge never makes another one due", () => {
    const r = makeRepo();
    covered(5)(r);
    for (let i = 0; i < 4; i++) r.squash(400 + i, { "docs/production/notes.md": `${i}\n` });
    const p = refresh.plan(r.g, { now: r.now(), ref: "HEAD" });
    expect(p.covered).toBe(5);
    expect(p.batch.filter((c: { recordOnly: boolean }) => c.recordOnly).map((c: { pr: number }) => c.pr)).toEqual([101, 400, 401, 402, 403]);
    expect(p.due).toBe(false);
  });

  it("nothing after the recorded HEAD but the record itself: not due", () => {
    const r = makeRepo();
    const p = refresh.plan(r.g, { now: r.now() + 100 * HOUR, ref: "HEAD" });
    expect([p.covered, p.due]).toEqual([0, false]);
  });
});

describe("plan: what a deterministic refresh refuses to paper over", () => {
  it("a merge with no receipt blocks (main's own guard is already red on it)", () => {
    const r = makeRepo();
    covered(2)(r);
    r.squash(500, { "lib/x.ts": "x\n" }, { receipt: false });
    const p = refresh.plan(r.g, { now: r.now(), ref: "HEAD" });
    expect(p.blocked).toMatch(/#500\) has no receipt/);
    expect(p.due).toBe(false);
  });

  it("a direct push not made by GitHub blocks", () => {
    const r = makeRepo();
    r.squash(501, { "lib/x.ts": "x\n" }, { committer: "dev <dev@example.com>" });
    expect(refresh.plan(r.g, { now: r.now(), ref: "HEAD" }).blocked).toMatch(/not a GitHub pull-request merge or squash merge/);
  });

  it("records GitHub merge commits and recomputes all canonical ancestry claims", () => {
    const r = makeRepo();
    r.run(["tag", "b9e0003f", r.base.sha]);
    r.run(["checkout", "-q", "-b", "side"]);
    r.squash(702, { "lib/side.ts": "s\n" });
    r.run(["checkout", "-q", "main"]);
    r.squash(703, { "lib/main.ts": "m\n" });
    r.run(["merge", "-q", "--no-ff", "side", "-m", "Merge pull request #702 from x/side", "-m", "Fix receipts"], {
      GIT_COMMITTER_NAME: "GitHub",
      GIT_COMMITTER_EMAIL: "noreply@github.com",
    });
    const sha = r.run(["rev-parse", "HEAD"]);
    const p = refresh.plan(r.g, { now: r.now(), ref: "HEAD" });
    expect(p.blocked).toBeNull();
    expect(p.covered).toBe(2);
    expect(p.batch.at(-1)).toMatchObject({ sha, pr: 702, runtime: true, title: "Fix receipts" });
    const out = refresh.renderRecord({
      currentState: r.record(r.base, r.base) + "- Verified the full merge ancestry back to `b9e0003f` (0 merges).\n",
      capabilityRegister: "**0** production merges landed between `b9e0003f` and the recorded production branch head.\n",
      changelog: "Every first-parent merge commit from `b9e0003f` through `aaaaaaa` (**#632–#631**, plus **#631**, whose number sits below that floor).\n",
      p,
      statuses: {},
      now: r.now(),
    });
    expect(out.currentState).toContain("(1 merges)");
    expect(out.capabilityRegister).toContain("**1** production merges landed");
    expect(out.changelog).toContain("through `" + sha.slice(0, 9) + "` (**#632–#702**");
    expect(out.changelog).toContain("| **#702** | `01-ops/702-release-receipt.json` | Merge commit | Fix receipts |");
    expect(out.changelog).toContain("| **#703** | `01-ops/703-release-receipt.json` | Squash-merged |");
  });

  it("records a merge commit GitHub made under a custom title, and blocks the same title from anyone else", () => {
    const merged = (committer: Record<string, string>) => {
      const r = makeRepo();
      r.run(["tag", "b9e0003f", r.base.sha]);
      r.run(["checkout", "-q", "-b", "side"]);
      r.squash(704, { "lib/side.ts": "s\n" });
      r.run(["checkout", "-q", "main"]);
      r.run(["merge", "-q", "--no-ff", "side", "-m", "Record the policy (#704)", "-m", "A sentence that is not the title."], committer);
      return refresh.plan(r.g, { now: r.now(), ref: "HEAD" });
    };
    const p = merged({ GIT_COMMITTER_NAME: "GitHub", GIT_COMMITTER_EMAIL: "noreply@github.com" });
    expect(p.blocked).toBeNull();
    expect(p.batch.at(-1)).toMatchObject({ pr: 704, isMerge: true, title: "Record the policy" });
    expect(merged({ GIT_COMMITTER_NAME: "dev", GIT_COMMITTER_EMAIL: "dev@example.com" }).blocked).toMatch(/not a GitHub pull-request merge or squash merge/);
  });

  it("refuses a local merge without a pull-request subject", () => {
    const r = makeRepo();
    r.run(["checkout", "-q", "-b", "side"]);
    r.squash(502, { "lib/side.ts": "s\n" });
    r.run(["checkout", "-q", "main"]);
    r.run(["merge", "-q", "--no-ff", "side", "-m", "Merge local changes"]);
    expect(refresh.plan(r.g, { now: r.now(), ref: "HEAD" }).blocked).toMatch(/GitHub pull-request merge or squash merge/);
  });

  it("a receipt for another PR blocks", () => {
    const r = makeRepo();
    r.squash(503, { "lib/x.ts": "x\n" }, { receipt: { pr: 999, release_receipt: "01-ops/999-release-receipt.json" } });
    // The file is 503.json but says 999.
    expect(refresh.plan(r.g, { now: r.now(), ref: "HEAD" }).blocked).toMatch(/merges #503 but its receipt is for #999/);
  });

  it("a late receipt naming the exact merge SHA covers a merge that landed without one", () => {
    const r = makeRepo();
    const bare = r.squash(504, { "lib/x.ts": "x\n" }, { receipt: false });
    r.squash(505, {
      "docs/production/pending-releases/504.json": JSON.stringify({ pr: 504, merge: bare.sha, runtime: true, migrations: [], release_receipt: "01-ops/504-release-receipt.json" }),
    });
    const p = refresh.plan(r.g, { now: r.now(), ref: "HEAD" });
    expect(p.blocked).toBeNull();
    const c = p.batch.find((x: { pr: number }) => x.pr === 504);
    expect([c.covered, c.receipt]).toEqual([true, "docs/production/pending-releases/504.json"]);
  });

  // Codex P2 4906324224: once the record moves past a merge, the guard's A5 range
  // no longer reaches it, so a receipt that misstates the merge must be refused here.
  it("a test-only merge whose receipt says runtime:true blocks, and nothing is pinned to it", () => {
    const r = makeRepo();
    covered(5)(r);
    r.squash(506, { "tests/unit/x.test.ts": "t\n" }, { receipt: { runtime: true } });
    const p = refresh.plan(r.g, { now: r.now(), ref: "HEAD" });
    expect(p.blocked).toMatch(/#506\)'s receipt says runtime:true, but its diff is runtime:false/);
    expect([p.due, p.batch]).toEqual([false, []]);
    expect(refresh.chooseAction(r.g, p, { pr: null, now: r.now() }).action).toBe("blocked");
  });

  it("a runtime merge whose receipt says runtime:false blocks, so the pin is never left behind", () => {
    const r = makeRepo();
    r.squash(507, { "lib/x.ts": "x\n" }, { receipt: { runtime: false } });
    expect(refresh.plan(r.g, { now: r.now(), ref: "HEAD" }).blocked).toMatch(/#507\)'s receipt says runtime:false, but its diff is runtime:true/);
  });

  it("a receipt whose migrations differ from the merge's blocks", () => {
    const r = makeRepo();
    r.squash(508, { "lib/x.ts": "x\n", "supabase/migrations/0200_a.sql": "select 1;\n" }, { receipt: { migrations: [] } });
    expect(refresh.plan(r.g, { now: r.now(), ref: "HEAD" }).blocked).toMatch(/#508\)'s receipt declares migrations \[\], but it changes \["supabase\/migrations\/0200_a.sql"\]/);
  });

  it("a receipt with no boolean runtime or no migrations list blocks", () => {
    const r = makeRepo();
    r.squash(509, { "lib/x.ts": "x\n" }, { receipt: { runtime: "yes" } });
    expect(refresh.plan(r.g, { now: r.now(), ref: "HEAD" }).blocked).toMatch(/does not say runtime true or false/);
    const s = makeRepo();
    s.squash(510, { "lib/x.ts": "x\n" }, { receipt: { migrations: "none" } });
    expect(refresh.plan(s.g, { now: s.now(), ref: "HEAD" }).blocked).toMatch(/does not list its migrations/);
  });

  it("two late receipts naming one merge block, as the guard refuses them", () => {
    const r = makeRepo();
    const bare = r.squash(511, { "lib/x.ts": "x\n" }, { receipt: false });
    const late = { pr: 511, merge: bare.sha, runtime: true, migrations: [], release_receipt: "01-ops/511-release-receipt.json" };
    r.squash(512, {
      "docs/production/pending-releases/511.json": JSON.stringify(late),
      "docs/production/pending-releases/511-again.json": JSON.stringify(late),
    });
    expect(refresh.plan(r.g, { now: r.now(), ref: "HEAD" }).blocked).toMatch(/#511\) is named by 2 late receipts/);
  });

  it("an in-PR receipt that names another merge blocks", () => {
    const r = makeRepo();
    r.squash(513, { "lib/x.ts": "x\n" }, { receipt: { merge: "0".repeat(40) } });
    expect(refresh.plan(r.g, { now: r.now(), ref: "HEAD" }).blocked).toMatch(/#513\): .* names a different merge/);
  });

  it("the runtime decision is the guard's own: a production build script ships, an operator script does not", () => {
    expect(mergeChanges(["scripts/check-production-env-gates.mjs"]).runtime).toBe(true);
    expect(mergeChanges(["scripts/ci-plan.mjs", "tests/a.test.ts", "e2e/a.spec.ts", ".github/workflows/ci.yml", "docs/a.md"]).runtime).toBe(false);
    expect(mergeChanges(["components/a.tsx"]).runtime).toBe(true);
  });

  it("trims paths for the docs check without hiding runtime changes", () => {
    expect(mergeChanges([" docs/production/migration-state.json ", " README.md "]).runtime).toBe(false);
    expect(mergeChanges([" docs/production/migration-state.json ", "lib/x.ts"]).runtime).toBe(true);
  });
});

/** Render the plan into the repository and land it as GitHub would squash it. */
function landRefresh(r: ReturnType<typeof makeRepo>, p: ReturnType<typeof refresh.plan>, pr = 900, statuses: Record<string, unknown> = {}) {
  const out = refresh.renderRecord({
    currentState: readFileSync(path.join(r.dir, refresh.CURRENT_STATE), "utf8"),
    changelog: readFileSync(path.join(r.dir, refresh.CHANGELOG), "utf8"),
    p,
    statuses,
    now: r.now(),
  });
  const files: Record<string, string | null> = { [refresh.CURRENT_STATE]: out.currentState, [refresh.CHANGELOG]: out.changelog };
  for (const d of out.deletes) files[d] = null;
  r.squash(pr, files, { hours: 0.1 });
  return out;
}

describe("render: the refresh matches the repository's conventions", () => {
  it("escapes backslashes before pipes in a changelog cell, so a title cannot break the table row", () => {
    expect(refresh.cell("a\\|b  c|d\\")).toBe("a\\\\\\|b c\\|d\\\\");
    expect(refresh.cell("x|y").split(/(?<!\\)\|/)).toHaveLength(1);
  });

  it("titles the PR exactly as the hand-made refresh PRs were, and says how it merges", () => {
    const r = makeRepo();
    const a = r.squash(200, { "lib/a.ts": "1\n" });
    r.squash(201, { ".github/x.yml": "1\n" });
    const p = refresh.plan(r.g, { now: r.now(), ref: "HEAD" });
    const out = refresh.renderRecord({
      currentState: readFileSync(path.join(r.dir, refresh.CURRENT_STATE), "utf8"),
      changelog: readFileSync(path.join(r.dir, refresh.CHANGELOG), "utf8"),
      p,
      statuses: { [a.sha]: { state: "success" } },
      now: r.now(),
    });
    const m = refresh.renderMessages(p, out, { reason: "6 covered merges" }, {});
    expect(m.title).toBe("docs(production): batched record refresh #101 through #201");
    expect(m.title).toMatch(/^docs\(production\): batched record refresh #\d+ through #\d+$/);
    expect(m.commit.split("\n")[0]).toBe(m.title);
    expect(m.body).toContain("## Merge");
    expect(m.body).toContain("`@codex review`");
  });

  it("moves the recorded HEAD to the tip, the pin to the newest runtime merge, and A1b's bullet with it", () => {
    const r = makeRepo();
    const ships = r.squash(200, { "lib/a.ts": "1\n" });
    const ci = r.squash(201, { ".github/x.yml": "1\n" });
    const p = refresh.plan(r.g, { now: r.now(), ref: "HEAD" });
    const out = refresh.renderRecord({
      currentState: readFileSync(path.join(r.dir, refresh.CURRENT_STATE), "utf8"),
      changelog: readFileSync(path.join(r.dir, refresh.CHANGELOG), "utf8"),
      p,
      statuses: { [ships.sha]: { state: "success" }, [ci.sha]: { state: "failure" } },
      now: r.now(),
    });
    const rec = refresh.readRecord(out.currentState);
    expect([rec.recorded, rec.pinned, rec.refreshNo]).toEqual([ci.sha, ships.sha, 11]);
    expect(out.currentState).toContain(`- At \`${ships.sha.slice(0, 9)}\` the runtime pin adds #200 (change 200) (automated record refresh #11).`);
    expect(out.currentState).toContain(`- Through \`${r.base.sha.slice(0, 9)}\` (the previous runtime pin), the runtime pin covers the earlier batch.`);
    // Every "At `<sha>`" names the new pin (rule A1b).
    const at = [...out.currentState.matchAll(/\bAt\s+`([0-9a-f]{7,40})`/g)].map((m) => m[1]);
    expect(at.every((s) => ships.sha.startsWith(s))).toBe(true);
    expect(out.currentState).toMatch(/Two receipt-covered merges and record-only #101 follow #100\. One changes the application\./);
    expect(out.currentState).toContain("#201 does not change the application.");
    // Changelog rows, oldest first; record-only gets `none`; a failed status is noted, not hidden.
    const rows = out.changelog.split("\n").filter((l: string) => l.startsWith("| **#") && !l.includes("#100"));
    expect(rows).toEqual([
      `| **#101** | none | Squash-merged | Change 101 | \`${p.batch[0].short}\`. No GitHub Vercel status was found when the record was refreshed. |`,
      `| **#200** | \`01-ops/200-release-receipt.json\` | Squash-merged | Change 200 | \`${ships.sha.slice(0, 9)}\`. GitHub Vercel status success. |`,
      `| **#201** | \`01-ops/201-release-receipt.json\` | Squash-merged | Change 201 | \`${ci.sha.slice(0, 9)}\`. GitHub Vercel status failure when the record was refreshed; not confirmed deployed. |`,
    ]);
    expect(out.deletes).toEqual(["docs/production/pending-releases/200.json", "docs/production/pending-releases/201.json"]);
  });

  it("leaves the pin, its row and its bullet alone when no merge in the batch ships", () => {
    const r = makeRepo();
    r.squash(200, { ".github/x.yml": "1\n" });
    r.squash(201, { "tests/x.test.ts": "1\n" });
    const before = readFileSync(path.join(r.dir, refresh.CURRENT_STATE), "utf8");
    const out = landRefresh(r, refresh.plan(r.g, { now: r.now(), ref: "HEAD" }));
    const pinRow = (t: string) => t.split("\n").find((l) => l.includes("Last runtime-bearing"));
    expect(pinRow(out.currentState)).toBe(pinRow(before));
    expect(out.currentState).toMatch(/None changes the application\./);
    expect(out.currentState).toContain(`- At \`${r.base.sha.slice(0, 9)}\` the runtime pin covers the earlier batch.`);
  });

  it("names a migration a merge carries, and claims nothing about its apply", () => {
    const r = makeRepo();
    r.squash(200, { "lib/a.ts": "1\n", "supabase/migrations/0500_x.sql": "select 1;\n" });
    const out = landRefresh(r, refresh.plan(r.g, { now: r.now(), ref: "HEAD" }));
    expect(out.currentState).toContain("#200 (change 200; carries migration `0500_x`)");
    expect(out.currentState).toContain("Migration apply state is recorded only in the migration ledger.");
    expect(out.currentState).not.toMatch(/\bapplied\b/);
  });

  it("deletes the batch's receipts only, and keeps a late receipt for a merge outside the batch", () => {
    const r = makeRepo();
    r.write({ "docs/production/pending-releases/1048.json": JSON.stringify({ pr: 1048, merge: "a".repeat(40), runtime: false, migrations: [], release_receipt: "01-ops/1048-release-receipt.json" }) });
    covered(3)(r);
    const out = landRefresh(r, refresh.plan(r.g, { now: r.now(), ref: "HEAD" }));
    expect(out.deletes).toEqual([200, 201, 202].map((n) => `docs/production/pending-releases/${n}.json`));
    expect(existsSync(path.join(r.dir, "docs/production/pending-releases/1048.json"))).toBe(true);
  });

  it("is idempotent: after the refresh merges, nothing is due and the next plan starts from it", () => {
    const r = makeRepo();
    covered(6)(r);
    const p = refresh.plan(r.g, { now: r.now(), ref: "HEAD" });
    expect(p.due).toBe(true);
    landRefresh(r, p);
    const next = refresh.plan(r.g, { now: r.now(), ref: "HEAD" });
    expect([next.covered, next.due, next.blocked, next.record.refreshNo]).toEqual([0, false, null, 11]);
    expect(next.record.recorded).toBe(p.tip);
    // Rendering the same plan twice gives the same bytes.
    const again = () =>
      refresh.renderRecord({ currentState: r.record(r.base, r.base), changelog: "# C\n", p, statuses: {}, now: 1 }).currentState;
    expect(again()).toBe(again());
  });

  it("refuses a pin bullet in a shape it does not rewrite, rather than leaving A1b red", () => {
    const r = makeRepo();
    r.squash(200, { "lib/a.ts": "1\n" });
    const p = refresh.plan(r.g, { now: r.now(), ref: "HEAD" });
    const odd = readFileSync(path.join(r.dir, refresh.CURRENT_STATE), "utf8").replace("- At `", "Today. At `");
    expect(() => refresh.renderRecord({ currentState: odd, changelog: "", p, statuses: {}, now: r.now() })).toThrow(/does not rewrite/);
  });
});

describe("chooseAction: one refresh PR, regenerated only when it must be", () => {
  /** A refresh branch generated at the current tip, as the workflow would push it. */
  function refreshBranch(r: ReturnType<typeof makeRepo>) {
    const p = refresh.plan(r.g, { now: r.now(), ref: "HEAD" });
    r.run(["checkout", "-q", "-b", "auto"]);
    landRefresh(r, p, 900);
    const head = r.run(["rev-parse", "HEAD"]);
    r.run(["checkout", "-q", "main"]);
    return { head, p };
  }
  const facts = (r: ReturnType<typeof makeRepo>, p: ReturnType<typeof refresh.plan>, head: string | null) => ({
    pr: refresh.openPrFacts(r.g, p, head ? { number: 7, head } : null),
    now: r.now(),
  });

  it("none when nothing is due and no PR is open; create when due", () => {
    const r = makeRepo();
    covered(2)(r);
    let p = refresh.plan(r.g, { now: r.now(), ref: "HEAD" });
    expect(refresh.chooseAction(r.g, p, facts(r, p, null)).action).toBe("none");
    covered(4, 300)(r);
    p = refresh.plan(r.g, { now: r.now(), ref: "HEAD" });
    expect(refresh.chooseAction(r.g, p, facts(r, p, null)).action).toBe("create");
  });

  it("a stale but valid PR is left alone when merging it would leave main not due (no CI churn)", () => {
    const r = makeRepo();
    covered(6)(r);
    const { head } = refreshBranch(r);
    covered(2, 300)(r); // two more merges land while the PR waits
    const p = refresh.plan(r.g, { now: r.now(), ref: "HEAD" });
    expect(p.covered).toBe(8);
    const d = refresh.chooseAction(r.g, p, facts(r, p, head));
    expect(d.action).toBe("none");
    expect(d.reason).toMatch(/still covers what is due/);
  });

  it("the stale PR is regenerated once merging it would leave main due again (concurrent merges)", () => {
    const r = makeRepo();
    covered(6)(r);
    const { head } = refreshBranch(r);
    covered(6, 300)(r);
    const p = refresh.plan(r.g, { now: r.now(), ref: "HEAD" });
    const d = refresh.chooseAction(r.g, p, facts(r, p, head));
    expect(d.action).toBe("update");
    expect(d.reason).toMatch(/even after the open refresh PR merges, 6 receipt-covered/);
  });

  it("a PR that no longer merges cleanly is regenerated", () => {
    const r = makeRepo();
    covered(6)(r);
    const { head } = refreshBranch(r);
    // A person edits the changelog's last line on main: the PR now conflicts.
    const cl = readFileSync(path.join(r.dir, refresh.CHANGELOG), "utf8");
    r.squash(600, { [refresh.CHANGELOG]: cl + "| **#600** | none | Squash-merged | Hand edit | `x`. |\n" });
    const p = refresh.plan(r.g, { now: r.now(), ref: "HEAD" });
    expect(refresh.chooseAction(r.g, p, facts(r, p, head))).toMatchObject({ action: "update", reason: expect.stringMatching(/no longer merges cleanly/) });
  });

  it("a manual refresh supersedes the PR: closed when nothing is due, replaced when a new batch is", () => {
    const r = makeRepo();
    covered(6)(r);
    const { head, p: atBranch } = refreshBranch(r);
    landRefresh(r, atBranch, 950); // someone merged their own refresh of the same batch
    let p = refresh.plan(r.g, { now: r.now(), ref: "HEAD" });
    expect(refresh.chooseAction(r.g, p, facts(r, p, head))).toMatchObject({ action: "close" });
    covered(6, 300)(r);
    p = refresh.plan(r.g, { now: r.now(), ref: "HEAD" });
    expect(refresh.chooseAction(r.g, p, facts(r, p, head))).toMatchObject({ action: "update" });
  });

  it("the refresh PR's own merge closes nothing and opens nothing (no recursion)", () => {
    const r = makeRepo();
    covered(6)(r);
    const { head, p: atBranch } = refreshBranch(r);
    landRefresh(r, atBranch, 900);
    const p = refresh.plan(r.g, { now: r.now(), ref: "HEAD" });
    expect(p.due).toBe(false);
    // GitHub closes a merged PR itself; were it still listed open, the workflow would close it.
    expect(refresh.chooseAction(r.g, p, facts(r, p, null)).action).toBe("none");
    expect(refresh.chooseAction(r.g, p, facts(r, p, head)).action).toBe("close");
  });

  it("an unreadable record on the branch is treated as superseded and replaced", () => {
    const r = makeRepo();
    covered(6)(r);
    r.run(["checkout", "-q", "-b", "broken"]);
    r.squash(901, { [refresh.CURRENT_STATE]: "garbage\n" });
    const head = r.run(["rev-parse", "HEAD"]);
    r.run(["checkout", "-q", "main"]);
    const p = refresh.plan(r.g, { now: r.now(), ref: "HEAD" });
    expect(refresh.chooseAction(r.g, p, facts(r, p, head)).action).toBe("update");
  });

  it("a blocked plan is reported, never acted on", () => {
    const r = makeRepo();
    r.squash(500, { "lib/x.ts": "x\n" }, { receipt: false });
    const p = refresh.plan(r.g, { now: r.now(), ref: "HEAD" });
    expect(refresh.chooseAction(r.g, p, facts(r, p, null)).action).toBe("blocked");
  });
});

describe("waitForStatuses: a young pending deploy defers one run, never past the hard bound", () => {
  const now = T0 + 100 * HOUR;
  const iso = (t: number) => new Date(t * 1000).toISOString();
  const p = (n: number, lag = 0) => ({ covered: n, lagSeconds: lag, batch: [{ sha: "s1", pr: 1 }] });
  it("defers on a pending status younger than an hour", () => {
    expect(refresh.waitForStatuses(p(6), { s1: { state: "pending", updated_at: iso(now - 600) } }, now)).toMatch(/still deploying #1/);
  });
  it("does not defer on an old pending status, a success or a failure", () => {
    expect(refresh.waitForStatuses(p(6), { s1: { state: "pending", updated_at: iso(now - 2 * HOUR) } }, now)).toBeNull();
    expect(refresh.waitForStatuses(p(6), { s1: { state: "success", updated_at: iso(now) } }, now)).toBeNull();
    expect(refresh.waitForStatuses(p(6), { s1: { state: "failure", updated_at: iso(now) } }, now)).toBeNull();
  });
  it("does not defer one merge from the hard bound, or within 6h of 72h", () => {
    const young = { s1: { state: "pending", updated_at: iso(now) } };
    expect(refresh.waitForStatuses(p(7), young, now)).toBeNull();
    expect(refresh.waitForStatuses(p(6, 66 * HOUR), young, now)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Part 2: the workflow's credentialed steps, against a mock GitHub
// ---------------------------------------------------------------------------

type Step = { name: string; env?: Record<string, string>; run?: string };
const WORKFLOW = yaml.load(readFileSync(path.join(ROOT, ".github/workflows/production-record-refresh.yml"), "utf8")) as {
  jobs: { refresh: { env: Record<string, string>; steps: Step[] } };
};
const stepRun = (name: string) => WORKFLOW.jobs.refresh.steps.find((s) => s.name === name)!.run!;

type Seen = { method: string; url: string; body: string; auth: string };
type MockState = { seen: Seen[]; pulls: { number: number; head: string }[]; branchHead: string | null; statuses: Record<string, unknown[]> };

function startMock(state: MockState): Promise<{ server: Server; url: string }> {
  const body = (req: IncomingMessage) => new Promise<string>((res) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => res(b)); });
  const server = createServer(async (req, res) => {
    const b = await body(req);
    const url = req.url ?? "";
    state.seen.push({ method: req.method ?? "", url, body: b, auth: String(req.headers.authorization ?? "") });
    const json = (code: number, v: unknown) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(v)); };
    if (req.method === "GET" && url === "/repos/o/r/installation") return json(200, { id: 42 });
    if (req.method === "POST" && url === "/app/installations/42/access_tokens") return json(201, { token: "ghs_mock" });
    if (req.method === "GET" && url.startsWith("/repos/o/r/pulls?")) return json(200, state.pulls.map((p) => ({ number: p.number, head: { sha: p.head } })));
    if (req.method === "GET" && url.startsWith("/repos/o/r/git/matching-refs/heads/")) {
      return json(200, state.branchHead ? [{ ref: "refs/heads/automation/production-record-refresh", object: { sha: state.branchHead } }] : []);
    }
    const st = url.match(/^\/repos\/o\/r\/commits\/([0-9a-f]+)\/statuses/);
    if (req.method === "GET" && st) return json(200, state.statuses[st[1]] ?? []);
    if (req.method === "POST" && url === "/repos/o/r/pulls") return json(201, { number: 77, html_url: "https://example.test/pull/77" });
    if (req.method === "PATCH" && /^\/repos\/o\/r\/pulls\/\d+$/.test(url)) return json(200, {});
    json(404, { message: "not mocked" });
  });
  return new Promise((res) => server.listen(0, "127.0.0.1", () => {
    const a = server.address() as { port: number };
    res({ server, url: `http://127.0.0.1:${a.port}` });
  }));
}

function bash(script: string, cwd: string, env: Record<string, string>): Promise<{ code: number; out: string }> {
  return new Promise((res) => {
    const child = spawn("bash", ["-e", "-c", script], { cwd, env: cleanEnv(cwd, env) });
    let out = "";
    child.stdout.on("data", (d: Buffer) => (out += d));
    child.stderr.on("data", (d: Buffer) => (out += d));
    child.on("close", (code: number | null) => res({ code: code ?? 1, out }));
  });
}

describe("workflow steps against a mock GitHub API", () => {
  let key = "";
  let work = "";
  beforeAll(() => {
    work = makeTmpDir("record-refresh-wf-");
    execFileSync("openssl", ["genrsa", "-out", path.join(work, "key.pem"), "2048"], { stdio: "ignore" });
    key = readFileSync(path.join(work, "key.pem"), "utf8");
  });
  afterAll(() => rmSync(work, { recursive: true, force: true }));

  /** A clone of a bare origin, with plan.json for a two-merge batch and a local commit to publish. */
  function setup(name: string) {
    const r = makeRepo();
    const [a, b] = covered(2)(r);
    const bare = path.join(work, `${name}.git`);
    execFileSync("git", ["clone", "-q", "--bare", r.dir, bare]);
    const clone = path.join(work, name);
    execFileSync("git", ["clone", "-q", bare, clone]);
    const temp = path.join(work, `${name}-tmp`);
    const out = path.join(temp, "record-refresh");
    mkdirSync(out, { recursive: true });
    writeFileSync(path.join(out, "plan.json"), JSON.stringify(refresh.plan(r.g, { now: r.now(), ref: "HEAD" })));
    const git = (...args: string[]) => execFileSync("git", args, { cwd: clone, encoding: "utf8", env: cleanEnv(work) }).trim();
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "refresh");
    const env = (extra: Record<string, string> = {}) => ({
      RUNNER_TEMP: temp,
      GITHUB_OUTPUT: path.join(temp, "output"),
      REPO: "o/r",
      REFRESH_BRANCH: WORKFLOW.jobs.refresh.env.REFRESH_BRANCH,
      RECORD_REFRESH_APP_ID: "123",
      RECORD_REFRESH_APP_KEY: key,
      ...extra,
    });
    const remoteBranch = () => {
      try {
        return execFileSync("git", ["rev-parse", "refs/heads/automation/production-record-refresh"], { cwd: bare, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
      } catch {
        return null;
      }
    };
    return { clone, out, temp, env, a, b, git, bare, remoteBranch };
  }

  it("read: without the App configured it records that and asks GitHub nothing", async () => {
    const s = setup("unconfigured");
    const state: MockState = { seen: [], pulls: [], branchHead: null, statuses: {} };
    const { server, url } = await startMock(state);
    const r = await bash(stepRun("Read GitHub facts"), s.clone, s.env({ RECORD_REFRESH_APP_KEY: "", GITHUB_API_URL: url }));
    server.close();
    expect(r.code, r.out).toBe(0);
    expect(JSON.parse(readFileSync(path.join(s.out, "facts.json"), "utf8"))).toMatchObject({ configured: false, pr: null });
    expect(state.seen).toEqual([]);
  });

  it("read: mints a READ-only token, makes only GET calls with it, and collects Vercel statuses", async () => {
    const s = setup("read");
    const state: MockState = {
      seen: [],
      pulls: [],
      branchHead: null,
      statuses: { [s.a.sha]: [{ context: "Vercel", state: "success", updated_at: "2026-12-13T00:00:00Z" }, { context: "Vercel", state: "pending", updated_at: "2026-12-12T00:00:00Z" }] },
    };
    const { server, url } = await startMock(state);
    const r = await bash(stepRun("Read GitHub facts"), s.clone, s.env({ GITHUB_API_URL: url }));
    server.close();
    expect(r.code, r.out).toBe(0);
    const facts = JSON.parse(readFileSync(path.join(s.out, "facts.json"), "utf8"));
    expect(facts).toMatchObject({ configured: true, pr: null, branch_head: null });
    expect(facts.statuses).toEqual({ [s.a.sha]: { state: "success", updated_at: "2026-12-13T00:00:00Z" } });
    const mint = state.seen.find((x) => x.url.endsWith("/access_tokens"))!;
    expect(JSON.parse(mint.body)).toEqual({ repositories: ["r"], permissions: { contents: "read", pull_requests: "read", statuses: "read" } });
    expect(mint.auth).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
    expect(state.seen.filter((x) => x.auth === "Bearer ghs_mock").every((x) => x.method === "GET")).toBe(true);
    // The token reaches the log once, as the runner's mask command that hides it everywhere else.
    expect(r.out.split("\n").filter((l) => l.includes("ghs_mock"))).toEqual(["::add-mask::ghs_mock"]);
  });

  it("publish: creates the one PR from the fixed branch, with a WRITE token scoped to contents and pull requests", async () => {
    const s = setup("create");
    writeFileSync(path.join(s.out, "facts.json"), JSON.stringify({ configured: true, pr: null, branch_head: null, statuses: {} }));
    writeFileSync(path.join(s.out, "action.json"), JSON.stringify({ action: "create", reason: "due" }));
    writeFileSync(path.join(s.out, "pr-title.txt"), "docs(production): automated record refresh 11\n");
    writeFileSync(path.join(s.out, "pr-body.md"), "body\n");
    const state: MockState = { seen: [], pulls: [], branchHead: null, statuses: {} };
    const { server, url } = await startMock(state);
    const r = await bash(stepRun("Publish"), s.clone, s.env({ GITHUB_API_URL: url, ACTION: "create" }));
    server.close();
    expect(r.code, r.out).toBe(0);
    expect(s.remoteBranch()).toBe(s.git("rev-parse", "HEAD"));
    const mint = state.seen.find((x) => x.url.endsWith("/access_tokens"))!;
    expect(JSON.parse(mint.body).permissions).toEqual({ contents: "write", pull_requests: "write" });
    const writes = state.seen.filter((x) => x.method !== "GET" && !x.url.endsWith("/access_tokens"));
    expect(writes.map((w) => `${w.method} ${w.url}`)).toEqual(["POST /repos/o/r/pulls"]);
    expect(JSON.parse(writes[0].body)).toMatchObject({ head: "automation/production-record-refresh", base: "main" });
  });

  it("publish: updates the open PR in place, force-pushing on the lease it read", async () => {
    const s = setup("update");
    s.git("push", "-q", "origin", "HEAD~1:refs/heads/automation/production-record-refresh");
    const before = s.remoteBranch();
    writeFileSync(path.join(s.out, "facts.json"), JSON.stringify({ configured: true, pr: { number: 7, head: before }, branch_head: before, statuses: {} }));
    writeFileSync(path.join(s.out, "action.json"), JSON.stringify({ action: "update", reason: "stale" }));
    writeFileSync(path.join(s.out, "pr-title.txt"), "t\n");
    writeFileSync(path.join(s.out, "pr-body.md"), "b\n");
    const state: MockState = { seen: [], pulls: [{ number: 7, head: before! }], branchHead: before, statuses: {} };
    const { server, url } = await startMock(state);
    const r = await bash(stepRun("Publish"), s.clone, s.env({ GITHUB_API_URL: url, ACTION: "update" }));
    server.close();
    expect(r.code, r.out).toBe(0);
    expect(s.remoteBranch()).toBe(s.git("rev-parse", "HEAD"));
    expect(state.seen.filter((x) => x.method === "PATCH").map((x) => x.url)).toEqual(["/repos/o/r/pulls/7"]);
    expect(state.seen.some((x) => x.method === "POST" && x.url === "/repos/o/r/pulls")).toBe(false);
  });

  it("publish: a branch moved since the read (a concurrent writer) fails the run and touches no PR; the next run recovers", async () => {
    const s = setup("lease");
    s.git("push", "-q", "origin", "HEAD~1:refs/heads/automation/production-record-refresh");
    const seen = s.remoteBranch();
    // Someone else force-pushes after the read step saw `seen`.
    s.git("push", "-q", "-f", "origin", "HEAD~2:refs/heads/automation/production-record-refresh");
    const moved = s.remoteBranch();
    writeFileSync(path.join(s.out, "facts.json"), JSON.stringify({ configured: true, pr: { number: 7, head: seen }, branch_head: seen, statuses: {} }));
    writeFileSync(path.join(s.out, "action.json"), JSON.stringify({ action: "update", reason: "stale" }));
    writeFileSync(path.join(s.out, "pr-title.txt"), "t\n");
    writeFileSync(path.join(s.out, "pr-body.md"), "b\n");
    const state: MockState = { seen: [], pulls: [{ number: 7, head: moved! }], branchHead: moved, statuses: {} };
    const { server, url } = await startMock(state);
    const r = await bash(stepRun("Publish"), s.clone, s.env({ GITHUB_API_URL: url, ACTION: "update" }));
    expect(r.code).not.toBe(0);
    expect(s.remoteBranch()).toBe(moved);
    expect(state.seen.filter((x) => x.method === "PATCH" || (x.method === "POST" && x.url === "/repos/o/r/pulls"))).toEqual([]);
    // Recovery: the next run reads the new head and publishes.
    writeFileSync(path.join(s.out, "facts.json"), JSON.stringify({ configured: true, pr: { number: 7, head: moved }, branch_head: moved, statuses: {} }));
    const again = await bash(stepRun("Publish"), s.clone, s.env({ GITHUB_API_URL: url, ACTION: "update" }));
    server.close();
    expect(again.code, again.out).toBe(0);
    expect(s.remoteBranch()).toBe(s.git("rev-parse", "HEAD"));
  });

  it("publish: a create never overwrites a branch left by a closed PR it did not read", async () => {
    const s = setup("leftover");
    s.git("push", "-q", "origin", "HEAD~1:refs/heads/automation/production-record-refresh");
    const left = s.remoteBranch();
    writeFileSync(path.join(s.out, "facts.json"), JSON.stringify({ configured: true, pr: null, branch_head: null, statuses: {} }));
    writeFileSync(path.join(s.out, "action.json"), JSON.stringify({ action: "create", reason: "due" }));
    writeFileSync(path.join(s.out, "pr-title.txt"), "t\n");
    writeFileSync(path.join(s.out, "pr-body.md"), "b\n");
    const state: MockState = { seen: [], pulls: [], branchHead: left, statuses: {} };
    const { server, url } = await startMock(state);
    const r = await bash(stepRun("Publish"), s.clone, s.env({ GITHUB_API_URL: url, ACTION: "create" }));
    server.close();
    expect(r.code).not.toBe(0);
    expect(s.remoteBranch()).toBe(left);
  });

  it("publish: a PR number in the facts file that GitHub does not list as the open refresh PR is refused (no PATCH, no push)", async () => {
    const s = setup("tampered");
    writeFileSync(path.join(s.out, "facts.json"), JSON.stringify({ configured: true, pr: { number: 1234, head: "x" }, branch_head: null, statuses: {} }));
    writeFileSync(path.join(s.out, "action.json"), JSON.stringify({ action: "close", reason: "x" }));
    const state: MockState = { seen: [], pulls: [], branchHead: null, statuses: {} };
    const { server, url } = await startMock(state);
    for (const action of ["close", "update"]) {
      writeFileSync(path.join(s.out, "action.json"), JSON.stringify({ action, reason: "x" }));
      writeFileSync(path.join(s.out, "pr-title.txt"), "t\n");
      writeFileSync(path.join(s.out, "pr-body.md"), "b\n");
      const r = await bash(stepRun("Publish"), s.clone, s.env({ GITHUB_API_URL: url, ACTION: action }));
      expect(r.code, action).not.toBe(0);
      expect(r.out).toMatch(/was #1234 when read and is #none now/);
    }
    server.close();
    expect(state.seen.filter((x) => x.method === "PATCH" || (x.method === "POST" && x.url === "/repos/o/r/pulls"))).toEqual([]);
    expect(s.remoteBranch()).toBeNull();
  });

  it("publish: a commit that touches anything outside docs/production is never pushed", async () => {
    const s = setup("outside");
    writeFileSync(path.join(s.clone, "evil.ts"), "x\n");
    s.git("add", "evil.ts");
    s.git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "more");
    writeFileSync(path.join(s.out, "facts.json"), JSON.stringify({ configured: true, pr: null, branch_head: null, statuses: {} }));
    writeFileSync(path.join(s.out, "action.json"), JSON.stringify({ action: "create", reason: "due" }));
    writeFileSync(path.join(s.out, "pr-title.txt"), "t\n");
    writeFileSync(path.join(s.out, "pr-body.md"), "b\n");
    const state: MockState = { seen: [], pulls: [], branchHead: null, statuses: {} };
    const { server, url } = await startMock(state);
    const r = await bash(stepRun("Publish"), s.clone, s.env({ GITHUB_API_URL: url, ACTION: "create" }));
    server.close();
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("evil.ts");
    expect(s.remoteBranch()).toBeNull();
  });

  it("publish: close patches the PR closed and pushes nothing", async () => {
    const s = setup("close");
    writeFileSync(path.join(s.out, "facts.json"), JSON.stringify({ configured: true, pr: { number: 7, head: "x" }, branch_head: null, statuses: {} }));
    writeFileSync(path.join(s.out, "action.json"), JSON.stringify({ action: "close", reason: "main already records it" }));
    const state: MockState = { seen: [], pulls: [{ number: 7, head: "x" }], branchHead: null, statuses: {} };
    const { server, url } = await startMock(state);
    const r = await bash(stepRun("Publish"), s.clone, s.env({ GITHUB_API_URL: url, ACTION: "close" }));
    server.close();
    expect(r.code, r.out).toBe(0);
    const patch = state.seen.filter((x) => x.method === "PATCH");
    expect(patch.map((x) => x.url)).toEqual(["/repos/o/r/pulls/7"]);
    expect(JSON.parse(patch[0].body)).toMatchObject({ state: "closed" });
    expect(s.remoteBranch()).toBeNull();
  });
});
