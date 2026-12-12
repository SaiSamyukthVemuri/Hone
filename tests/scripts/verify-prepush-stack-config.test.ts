import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

// verify:prepush refuses a branch that edits the tracked stack config (supabase/config.toml or the guarded ports in
// e2e/helpers/local-env.ts) unless the run declares the change reviewed.
const SCRIPT = join(process.cwd(), "scripts/verify-prepush.mjs");
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

function repoWithMain(): string {
  const dir = mkdtempSync(join(tmpdir(), "prepush-"));
  dirs.push(dir);
  const g = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
  g("init", "-q", "-b", "main");
  g("config", "user.email", "t@example.invalid");
  g("config", "user.name", "t");
  mkdirSync(join(dir, "supabase"));
  writeFileSync(join(dir, "supabase/config.toml"), "port = 54321\n");
  writeFileSync(join(dir, "app.ts"), "export const a = 1;\n");
  g("add", "-A");
  g("commit", "-qm", "base");
  g("update-ref", "refs/remotes/origin/main", "HEAD");
  return dir;
}

function commit(dir: string, file: string, body: string) {
  writeFileSync(join(dir, file), body);
  execFileSync("git", ["commit", "-qam", "change"], { cwd: dir, stdio: "pipe" });
}

const run = (dir: string, env: Record<string, string> = {}) =>
  spawnSync("node", [SCRIPT], { cwd: dir, encoding: "utf8", env: { ...process.env, ...env } }).stdout;

describe("verify:prepush stack config check", () => {
  it("passes a branch that leaves the stack config alone", () => {
    const dir = repoWithMain();
    commit(dir, "app.ts", "export const a = 2;\n");
    expect(run(dir)).toMatch(/✓\S* stack config is unchanged/);
  });

  it("fails a branch that edits supabase/config.toml", () => {
    const dir = repoWithMain();
    commit(dir, "supabase/config.toml", "port = 64321\n");
    const out = run(dir);
    expect(out).toMatch(/✗\S* stack config is unchanged/);
    expect(out).toContain("this branch changes supabase/config.toml");
  });

  it("accepts a reviewed config change", () => {
    const dir = repoWithMain();
    commit(dir, "supabase/config.toml", "port = 64321\n");
    expect(run(dir, { HONE_STACK_CONFIG_CHANGE: "reviewed" })).toMatch(/✓\S* stack config is unchanged/);
  });

  it("fails closed when origin/main cannot be resolved", () => {
    const dir = repoWithMain();
    execFileSync("git", ["update-ref", "-d", "refs/remotes/origin/main"], { cwd: dir, stdio: "pipe" });
    commit(dir, "supabase/config.toml", "port = 64321\n");
    const res = spawnSync("node", [SCRIPT], { cwd: dir, encoding: "utf8" });
    expect(res.stdout).toMatch(/✗\S* stack config is unchanged/);
    expect(res.stdout).toContain("cannot resolve origin/main");
    expect(res.status).not.toBe(0);
  });
});
