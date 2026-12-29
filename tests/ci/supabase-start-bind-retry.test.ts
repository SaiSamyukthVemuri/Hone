import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { makeTmpDir } from "@/tests/helpers/tmp-dir";

type Step = { id?: string; run?: string; uses?: string };
const yaml = createRequire(path.resolve("package.json"))("js-yaml") as {
  load(source: string): { jobs: Record<string, { steps: Step[] }> };
};
const collision = (port: number) =>
  `failed to bind host port for 0.0.0.0:${port}:172.18.0.5:8025/tcp: address already in use`;

describe.each([
  ["nightly", "full-matrix", "start"],
  ["restore-drill", "restore-drill", "start -x studio,realtime,edge-runtime,logflare,vector,imgproxy,mailpit,postgres-meta,supavisor"],
])("%s Supabase startup", (file, job, args) => {
  const source = readFileSync(`.github/workflows/${file}.yml`, "utf8");
  const { steps } = yaml.load(source).jobs[job];
  const index = steps.findIndex((step) => step.id === "sb_start");
  const start = steps[index];
  const nightly = file === "nightly";

  it("uses one direct CLI call and always logs out before failure diagnostics", () => {
    expect(steps.filter((s) => /\bsupabase\s+start\b/.test(s.run ?? ""))).toEqual([start]);
    expect(steps[index - (nightly ? 2 : 1)].uses).toMatch(/^docker\/login-action@/);
    expect(start).toEqual({
      name: expect.any(String), id: "sb_start", shell: "bash",
      ...(nightly ? { if: "matrix.needs_supabase" } : {}),
      run: `supabase ${args} 2>&1 | tee "$RUNNER_TEMP/supabase-start.log"`,
    });
    expect(steps[index + 1]).toEqual({
      name: expect.any(String), if: nightly ? "always() && matrix.needs_supabase" : "always()",
      run: "docker logout ghcr.io",
    });
    expect(steps[index + 2]).toEqual({
      name: expect.any(String),
      if: `failure() && ${nightly ? "matrix.needs_supabase && " : ""}steps.sb_start.outcome == 'failure'`,
      run: "ss -tan '( sport >= :54320 and sport <= :54329 )' || true\n" +
        "docker ps -a --format '{{.Names}}\\t{{.Status}}\\t{{.Ports}}' || true\n",
    });
  });

  it("cannot retry starts, resets or tests through the old wrapper", () => {
    expect(source).not.toContain("supabase-start-bind-retry.sh");
    expect(existsSync("scripts/ci/supabase-start-bind-retry.sh")).toBe(false);
  });

  it.each([
    ["Started supabase local development setup.", 0],
    [collision(54322), 42],
    [collision(54324), 1],
    [collision(56522), 2],
    [collision(8080), 7],
    ["Applying migration 0099_x.sql...\nERROR: syntax error at or near", 3],
    ["Error: toomanyrequests", 9],
  ] as const)("logs and preserves the first result for %s", (message, code) => {
    const dir = makeTmpDir("start-");
    const result = spawnSync("/bin/bash", ["-eo", "pipefail", "-c", `
      tee() { command -p tee "$@"; }
      supabase() {
        echo "$*" >> calls
        echo "$MESSAGE" >&2
        return "$CODE"
      }
      ${start.run}
    `], { cwd: dir, encoding: "utf8", env: {
      NODE_ENV: "test", PATH: dir, RUNNER_TEMP: dir, MESSAGE: message, CODE: String(code),
    } });
    expect(result.status).toBe(code);
    expect(readFileSync(path.join(dir, "calls"), "utf8")).toBe(args + "\n");
    expect(result.stdout).toBe(message + "\n");
    expect(readFileSync(path.join(dir, "supabase-start.log"), "utf8")).toBe(result.stdout);
    expect(start).not.toHaveProperty("continue-on-error");
  });

  it("fails when the log cannot be written even if the CLI succeeds", () => {
    const dir = makeTmpDir("start-");
    const result = spawnSync("/bin/bash", ["-eo", "pipefail", "-c", `
      tee() { command -p tee "$@"; }
      supabase() { echo Started; }
      ${start.run}
    `], { cwd: dir, encoding: "utf8", env: { NODE_ENV: "test", PATH: dir, RUNNER_TEMP: path.join(dir, "missing") } });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("supabase-start.log");
  });
});
