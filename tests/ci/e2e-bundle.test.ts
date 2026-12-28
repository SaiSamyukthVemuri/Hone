import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { makeTmpDir } from "@/tests/helpers/tmp-dir";
// @ts-expect-error - .mjs utilities ship without type declarations
import { binding, digest, pack, restore } from "../../scripts/ci/e2e-bundle.mjs";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function temp() {
  const dir = makeTmpDir("hone-e2e-bundle-");
  dirs.push(dir);
  return dir;
}
const context = { sha: "a".repeat(40), run: "442", attempt: "1", cwd: "/repo", lock: "lock", node: "v24" };
const server = {
  NEXT_PUBLIC_APP_ORIGIN: "http://localhost:3111", NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
  STRIPE_ALLOW_LIVE_MODE: "false", HONE_E2E_FAKE_RESEND: "1",
  NODE_OPTIONS: "--require sentry-egress-guard.cjs --import twilio-egress-fake.cjs",
};
const config = { profile: "browser", server };
const key = binding(config, context);

describe("CI application build reuse", () => {
  it("re-evaluates the real guarded configs in fresh processes and isolates payment", () => {
    const keys = ["browser", "browser", "mobile", "payment"].map(name => execFileSync(process.execPath,
      ["--input-type=module", "-e", `import {serverFor,binding} from './scripts/ci/e2e-bundle.mjs';
        console.log(binding(await serverFor('${name}'), ${JSON.stringify(context)}))`], {
        encoding: "utf8", env: { NODE_ENV: "test", PATH: process.env.PATH, HOME: process.env.HOME, GITHUB_ACTIONS: "true", CI: "true", HONE_E2E_PORT: "3111" },
      }).trim());
    expect(keys[0]).toMatch(/^[a-f0-9]{64}$/);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).toBe(keys[3]);
    expect(keys[0]).not.toBe(keys[2]);
  }, 30000);

  it("rejects forks of the environment, source, lockfile, runtime and workflow identity", () => {
    for (const change of [{ sha: "b".repeat(40) }, { run: "443" }, { lock: "other" }, { cwd: "/fork" }, { node: "v25" }]) {
      expect(binding(config, { ...context, ...change })).not.toBe(key);
    }
    expect(() => binding(config, { ...context, attempt: "2" })).toThrow();
    for (const change of [{ NEXT_PUBLIC_SUPABASE_URL: "https://example.org" }, { STRIPE_ALLOW_LIVE_MODE: "true" },
      { HONE_E2E_FAKE_STRIPE: "1" }, { NODE_OPTIONS: "" }, { HONE_E2E_FAKE_RESEND: "" }]) {
      expect(() => binding({ ...config, server: { ...server, ...change } }, context)).toThrow();
    }
    expect(binding({ ...config, server: { ...server, NEXT_PUBLIC_X: "changed" } }, context)).not.toBe(key);
    expect(binding({ ...config, server: { ...server, HONE_E2E_RUN_ID: "changed" } }, context)).not.toBe(key);
  });

  it("restores verified runtime files once, rejects stale, absent and tampered output before extraction", async () => {
    const src = temp();
    const dest = temp();
    const archive = path.join(src, "app.tgz");
    mkdirSync(path.join(src, ".next/cache"), { recursive: true });
    writeFileSync(path.join(src, ".next/cache/unrelated"), "ignore");
    writeFileSync(path.join(src, ".next/BUILD_ID"), "test");
    writeFileSync(path.join(src, ".next/app.js"), "bundle");
    pack(archive, src);
    const expected = await digest(archive, key);
    await expect(restore(archive, "wrong", expected, dest)).rejects.toThrow(/mismatch/);
    await expect(restore(archive, key, "", dest)).rejects.toThrow(/mismatch/);
    expect(existsSync(path.join(dest, ".next"))).toBe(false);
    await restore(archive, key, expected, dest);
    expect(readFileSync(path.join(dest, ".next/app.js"), "utf8")).toBe("bundle");
    expect(existsSync(path.join(dest, ".next/cache"))).toBe(false);
    await expect(restore(archive, key, expected, dest)).rejects.toThrow(/overlay/);
    appendFileSync(archive, "changed");
    await expect(restore(archive, key, expected, temp())).rejects.toThrow(/mismatch/);
    symlinkSync(archive, path.join(src, ".next/link"));
    expect(() => pack(archive, src)).toThrow(/file type/);
  });
});

type Step = { id?: string; uses?: string; run?: string; if?: string; with?: Record<string, unknown>; env?: Record<string, string> };
type Job = { steps: Step[]; needs: string[] | string; if: string; outputs: Record<string, string> };
const yaml = createRequire(path.resolve("package.json"))("js-yaml") as { load(src: string): { jobs: Record<string, Job> } };
const { jobs } = yaml.load(readFileSync(".github/workflows/ci.yml", "utf8"));
describe("same-run routing", () => {
  it.each([
    ["browser-e2e-shard", "browser", "browser", "e2e"], ["storage-photos", "browser", "browser", "photos"],
    ["payment-browser-e2e", "payment", "payment", "payment"], ["mobile-completion-e2e", "payment", "mobile", "mobile"],
  ])("%s requires a valid producer result before opting into reuse", (id, profile, lane, pass) => {
    const producer = jobs["bundle-" + profile];
    expect(producer.needs).toBe("changes");
    expect(producer.if).toContain("github.run_attempt == '1' && github.event.pull_request.draft != true && needs.changes.outputs.docs_only != 'true'");
    expect(producer.if).toContain("needs.changes.outputs.full_matrix_required == 'true' || ");
    expect(producer.steps.find(s => s.id === "build")?.run).toBe("node scripts/ci/e2e-bundle.mjs produce " + profile);
    expect(producer.outputs).toEqual({ artifact_id: "${{ steps.upload.outputs.artifact-id }}", digest: "${{ steps.build.outputs.digest }}" });
    const { steps, needs } = jobs[id];
    expect(needs).toContain("bundle-" + profile);
    const download = steps.find(s => s.uses?.startsWith("actions/download-artifact@"))!;
    expect(download.if).toBe("${{ github.run_attempt == '1' && needs.bundle-" + profile + ".result == 'success' && needs.bundle-" + profile + ".outputs.artifact_id != '' }}");
    expect(download.with).toEqual({ "artifact-ids": "${{ needs.bundle-" + profile + ".outputs.artifact_id }}", path: "${{ runner.temp }}", "merge-multiple": true });
    const verify = steps.find(s => s.id === "verified")!;
    expect(verify.if).toBe("${{ github.run_attempt == '1' && needs.bundle-" + profile + ".result != 'skipped' }}");
    expect(verify.env).toEqual({ EXPECTED_DIGEST: "${{ needs.bundle-" + profile + ".outputs.digest }}" });
    expect(verify.run).toBe("node scripts/ci/e2e-bundle.mjs restore " + lane);
    const test = steps.find(s => s.id === pass)!;
    expect(steps.indexOf(download)).toBeLessThan(steps.indexOf(verify));
    expect(steps.indexOf(verify)).toBeLessThan(steps.indexOf(test));
    expect(test.env?.HONE_E2E_REUSE_BUILD).toBe("${{ steps.verified.outputs.reuse }}");
  });
});
