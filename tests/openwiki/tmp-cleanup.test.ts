import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { cleanupTmp, createFixture, isolateGitConfig, makeTmp, restoreGitConfig, write } from "./helpers";

beforeAll(isolateGitConfig);
afterAll(restoreGitConfig);
afterEach(cleanupTmp);

describe("fixture git leaves no background process behind", () => {
  it("a fixture commit launches no automatic maintenance or gc", () => {
    const fx = createFixture();
    write(fx.work, "lib/traced.ts", "export const traced = 1;\n");
    spawnSync("git", ["add", "-A"], { cwd: fx.work });
    const traced = spawnSync("git", ["commit", "--quiet", "-m", "traced"], {
      cwd: fx.work,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_TRACE: "1",
        GIT_AUTHOR_NAME: "Fixture Author",
        GIT_AUTHOR_EMAIL: "fixture@example.com",
        GIT_COMMITTER_NAME: "Fixture Author",
        GIT_COMMITTER_EMAIL: "fixture@example.com",
      },
    });
    expect(traced.status, traced.stderr).toBe(0);
    expect(traced.stderr).toMatch(/trace: built-in: git commit/u);
    expect(traced.stderr).not.toMatch(/maintenance run|gc --auto/u);
  });
});

const LOCK_HOLDER = `
const fs = require("fs"), p = require("path");
const lock = p.join(process.argv[1], "maintenance.lock");
const end = Date.now() + Number(process.argv[2]);
const spin = (ms) => { const t = Date.now() + ms; while (Date.now() < t); };
process.stdout.write("ready\\n");
while (Date.now() < end) {
  try { fs.writeFileSync(lock, "x"); } catch {}
  spin(5);
  try { fs.unlinkSync(lock); } catch {}
  spin(1);
}
`;

describe("cleanupTmp outlasts a short-lived lock holder", () => {
  it("50 removals under a lingering .git/objects writer: none fails, none is left behind", async () => {
    const failures: string[] = [];
    for (let i = 0; i < 50; i++) {
      const root = makeTmp("cleanup-race");
      const objects = path.join(root, "work", ".git", "objects");
      for (let d = 0; d < 64; d++) {
        const sub = path.join(objects, d.toString(16).padStart(2, "0"));
        mkdirSync(sub, { recursive: true });
        writeFileSync(path.join(sub, "object"), "x");
      }
      const holder = spawn(process.execPath, ["-e", LOCK_HOLDER, objects, "100"], { stdio: ["ignore", "pipe", "ignore"] });
      const exited = new Promise((resolve) => holder.once("exit", resolve));
      await new Promise((resolve) => holder.stdout!.once("data", resolve));
      try {
        cleanupTmp();
      } catch (e) {
        failures.push((e as NodeJS.ErrnoException).code ?? String(e));
      }
      await exited;
      if (existsSync(root)) {
        failures.push(`left behind: ${root}`);
        rmSync(root, { recursive: true, force: true });
      }
    }
    expect(failures).toEqual([]);
  }, 60_000);
});

describe("the isolated git config outlives per-test cleanup", () => {
  it("a test that creates a fixture and is cleaned up after", () => {
    const fx = createFixture();
    expect(existsSync(fx.work)).toBe(true);
  });

  it("the NEXT test still sees the config, and a commit still launches no maintenance", () => {
    const global = process.env.GIT_CONFIG_GLOBAL;
    expect(global, "GIT_CONFIG_GLOBAL is not set").toBeTruthy();
    expect(existsSync(global!), `${global} was deleted by an earlier test's cleanup`).toBe(true);

    const fx = createFixture();
    write(fx.work, "lib/after-cleanup.ts", "export const after = 1;\n");
    spawnSync("git", ["add", "-A"], { cwd: fx.work });
    const traced = spawnSync("git", ["commit", "--quiet", "-m", "after cleanup"], {
      cwd: fx.work,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_TRACE: "1",
        GIT_AUTHOR_NAME: "Fixture Author",
        GIT_AUTHOR_EMAIL: "fixture@example.com",
        GIT_COMMITTER_NAME: "Fixture Author",
        GIT_COMMITTER_EMAIL: "fixture@example.com",
      },
    });
    expect(traced.status, traced.stderr).toBe(0);
    expect(traced.stderr).toMatch(/trace: built-in: git commit/u);
    expect(traced.stderr).not.toMatch(/maintenance run|gc --auto/u);
  });
});
