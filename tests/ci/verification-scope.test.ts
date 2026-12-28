import { execFileSync } from "node:child_process";
import { readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { makeTmpDir } from "@/tests/helpers/tmp-dir";
// @ts-expect-error - .mjs utilities ship without type declarations
import { buildPlan } from "../../scripts/ci-plan.mjs";
// @ts-expect-error - .mjs utilities ship without type declarations
import { releaseCandidate } from "../../scripts/classify-changes.mjs";
// @ts-expect-error - .mjs utilities ship without type declarations
import { EXTENDED_SHARDS, selectBrowserGroups, specsForGroups } from "../../scripts/browser-groups.mjs";

const mapped = "components/waitlist/invite-composer.tsx";
const settings = "vitest.config.ts";
describe("verification scope", () => {
  it.each([
    ["unknown", ["unrecognized-file.bin"]], ["mixed", [mapped, "tools/new-tool.js"]],
    ["unmapped app", [mapped, "lib/zzz/unknown.ts"]], ["generated client", ["lib/generated/booking.ts"]],
    ["authority", ["lib/stripe/server.ts"]], ["auth", ["app/(auth)/login/actions.ts"]],
    ["shared config", [mapped, settings]], ["empty", []], ["lock", ["package-lock.json"]],
    ["shared test infrastructure", ["tests/helpers/seed.ts"]],
  ] as [string, string[]][])("%s selects every lane and every ordinary spec", (_, files) => {
    const p = buildPlan(files);
    expect(p.full_matrix_required).toBe(true);
    expect(p.classification).toMatchObject({ storage_photos: true, webkit_surface: true, docs_only: false });
    for (const lane of p.lanes) expect(lane.run, lane.lane).toBe(true);
    expect(p.browser).toMatchObject({ specs: null, spec_count: "all", extended: true, shards: EXTENDED_SHARDS });
  });

  it("preserves ordinary groups on mapped changes and makes release verification explicit", () => {
    const selected = buildPlan([mapped]);
    const original = selectBrowserGroups([mapped]);
    expect(selected.full_matrix_required).toBe(false);
    expect(selected.browser.specs).toEqual(specsForGroups(original.groups));
    expect(selected.browser.specs.length).toBeGreaterThan(0);
    expect(buildPlan(["README.md"]).classification.docs_only).toBe(true);
    for (const ref of ["release/one", "rc/one", "release-candidate", "releases/ready"]) {
      expect(releaseCandidate(ref)).toBe(true);
    }
    expect(releaseCandidate("fix/ordinary")).toBe(false);
    expect(releaseCandidate("fix/ordinary", true)).toBe(true);
    expect(buildPlan([mapped], true).browser.extended).toBe(true);
    expect(buildPlan(["README.md"], true).classification.docs_only).toBe(false);
  });

  it("passes the real classifier result to the real shard command even with a nonempty group", () => {
    const files = [settings, mapped];
    expect(specsForGroups(selectBrowserGroups(files).groups).length).toBeGreaterThan(0);
    type Step = { id: string; env: Record<string, string>; run: string };
    const yaml = createRequire(path.resolve("package.json"))("js-yaml") as { load(src: string): {jobs: {changes: {steps: Step[]}}} };
    const { steps } = yaml.load(readFileSync(".github/workflows/ci.yml", "utf8")).jobs.changes;
    const check = steps.find(s => s.id === "classify")!;
    const select = steps.find(s => s.id === "browser")!;
    expect(check.env.HONE_RELEASE_CANDIDATE).toContain("contains(github.event.pull_request.labels.*.name, 'release-candidate')");
    expect(select.env.HONE_FULL_MATRIX).toBe("${{ steps.classify.outputs.full_matrix_required != 'false' }}");
    const cwd = makeTmpDir("hone-routing-");
    try {
      symlinkSync(path.resolve("scripts"), path.join(cwd, "scripts"));
      const output = path.join(cwd, "output");
      writeFileSync(path.join(cwd, "changed.txt"), files.join("\n") + "\n");
      const env = { NODE_ENV: "test" as const, PATH: process.env.PATH, GITHUB_OUTPUT: output };
      execFileSync("bash", ["-ec", check.run], { cwd, env });
      const force = readFileSync(output, "utf8").match(/^full_matrix_required=(true|false)$/m)?.[1];
      expect(force).toBe("true");
      execFileSync("bash", ["-ec", select.run], { cwd, env: { ...env, HONE_FULL_MATRIX: force } });
      const emitted = readFileSync(output, "utf8");
      expect(emitted).toMatch(/^browser_run=true$/m);
      expect(emitted).toMatch(/^browser_extended=true$/m);
      expect(emitted).toMatch(/^browser_specs=$/m);
      expect(emitted).toContain("browser_shard_total=" + EXTENDED_SHARDS);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  }, 30000);
});
