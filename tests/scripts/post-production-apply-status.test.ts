import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
// @ts-expect-error plain .mjs utility without type declarations
import { main, missingVersions, parseArgs, payloadFor, pinnedPublicKey, refuseInCi, rowsFromQueryOutput, runnerIn, statusDescription, versionQuery, versionsFromReceipt } from "../../scripts/ops/post-production-apply-status.mjs";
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
    expect(parseArgs(["--pr", "7", "--sha", SHA, "--project-ref", "abcdefghijklmnopqrst"])).toEqual({ pr: "7", sha: SHA, projectRef: "abcdefghijklmnopqrst", mode: "prepare" });
    const sig = "A".repeat(86);
    expect(parseArgs(["--pr", "7", "--sha", SHA, "--payload", `${SHA}|0454|2026-12-11T20:00:00Z`, "--signature", sig])).toEqual({ pr: "7", sha: SHA, payload: `${SHA}|0454|2026-12-11T20:00:00Z`, signature: sig, mode: "post" });
    expect(() => parseArgs(["--pr", "7", "--sha", SHA, "--payload", `${SHA}|0454|2026-12-11T20:00:00Z`])).toThrow(/go together/);
    expect(() => parseArgs(["--pr", "7", "--sha", SHA, "--payload", `${SHA}|0454|2026-12-11T20:00:00Z`, "--signature", sig, "--project-ref", "abcdefghijklmnopqrst"])).toThrow(/reads no production/);
    expect(() => parseArgs(["--pr", "7", "--sha", SHA, "--payload", `${SHA}|0454|today`, "--signature", sig])).toThrow(/--payload must be/);
    expect(() => parseArgs(["--pr", "7", "--sha", SHA, "--payload", `${SHA}|0454|2026-12-11T20:00:00Z`, "--signature", "short"])).toThrow(/86-character/);
    expect(() => parseArgs(["--pr", "7", "--sha", SHA, "--dry-run"])).toThrow(/unknown argument/);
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
  it("posts exactly the description and payload the evidence gate parses and verifies", () => {
    expect(statusDescription(["0454", "0455"], "2026-12-11T20:00:00Z")).toBe("applied: 0454,0455 read: 2026-12-11T20:00:00Z");
    expect(() => statusDescription(["0454"], "yesterday")).toThrow(/ISO time/);
    expect(() => statusDescription(Array.from({ length: 30 }, (_, i) => String(1000 + i)), "2026-12-11T20:00:00Z")).toThrow(/too many/);
    const wf = readFileSync(path.join(ROOT, ".github/workflows/production-apply-evidence.yml"), "utf8");
    const pattern = /const DESCRIPTION = (\/.*\/);/.exec(wf)?.[1];
    expect(pattern).toBeTruthy();
    expect(new Function(`return ${pattern};`)().test(statusDescription(["0454", "0455"], "2026-12-11T20:00:00Z"))).toBe(true);
    expect(wf).toContain("const payload = `${head}|${parsed[1]}|${parsed[2]}`;");
    expect(payloadFor(SHA, ["0454", "0455"], "2026-12-11T20:00:00Z")).toBe(`${SHA}|0454,0455|2026-12-11T20:00:00Z`);
    expect(() => pinnedPublicKey(wf.replace(/const PUBLIC_KEY = "[^"]*";/, 'const PUBLIC_KEY = "";'))).toThrow(/pins no production-apply public key/);
    expect(pinnedPublicKey('          const PUBLIC_KEY = "abc";\n')).toBe("abc");
  });
  it("queries read-only with validated versions", () => {
    expect(versionQuery(["0454"])).toBe("select version from supabase_migrations.schema_migrations where version in ('0454');");
    expect(() => versionQuery(["0454'); drop table x; --"])).toThrow(/malformed/);
    expect(readFileSync(SCRIPT, "utf8")).not.toMatch(/"execute"/);
  });
  const REF = "abcdefghijklmnopqrst";
  const KEYS = generateKeyPairSync("ed25519");
  const PUB = KEYS.publicKey.export({ format: "der", type: "spki" }).toString("base64");
  const PAYLOAD = `${SHA}|0454|2026-12-11T20:00:00Z`;
  const SIG = sign(null, Buffer.from(PAYLOAD), KEYS.privateKey).toString("base64url");
  const TARGET = `https://github.com/o/r/commit/${SHA}#sig=${SIG}`;
  type Opts = { applied?: string; moved?: boolean; key?: string; readBack?: string };
  function checkout(linkedRef: string, opts: Opts = {}) {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "poster-root-")));
    mkdirSync(path.join(root, "supabase/.temp"), { recursive: true });
    writeFileSync(path.join(root, "supabase/.temp/project-ref"), `${linkedRef}\n`);
    const bin = mkdtempSync(path.join(tmpdir(), "poster-bin-"));
    const log = path.join(bin, "calls.log");
    const content = Buffer.from(receipt(["supabase/migrations/0454_a.sql"])).toString("base64");
    const workflow = Buffer.from(`      run: |\n          const PUBLIC_KEY = "${opts.key ?? PUB}";\n`).toString("base64");
    const back = JSON.stringify([{ context: "hone/other" }, { context: "hone/production-apply", description: "applied: 0454 read: 2026-12-11T20:00:00Z", target_url: opts.readBack ?? TARGET }]);
    const heads = path.join(bin, "heads");
    writeFileSync(heads, opts.moved ? "0" : "");
    writeFileSync(path.join(bin, "gh"), `#!/usr/bin/env bash
echo "gh|$(pwd)|$*" >> "${log}"
case "$1 $2" in
  "pr view") n=$(wc -c < "${heads}"); echo -n x >> "${heads}"; if [ "$n" -ge 2 ]; then echo '{"headRefOid":"${"b".repeat(40)}","baseRefName":"main","state":"OPEN"}'; else echo '{"headRefOid":"${SHA}","baseRefName":"main","state":"OPEN"}'; fi ;;
  "repo view") echo '{"nameWithOwner":"o/r"}' ;;
  "api repos/o/r/contents/docs/production/pending-releases/7.json?ref=${SHA}") echo '{"content":"${content}"}' ;;
  "api repos/o/r/contents/.github/workflows/production-apply-evidence.yml?ref=main") echo '{"content":"${workflow}"}' ;;
  "api repos/o/r/commits/${SHA}/statuses?per_page=100") echo '${back}' ;;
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
  function runMain(c: { root: string; bin: string }, args: string[] = ["--project-ref", REF]) {
    const before = process.env.PATH;
    process.env.PATH = `${c.bin}:${before}`;
    const out: string[] = [];
    try {
      main(["--pr", "7", "--sha", SHA, ...args], {}, { root: c.root, now: () => new Date("2026-12-11T20:00:00.456Z"), log: (m: string) => out.push(m) });
      return { ok: true, out: out.join("\n"), error: "" };
    } catch (e) {
      return { ok: false, out: out.join("\n"), error: e instanceof Error ? e.message : String(e) };
    } finally {
      process.env.PATH = before;
    }
  }
  const calls = (log: string) => readFileSync(log, "utf8").trim().split("\n").map((l) => l.split("|"));
  it("prepare: reads production in the checked root and prints the payload to sign, posting nothing", () => {
    const c = checkout(REF);
    const r = runMain(c);
    expect(r.ok).toBe(true);
    expect(r.out.split("\n").at(-1)).toBe(PAYLOAD);
    const all = calls(c.log);
    expect(all.every(([, cwd]) => cwd === c.root)).toBe(true);
    expect(all.find(([cmd]) => cmd === "supabase")?.[2]).toBe(`db query --linked --workdir ${c.root} select version from supabase_migrations.schema_migrations where version in ('0454');`);
    expect(readFileSync(c.log, "utf8")).not.toMatch(/--method POST/);
    expect(runnerIn(c.root)("pwd", []).trim()).toBe(c.root);
  });
  it("prepare: a linked-ref mismatch refuses before any production read", () => {
    const c = checkout("zzzzzzzzzzzzzzzzzzzz");
    const r = runMain(c);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/linked project is not the expected one/);
    expect(readFileSync(c.log, "utf8")).not.toMatch(/^supabase|--method POST/m);
  });
  it("prepare: a missing version, or a head that moves, prints nothing to sign", () => {
    const missing = checkout(REF, { applied: "" });
    expect(runMain(missing)).toMatchObject({ ok: false, out: "", error: expect.stringMatching(/does not list 0454/) });
    const moved = checkout(REF, { moved: true });
    expect(runMain(moved)).toMatchObject({ ok: false, out: "", error: expect.stringMatching(/head moved/) });
  });
  const POST = ["--payload", PAYLOAD, "--signature", SIG];
  it("post: a signature that verifies against the base branch key is posted with its target_url, read back, and never touches production", () => {
    const c = checkout(REF);
    const r = runMain(c, POST);
    expect(r).toEqual({ ok: true, out: `posted hone/production-apply success on ${SHA}: applied: 0454 read: 2026-12-11T20:00:00Z. Edit the PR description to start a fresh "production apply evidence" run (a re-run reuses the old base and its old gate).`, error: "" });
    const all = calls(c.log);
    expect(all.some(([cmd]) => cmd === "supabase")).toBe(false);
    expect(all.find(([, , a]) => a.includes("--method POST"))?.[2]).toBe(
      `api --method POST repos/o/r/statuses/${SHA} -f state=success -f context=hone/production-apply -f description=applied: 0454 read: 2026-12-11T20:00:00Z -f target_url=${TARGET}`,
    );
    expect(all.at(-1)?.[2]).toBe(`api repos/o/r/commits/${SHA}/statuses?per_page=100`);
  });
  it.each([
    ["a signature by another key", { key: generateKeyPairSync("ed25519").publicKey.export({ format: "der", type: "spki" }).toString("base64") }, POST, /does not verify/],
    ["a base branch with no key pinned", { key: "" }, POST, /pins no production-apply public key/],
    ["a payload for another SHA", {}, ["--payload", `${"c".repeat(40)}|0454|2026-12-11T20:00:00Z`, "--signature", SIG], /payload is for c{40}/],
    ["a payload for other versions", {}, ["--payload", `${SHA}|0453|2026-12-11T20:00:00Z`, "--signature", SIG], /lists 0453, but the receipt/],
    ["a tampered read time", {}, ["--payload", `${SHA}|0454|2026-12-12T20:00:00Z`, "--signature", SIG], /does not verify/],
  ])("post: refuses %s before posting", (_n, opts, args, why) => {
    const c = checkout(REF, opts as Opts);
    const r = runMain(c, args as string[]);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(why as RegExp);
    expect(readFileSync(c.log, "utf8")).not.toMatch(/--method POST/);
  });
  it("post: a status GitHub returns differently is reported, not trusted", () => {
    const c = checkout(REF, { readBack: "https://github.com/o/r/commit/x" });
    expect(runMain(c, POST).error).toMatch(/GitHub returned hone\/production-apply differently/);
  });
});
