import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
// @ts-expect-error plain .mjs utility without type declarations
import { main, missingVersions, parseArgs, refuseInCi, rowsFromQueryOutput, runnerIn, statusDescription, versionQuery, versionsFromReceipt } from "../../scripts/ops/post-production-apply-status.mjs";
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
  });
  const REF = "abcdefghijklmnopqrst";
  function checkout(linkedRef: string, opts: { applied?: string; moved?: boolean } = {}) {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "poster-root-")));
    mkdirSync(path.join(root, "supabase/.temp"), { recursive: true });
    writeFileSync(path.join(root, "supabase/.temp/project-ref"), `${linkedRef}\n`);
    const bin = mkdtempSync(path.join(tmpdir(), "poster-bin-"));
    const log = path.join(bin, "calls.log");
    const content = Buffer.from(receipt(["supabase/migrations/0454_a.sql"])).toString("base64");
    const heads = path.join(bin, "heads");
    writeFileSync(heads, opts.moved ? "0" : "");
    writeFileSync(path.join(bin, "gh"), `#!/usr/bin/env bash
echo "gh|$(pwd)|$*" >> "${log}"
case "$1 $2" in
  "pr view") n=$(wc -c < "${heads}"); echo -n x >> "${heads}"; if [ "$n" -ge 2 ]; then echo '{"headRefOid":"${"b".repeat(40)}","state":"OPEN"}'; else echo '{"headRefOid":"${SHA}","state":"OPEN"}'; fi ;;
  "repo view") echo '{"nameWithOwner":"o/r"}' ;;
  "api repos/o/r/contents/docs/production/pending-releases/7.json?ref=${SHA}") echo '{"content":"${content}"}' ;;
  *) echo '{}' ;;
esac
`);
    writeFileSync(path.join(bin, "supabase"), `#!/usr/bin/env bash
echo "supabase|$(pwd)|$*" >> "${log}"
echo '{"rows":[${opts.applied === undefined ? '{"version":"0454"}' : opts.applied}]}'
`);
    chmodSync(path.join(bin, "gh"), 0o755);
    chmodSync(path.join(bin, "supabase"), 0o755);
    return { root, bin, log };
  }
  function runMain(c: { root: string; bin: string }, extra: string[] = []) {
    const before = process.env.PATH;
    process.env.PATH = `${c.bin}:${before}`;
    const out: string[] = [];
    try {
      main(["--pr", "7", "--sha", SHA, "--project-ref", REF, ...extra], {}, { root: c.root, now: () => new Date("2026-12-11T20:00:00.456Z"), log: (m: string) => out.push(m) });
      return { ok: true, out: out.join("\n"), error: "" };
    } catch (e) {
      return { ok: false, out: out.join("\n"), error: e instanceof Error ? e.message : String(e) };
    } finally {
      process.env.PATH = before;
    }
  }
  it("main: every command runs in the checked root, and the query reads the linked project there", () => {
    const c = checkout(REF);
    const r = runMain(c);
    expect(r).toEqual({ ok: true, out: `posted hone/production-apply success on ${SHA}: applied: 0454 read: 2026-12-11T20:00:00Z`, error: "" });
    const calls = readFileSync(c.log, "utf8").trim().split("\n").map((l) => l.split("|"));
    expect(calls.every(([, cwd]) => cwd === c.root)).toBe(true);
    expect(calls.find(([cmd]) => cmd === "supabase")?.[2]).toBe(`db query --linked --workdir ${c.root} select version from supabase_migrations.schema_migrations where version in ('0454');`);
    expect(calls.at(-1)?.[2]).toBe(`api --method POST repos/o/r/statuses/${SHA} -f state=success -f context=hone/production-apply -f description=applied: 0454 read: 2026-12-11T20:00:00Z`);
    expect(runnerIn(c.root)("pwd", []).trim()).toBe(c.root);
  });
  it("main: a linked-ref mismatch refuses before any production read or post", () => {
    const c = checkout("zzzzzzzzzzzzzzzzzzzz");
    const r = runMain(c);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/linked project is not the expected one/);
    expect(readFileSync(c.log, "utf8")).not.toMatch(/^supabase|--method POST/m);
  });
  it("main: a missing version, or a head that moves, refuses to post", () => {
    const missing = checkout(REF, { applied: "" });
    expect(runMain(missing).error).toMatch(/does not list 0454/);
    expect(readFileSync(missing.log, "utf8")).not.toMatch(/--method POST/);
    const moved = checkout(REF, { moved: true });
    expect(runMain(moved).error).toMatch(/head moved/);
    expect(readFileSync(moved.log, "utf8")).not.toMatch(/--method POST/);
  });
  it("main: a dry run posts nothing", () => {
    const c = checkout(REF);
    expect(runMain(c, ["--dry-run"]).out).toMatch(/^dry run: would post/);
    expect(readFileSync(c.log, "utf8")).not.toMatch(/--method POST/);
  });
});
