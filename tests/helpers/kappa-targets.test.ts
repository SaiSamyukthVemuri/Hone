import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { makeTmpDir } from "./tmp-dir";
import { describe, expect, it } from "vitest";
import { assertKappaConfig, deploymentSchedules, verifyKappaTarget } from "./kappa-targets";

describe("isolated chart acceptance", () => {
  const raw = readFileSync("vercel.json", "utf8");
  const kappa = JSON.parse(raw);

  it("pins a full detached checkout before tests and fails on shallow or mismatched history", () => {
    const ci = readFileSync(".github/workflows/ci.yml", "utf8");
    const start = ci.indexOf("      - name: Pin the complete chart review history");
    expect(start).toBeGreaterThan(ci.indexOf("\n  validate:"));
    expect(start).toBeLessThan(ci.indexOf("      - name: Unit tests"));
    const step = ci.slice(start, ci.indexOf("\n      - name:", start + 1));
    expect(step).not.toContain("continue-on-error");
    const script = step.split("run: |\n")[1].trim();
    const dir = makeTmpDir("chart-ancestry-");
    try {
      const fixture = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
      fixture("init", "--quiet", "-b", "main");
      fixture("-c", "user.name=Review", "-c", "user.email=review@example.invalid", "commit", "-q", "--allow-empty", "-m", "baseline");
      fixture("update-ref", "refs/remotes/origin/main", "HEAD");
      fixture("checkout", "-q", "--detach");
      fixture("-c", "user.name=Review", "-c", "user.email=review@example.invalid", "commit", "-q", "--allow-empty", "-m", "fixture");
      const sha = fixture("rev-parse", "HEAD");
      const run = (name: string, commit = sha) => spawnSync("bash", ["-c", script], {
        cwd: dir, encoding: "utf8",
        env: { NODE_ENV: "test", PATH: process.env.PATH, GITHUB_WORKSPACE: dir, GITHUB_SHA: commit, RUNNER_TEMP: path.join(dir, name) },
      });
      const full = run("full");
      expect(full.status, full.stderr).toBe(0);
      const frozen = "--git-dir=" + path.join(dir, "full/chart-review.git");
      expect(fixture(frozen, "rev-parse", "HEAD")).toBe(sha);
      expect(fixture(frozen, "merge-base", "HEAD", "refs/remotes/origin/main")).toBe(fixture("rev-parse", "HEAD^"));
      expect(run("full").status).toBe(1);
      expect(run("mismatch", fixture("rev-parse", "HEAD^")).status).toBe(1);
      writeFileSync(path.join(dir, ".git/shallow"), sha + "\n");
      expect(fixture("rev-parse", "--is-shallow-repository")).toBe("true");
      expect(run("shallow").status).toBe(1);
      expect(fixture(frozen, "rev-parse", "--is-shallow-repository")).toBe("false");
      expect(fixture(frozen, "rev-parse", "HEAD^")).toBe(fixture(frozen, "rev-parse", "refs/remotes/origin/main"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });


  it("uses the frozen Kappa ancestry, empty scheduler, schema and deployment guards", () => {
    verifyKappaTarget();
    expect(kappa.crons).toEqual([]);
  });

  it("rejects a single scheduled job, a missing list, an extra setting or a bypassed build", () => {
    for (const change of [
      { crons: [{ path: "/api/cron/lead-alerts", schedule: "0 13 * * *" }] },
      { crons: undefined }, { other: true }, { buildCommand: "npm run build" },
    ]) expect(() => assertKappaConfig(JSON.stringify({ ...kappa, ...change }))).toThrow();
  });

  it("keeps live production schedules distinct from the pending messaging proposal", () => {
    const { production, proposal } = deploymentSchedules(raw);
    expect(production.crons).toHaveLength(13);
    expect(proposal.crons).toHaveLength(19);
    expect(proposal.crons).toEqual(expect.arrayContaining(production.crons));
    for (const { path } of production.crons) expect(path).not.toMatch(/sms-|texting-/);
    expect(proposal.crons.filter((c) => /sms-|texting-/.test(c.path))).toHaveLength(6);
    expect(JSON.parse(readFileSync("vercel.json", "utf8")).crons).toEqual([]);
  });
});
