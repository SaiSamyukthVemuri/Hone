import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { makeTmpDir } from "@/tests/helpers/tmp-dir";

type Step = { run?: string; uses?: string };
type Job = { "runs-on": string; steps: Step[] };
const yaml = createRequire(path.resolve("package.json"))("js-yaml") as { load(source: string): unknown };
const ci = readFileSync(".github/workflows/ci.yml", "utf8");
const { jobs } = yaml.load(ci) as { jobs: Record<string, Job> };
const reservation = jobs["db-integration"].steps[0];
const base = "studio,imgproxy,realtime,edge-runtime,logflare,vector";
const ordinary = base + ",storage-api";
const excludes = {
  "db-integration": ordinary,
  "browser-e2e-shard": "${{env.BROWSER_EXCLUDE}}",
  "payment-browser-e2e": ordinary,
  "mobile-completion-e2e": ordinary,
  "google-browser-e2e": ordinary,
  "storage-photos": base,
  "webkit-hon-62": ordinary,
};

describe("Supabase on hosted CI", () => {
  it.each(Object.entries(excludes))("%s reserves before checkout and fails on the first start", (id, flags) => {
    const job = jobs[id];
    expect(job["runs-on"]).toBe("ubuntu-24.04");
    expect(job.steps[0]).toEqual(reservation);
    expect(job.steps[1].uses).toMatch(/^actions\/checkout@/);
    const starts = job.steps.filter((step) => /\bsupabase\s+start\b/.test(step.run ?? ""));
    expect(starts).toHaveLength(1);
    const [start] = starts;
    const run = `supabase start -x ${flags} 2>&1 | tee "$RUNNER_TEMP/supabase-start.log"`;
    expect(start).toEqual({ name: expect.any(String), id: "sb_start", shell: "bash", run });
    expect(job.steps[job.steps.indexOf(start) + 1]).toEqual({
      name: "Log out of ghcr.io (D7b)", if: "always()", run: "docker logout ghcr.io",
    });

    const dir = makeTmpDir("start-");
    const result = spawnSync("bash", ["-eo", "pipefail", "-c", `
      supabase() { echo "address already in use" >&2; return 42; }
      ${start.run!.replace("${{env.BROWSER_EXCLUDE}}", ordinary)}
    `], { encoding: "utf8", env: { NODE_ENV: "test", RUNNER_TEMP: dir } });
    expect(result.status).toBe(42);
    expect(readFileSync(path.join(dir, "supabase-start.log"), "utf8")).toBe("address already in use\n");
  });
});

describe.each([
  ["ci", "db-integration", ""],
  ["nightly", "full-matrix", ""],
  ["restore-drill", "restore-drill", ",56520-56529"],
])("%s Linux automatic port reservation", (file, id, extra) => {
  const workflow = yaml.load(readFileSync(`.github/workflows/${file}.yml`, "utf8")) as { jobs: Record<string, Job> };
  const job = workflow.jobs[id];
  const reservation = job.steps[0];

  it("reserves only for stack jobs before checkout", () => {
    expect(job["runs-on"]).toBe("ubuntu-24.04");
    expect(job.steps[1].uses).toMatch(/^actions\/checkout@/);
    expect(reservation).toEqual({
      name: expect.any(String), shell: "bash", run: expect.any(String),
      ...(file === "nightly" ? { if: "matrix.needs_supabase" } : {}),
    });
    expect(reservation.run).not.toMatch(/\$\{\{|scripts\//);
  });

  function reserve(before: string, after: string, deny = "") {
    const dir = makeTmpDir("ports-");
    // An empty PATH keeps the workflow away from real sudo and sysctl.
    return spawnSync("/bin/bash", ["-eo", "pipefail", "-c", `
      python3() { command -p python3 "$@"; }
      sysctl() {
        [[ "$*" == "-n net.ipv4.ip_local_reserved_ports" ]] || return 2
        if [[ -f written ]]; then
          [[ "$DENY" != readback ]] || return 3
          echo "$AFTER"
        else
          [[ "$DENY" != read ]] || return 4
          echo "$BEFORE"
        fi
      }
      sudo() {
        [[ "$*" == "-n sysctl -qw net.ipv4.ip_local_reserved_ports=${before ? before + "," : ""}54320-54329${extra}" ]] || return 5
        [[ "$DENY" != write ]] || return 6
        echo "$*"
        : > written
      }
      ${reservation.run}
    `], { cwd: dir, encoding: "utf8", env: { NODE_ENV: "test", PATH: dir, BEFORE: before, AFTER: after, DENY: deny } });
  }

  it.each([
    ["", "54320-54329"],
    ["80,5000-5005,54318-54323,54330", "80,5000-5005,54318-54330"],
    ["54300-54400,60000", "54300-54400,60000"],
  ])("preserves %s across kernel range normalization", (before, after) => {
    const result = reserve(before, after + extra);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("54320-54329" + extra);
  });

  it.each([["read", 4], ["write", 6], ["readback", 3]] as const)("fails closed on denied %s", (deny, code) => {
    const result = reserve("80", "80,54320-54329" + extra, deny);
    expect(result.status).toBe(code);
    if (deny === "read") expect(result.stdout).toBe("");
  });

  it.each(["", "54320-54329", "80,54320-54321,54323-54329", "80,54320-54328"])(
    "rejects incomplete readback %s", (after) => {
      expect(reserve("80", after ? after + extra : "").status).toBe(1);
    },
  );

  if (extra) {
    it.each(["80,54320-54329", "80,54320-54329,56520-56521,56523-56529"])(
      "rejects incomplete drill reservations %s", (after) => {
        expect(reserve("80", after).status).toBe(1);
      },
    );
  }
});
