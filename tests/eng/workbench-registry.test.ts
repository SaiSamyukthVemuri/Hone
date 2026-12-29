import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync, spawnSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error - operator-only Node module
import { conflicts, inventory, scope, update } from "../../scripts/eng/workbench/registry.mjs";

const roots: string[] = [];
const plan = { agent: "agent-1", task: "HON-73-reuse", paths: ["lib/example/", "tests/example.test.ts"] };
const now = Date.parse("2026-01-01T00:00:00Z");

function temp() {
  const dir = mkdtempSync(join(tmpdir(), "hone-assignment-"));
  roots.push(dir);
  return { dir, branch: "topic", head: "a".repeat(40) };
}
afterEach(() => { for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe("Hone assignment registry", () => {
  it("keeps the branch, latest commit and assignment until explicitly finished", () => {
    const ctx = temp();
    expect(inventory(ctx)).toEqual([]);
    update(ctx, "claim", plan, { now });
    expect(inventory(ctx, now)).toMatchObject([{ ...plan, state: "active", branch: "topic", head: ctx.head }]);
    const later = now + 4 * 60 * 60 * 1000;
    expect(inventory(ctx, later)[0].state).toBe("stale");
    expect(inventory(ctx, now - 1)[0].state).toBe("clock-skew");
    expect(() => update({ ...ctx, branch: "elsewhere" }, "finish", plan)).toThrow(/matching/);
    update({ ...ctx, head: "b".repeat(40) }, "pulse", plan, { now: later });
    expect(inventory(ctx, later)[0]).toMatchObject({ state: "active", head: "b".repeat(40) });
    update(ctx, "finish", plan);
    expect(inventory(ctx)).toEqual([]);
  });

  it("catches identical tasks and directory intersections in either direction, including stale claims", () => {
    const ctx = temp();
    update(ctx, "claim", plan, { now });
    const others = inventory(ctx, now + 18_000_000);
    expect(conflicts({ task: "hon-73-reuse", paths: ["docs/"] }, others)[0]).toMatchObject({ sameTask: true, state: "stale" });
    expect(conflicts({ task: "t", paths: ["lib/example/file.ts", "tests/"] }, others)[0].shared).toHaveLength(2);
    expect(conflicts({ task: "t", paths: ["lib/examples/file.ts"] }, others)).toEqual([]);
    expect(conflicts(plan, [], [{ number: 19, files: ["lib/example/new.ts"] }])).toMatchObject([{ pr: 19 }]);
  });

  it("refuses accidental overlap without overwriting either agent", () => {
    const ctx = temp();
    const second = { ...plan, agent: "next" };
    update(ctx, "claim", plan);
    expect(update(ctx, "claim", second).changed).toBe(false);
    expect(update(ctx, "claim", second, { shared: true }).conflicts).toHaveLength(1);
    expect(() => update(ctx, "claim", plan, { shared: true })).toThrow(/in use/);
    expect(inventory(ctx)).toHaveLength(2);
  });

  it("rejects invalid paths and never overwrites corrupt or busy state", () => {
    for (const paths of [[], [""], ["."], ["a/../x"], ["a//b"], ["*.tsx"], ["/"], ["/tmp/foo"], [".git/index"], ["lib\nx"]]) {
      expect(() => scope(paths)).toThrow();
    }
    const { dir, ...rest } = temp();
    const file = join(dir, "assignments.json");
    writeFileSync(file, '{"version":2}');
    expect(() => update({ dir, ...rest }, "claim", plan)).toThrow(/Unreadable/);
    mkdirSync(join(dir, "writing"));
    expect(() => update({ dir, ...rest }, "claim", plan)).toThrow(/busy/);
    expect(readFileSync(file, "utf8")).toBe('{"version":2}');
  });

  it("shares claims across linked worktrees and leaves both working trees clean", () => {
    const cwd = temp().dir;
    const peer = join(temp().dir, "other");
    const env = { ...process.env };
    for (const key of ["HONE_ENG_REGISTRY", "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete env[key];
    const git = (...args: string[]) => execFileSync("git", args, { cwd, env, encoding: "utf8" });
    git("init", "-q", "-b", "primary");
    git("-c", "user.name=Synthetic", "-c", "user.email=test@example.invalid", "-c", "commit.gpgSign=false", "commit", "--allow-empty", "-qm", "base");
    git("worktree", "add", "-q", "-b", "other", peer);
    const call = (where: string, ...args: string[]) => spawnSync(process.execPath,
      [resolve("scripts/eng/workbench.mjs"), ...args, "--json"], { cwd: where, env, encoding: "utf8" });
    expect(call(cwd, "claim", "one", "HON-73-shard", "lib/").status).toBe(0);
    expect(call(peer, "check", "HON-73-other", "lib/a.ts").status).toBe(1);
    expect(call(peer, "finish", "one").status).toBe(2);
    expect(JSON.parse(call(peer, "agents").stdout)[0].branch).toBe("primary");
    expect(call(cwd, "finish", "one").status).toBe(0);
    expect(git("status", "--porcelain")).toBe("");
    expect(git("-C", peer, "status", "--porcelain")).toBe("");
  }, 20_000);
});
