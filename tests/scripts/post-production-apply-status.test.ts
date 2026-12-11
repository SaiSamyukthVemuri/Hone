import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
// @ts-expect-error plain .mjs utility without type declarations
import { missingVersions, parseArgs, refuseInCi, rowsFromQueryOutput, statusDescription, versionQuery, versionsFromReceipt } from "../../scripts/ops/post-production-apply-status.mjs";
const ROOT = path.resolve(__dirname, "../..");
const SCRIPT = path.join(ROOT, "scripts/ops/post-production-apply-status.mjs");
const SHA = "a".repeat(40);
const receipt = (migrations: string[]) => JSON.stringify({ pr: 7, runtime: true, migrations, release_receipt: "01-ops/7-release-receipt.json" });
describe("post-production-apply-status (operator side only)", () => {
  it("refuses to run in CI, before reading any argument", () => {
    expect(refuseInCi({ CI: "true" })).toMatch(/refusing to run in CI/);
    expect(refuseInCi({ GITHUB_ACTIONS: "true" })).toMatch(/refusing to run in CI/);
    expect(refuseInCi({})).toBeNull();
    let out = "";
    try {
      execFileSync("node", [SCRIPT, "--pr", "7", "--sha", SHA, "--project-ref", "abcdefghijklmnopqrst"], { env: { NODE_ENV: "test", PATH: process.env.PATH ?? "", CI: "true" }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      out = String((e as { stderr?: string }).stderr);
    }
    expect(out).toMatch(/refusing to run in CI/);
  });
  it("no workflow runs it", () => {
    const dir = path.join(ROOT, ".github/workflows");
    const yaml = createRequire(path.join(ROOT, "package.json"))("js-yaml") as { load(src: string): unknown };
    for (const f of readdirSync(dir)) expect(JSON.stringify(yaml.load(readFileSync(path.join(dir, f), "utf8"))), f).not.toMatch(/post-production-apply-status/);
  });
  it("needs the PR, the exact head SHA and the expected project", () => {
    expect(parseArgs(["--pr", "7", "--sha", SHA, "--project-ref", "abcdefghijklmnopqrst"])).toEqual({ pr: "7", sha: SHA, projectRef: "abcdefghijklmnopqrst", dryRun: false });
    expect(() => parseArgs(["--pr", "7", "--sha", "abc1234", "--project-ref", "abcdefghijklmnopqrst"])).toThrow(/40-character/);
    expect(() => parseArgs(["--pr", "7", "--sha", SHA])).toThrow(/project-ref/);
    expect(() => parseArgs(["--pr", "x", "--sha", SHA, "--project-ref", "abcdefghijklmnopqrst"])).toThrow(/PR number/);
  });
  it("reads the versions from the receipt and refuses one without migrations", () => {
    expect(versionsFromReceipt(receipt(["supabase/migrations/0455_b.sql", "supabase/migrations/0454_a.sql"]))).toEqual(["0454", "0455"]);
    expect(() => versionsFromReceipt(receipt([]))).toThrow(/no migration versions/);
    expect(() => versionsFromReceipt(receipt(["supabase/rollbacks/0454_a.down.sql"]))).toThrow(/no migration versions/);
  });
  it("refuses unless every version is in schema_migrations", () => {
    const rows = rowsFromQueryOutput('Connecting...\n{"rows":[{"version":"0454"}]}\n');
    expect(missingVersions(["0454"], rows)).toEqual([]);
    expect(missingVersions(["0454", "0455"], rows)).toEqual(["0455"]);
    expect(missingVersions(["0454"], [])).toEqual(["0454"]);
    expect(() => rowsFromQueryOutput("error: not linked")).toThrow(/could not parse/);
    expect(() => rowsFromQueryOutput('{"result":[]}')).toThrow(/unexpected/);
  });
  it("posts exactly the description the aggregator parses", () => {
    expect(statusDescription(["0454", "0455"], "2026-12-11T20:00:00Z")).toBe("applied: 0454,0455 read: 2026-12-11T20:00:00Z");
    expect(() => statusDescription(["0454"], "yesterday")).toThrow(/ISO time/);
    expect(() => statusDescription(Array.from({ length: 30 }, (_, i) => String(1000 + i)), "2026-12-11T20:00:00Z")).toThrow(/too many/);
    const ci = readFileSync(path.join(ROOT, ".github/workflows/ci.yml"), "utf8");
    const pattern = /const DESCRIPTION = (\/.*\/);/.exec(ci)?.[1];
    expect(pattern).toBeTruthy();
    expect(new Function(`return ${pattern};`)().test(statusDescription(["0454", "0455"], "2026-12-11T20:00:00Z"))).toBe(true);
  });
  it("queries read-only with validated versions", () => {
    expect(versionQuery(["0454"])).toBe("select version from supabase_migrations.schema_migrations where version in ('0454');");
    expect(() => versionQuery(["0454'); drop table x; --"])).toThrow(/malformed/);
    expect(readFileSync(SCRIPT, "utf8")).not.toMatch(/"execute"/);
    expect(readFileSync(SCRIPT, "utf8")).toMatch(/run\("supabase", \["db", "query", "--linked", versionQuery\(versions\)\]\)/);
  });
});
