import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { aggregatorSteps } from "./helpers/aggregator-steps";
// @ts-expect-error plain .mjs utility without type declarations
import { declaresApplyFirst } from "../../scripts/deploy-before-apply.mjs";
const ROOT = path.resolve(__dirname, "../..");
const parse = (createRequire(path.join(ROOT, "package.json"))("js-yaml") as { load(src: string): unknown }).load;
const CI = readFileSync(path.join(ROOT, ".github/workflows/ci.yml"), "utf8");
const STEP = aggregatorSteps(CI).find((s) => s.name === "Production apply evidence");
if (!STEP || !STEP.script.includes("hone/production-apply")) throw new Error("Production apply evidence step not found");
const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);
const OTHER = "c".repeat(40);
const M454 = "supabase/migrations/0454_export_client_intake_forms.sql";
const M453 = "supabase/migrations/0453_refund_review_per_failure.sql";
const APPLY_FIRST = "-- Export map.\n-- ORDER: apply this BEFORE the application change ships\n\nbegin;\n";
const PLAIN = "-- Additive column.\n\nbegin;\n";
const DIR = mkdtempSync(path.join(tmpdir(), "apply-evidence-"));
const STUB = path.join(DIR, "stub.mjs");
writeFileSync(STUB, `import { appendFileSync } from "node:fs";
const fx = JSON.parse(process.env.APPLY_FIXTURE);
globalThis.fetch = async (url) => {
  const u = new URL(url);
  const key = u.pathname.replace(/^\\/repos\\/o\\/r/, "") + u.search;
  appendFileSync(process.env.APPLY_LOG, key + "\\n");
  if (fx.__throw) throw new Error("network down");
  const hit = fx[key];
  if (!hit) return new Response("{}", { status: 404 });
  return new Response(typeof hit.body === "string" ? hit.body : JSON.stringify(hit.body), { status: hit.status ?? 200 });
};
`);
type Fixture = Record<string, { status?: number; body: unknown } | boolean>;
const b64 = (t: string) => ({ body: { content: Buffer.from(t).toString("base64") } });
const at = (p: string) => `/contents/${p}?ref=${HEAD}`;
const receipt = (over: Record<string, unknown> = {}) =>
  b64(JSON.stringify({ pr: 7, runtime: true, migrations: [M454], release_receipt: "01-ops/7-release-receipt.json", ...over }));
const status = (state: string, description: string, login = "SaiSamyukthVemuri") => ({ context: "hone/production-apply", state, description, creator: { login } });
const statusesAt = (sha: string, list: unknown[]) => ({ [`/commits/${sha}/statuses?per_page=100`]: { body: list } });
const GOOD = "applied: 0454 read: 2026-12-11T20:00:00Z";
function pr(files: string[], over: Fixture = {}, migrationText = APPLY_FIRST): Fixture {
  return {
    [`/compare/${BASE}...${HEAD}`]: { body: { files: files.map((filename) => ({ filename, status: "added" })) } },
    [at("docs/production/pending-releases/7.json")]: receipt({ deploy_before_apply: "requires_apply_first", deploy_before_apply_reason: "x" }),
    [at(M454)]: b64(migrationText),
    [at(M453)]: b64(PLAIN),
    ...over,
  };
}
let n = 0;
function gate(fx: Fixture, env: Record<string, string> = {}) {
  const log = path.join(DIR, `log-${n++}`);
  writeFileSync(log, "");
  try {
    const out = execFileSync("bash", ["-c", STEP!.script], {
      env: {
        NODE_ENV: "test", PATH: process.env.PATH ?? "", NODE_OPTIONS: `--import=${pathToFileURL(STUB).href}`, APPLY_FIXTURE: JSON.stringify(fx), APPLY_LOG: log,
        APPLY_EVENT: "pull_request", APPLY_API: "https://api.example", APPLY_REPO: "o/r", APPLY_PR: "7", APPLY_BASE: BASE, APPLY_HEAD: HEAD, APPLY_READ_TOKEN: "t", ...env,
      },
      encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    });
    return { code: 0, out, read: readFileSync(log, "utf8") };
  } catch (e) {
    const x = e as { status?: number; stdout?: string };
    return { code: x.status ?? 1, out: x.stdout ?? "", read: readFileSync(log, "utf8") };
  }
}
const SHIPS = ["lib/export/studio-export.ts", M454, "docs/production/pending-releases/7.json"];
describe("deploy before apply: the production-apply evidence gate", () => {
  it("#2206 reproduced: its receipt had no field, yet the header plus shipped code holds it until the status exists", () => {
    const original = pr(SHIPS, { [at("docs/production/pending-releases/7.json")]: receipt(), ...statusesAt(HEAD, []) });
    const r = gate(original);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/no hone\/production-apply status on a{40}/);
    expect(gate({ ...original, ...statusesAt(HEAD, [status("success", GOOD)]) }).code).toBe(0);
  });
  it("requires_apply_first passes with a trusted success status naming exactly the changed migrations", () => {
    expect(gate({ ...pr(SHIPS), ...statusesAt(HEAD, [status("success", GOOD)]) }).code).toBe(0);
    expect(gate({ ...pr(SHIPS), ...statusesAt(HEAD, [status("success", "applied: 0454 read: 2026-12-11T20:00:00.123Z")]) }).code).toBe(0);
  });
  it("a migration-only PR marked safe merges without a status, even with an apply-first header", () => {
    const fx = pr([M454, "supabase/rollbacks/0454_x.down.sql", "tests/db/x.db.test.ts", "supabase/schema-snapshot.json", "docs/production/pending-releases/7.json"], {
      [at("docs/production/pending-releases/7.json")]: receipt({ deploy_before_apply: "safe", deploy_before_apply_reason: "x" }),
    });
    expect(gate(fx).code).toBe(0);
  });
  it("safe with shipped code passes when no header orders apply-first", () => {
    const fx = pr(SHIPS, { [at("docs/production/pending-releases/7.json")]: receipt({ deploy_before_apply: "safe", deploy_before_apply_reason: "x" }) }, PLAIN);
    expect(gate(fx).code).toBe(0);
  });
  it("a PR without migrations passes, with or without a receipt", () => {
    expect(gate(pr(["app/page.tsx"])).code).toBe(0);
    expect(gate(pr(["docs/production/current-state.md"], { [at("docs/production/pending-releases/7.json")]: false })).code).toBe(0);
  });
  it("not a pull request: nothing to check", () => {
    expect(gate({ __throw: true }, { APPLY_EVENT: "push" }).code).toBe(0);
  });
  it.each([
    ["no status", [], /no hone\/production-apply status/],
    ["a failure status", [status("failure", GOOD)], /is failure, not success/],
    ["a pending status", [status("pending", GOOD)], /is pending, not success/],
    ["an error status", [status("error", GOOD)], /is error, not success/],
    ["a missing version", [status("success", "applied: 0453 read: 2026-12-11T20:00:00Z")], /lists 0453, but this PR needs exactly 0454/],
    ["an extra version", [status("success", "applied: 0453,0454 read: 2026-12-11T20:00:00Z")], /lists 0453,0454, but this PR needs exactly 0454/],
    ["an unparseable description", [status("success", "0454 applied at 20:00")], /description that is not/],
    ["a description without the read time", [status("success", "applied: 0454")], /description that is not/],
    ["a disallowed creator", [status("success", GOOD, "someone-else")], /not trusted/],
    ["a disallowed creator beside a trusted success", [status("success", GOOD), status("success", GOOD, "someone-else")], /not trusted/],
    ["a newest trusted failure over an older success", [status("failure", GOOD), status("success", GOOD)], /is failure, not success/],
    ["another context only", [{ ...status("success", GOOD), context: "hone/other" }], /no hone\/production-apply status/],
  ])("blocks on %s", (_n, list, why) => {
    const r = gate({ ...pr(SHIPS), ...statusesAt(HEAD, list as unknown[]) });
    expect(r.code).toBe(1);
    expect(r.out).toMatch(why as RegExp);
  });
  it("blocks when the only success status is on another SHA", () => {
    const r = gate({ ...pr(SHIPS), ...statusesAt(HEAD, []), ...statusesAt(OTHER, [status("success", GOOD)]) });
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/no hone\/production-apply status on a{40}/);
  });
  it.each([
    ["the compare API fails", { [`/compare/${BASE}...${HEAD}`]: { status: 500, body: {} } }, /returned HTTP 500/],
    ["the statuses API fails", { [`/commits/${HEAD}/statuses?per_page=100`]: { status: 500, body: {} } }, /returned HTTP 500/],
    ["the statuses are not a list", statusesAt(HEAD, { nope: 1 } as unknown as unknown[]), /statuses of a{40} are unreadable/],
    ["the receipt is unreadable", { [at("docs/production/pending-releases/7.json")]: { body: { content: Buffer.from("{").toString("base64") } } }, /7\.json at a{40} is unreadable/],
    ["the receipt is missing while migrations change", { [at("docs/production/pending-releases/7.json")]: false }, /7\.json is missing at a{40}/],
    ["the migration text cannot be read", { [at(M454)]: { status: 500, body: {} } }, /returned HTTP 500/],
  ])("fails closed when %s", (_n, over, why) => {
    const fx: Fixture = { ...pr(SHIPS, { [at("docs/production/pending-releases/7.json")]: receipt({ deploy_before_apply: "safe", deploy_before_apply_reason: "x" }) }), ...statusesAt(HEAD, [status("success", GOOD)]) };
    for (const [k, v] of Object.entries(over)) {
      if (v === false) delete fx[k];
      else fx[k] = v as Fixture[string];
    }
    const r = gate(fx);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(why as RegExp);
  });
  it("fails closed when the network is down", () => {
    const r = gate({ __throw: true });
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/failed: network down/);
  });
  it("a PR that edits its own ledger and migration-state.json still fails without the status, and they are never read", () => {
    const fx = pr([...SHIPS, "docs/production/migration-ledger.md", "docs/production/migration-state.json"], {
      [at("docs/production/migration-ledger.md")]: b64("### The 0454 apply\n0454 APPLIED to production.\n"),
      [at("docs/production/migration-state.json")]: b64(JSON.stringify({ hosted_migration_max: "0454" })),
      ...statusesAt(HEAD, []),
    });
    const r = gate(fx);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/no hone\/production-apply status/);
    expect(r.read).not.toMatch(/migration-ledger|migration-state/);
  });
  it("a diff too large to list falls back to the receipt's migrations and treats the diff as shipping", () => {
    const many = Array.from({ length: 300 }, (_, i) => `lib/f${i}.ts`);
    const fx = pr(many, { [at("docs/production/pending-releases/7.json")]: receipt({ deploy_before_apply: "safe", deploy_before_apply_reason: "x" }) });
    expect(gate({ ...fx, ...statusesAt(HEAD, []) }).out).toMatch(/no hone\/production-apply status/);
    expect(gate({ ...fx, ...statusesAt(HEAD, [status("success", GOOD)]) }).code).toBe(0);
  });
  it("the inline header rule agrees with scripts/deploy-before-apply.mjs on every repository migration", () => {
    const src = /function declaresApplyFirst\(sql\) \{[\s\S]*?\n\}\n/.exec(STEP!.script)?.[0];
    expect(src).toBeTruthy();
    const inline = new Function(`${src}; return declaresApplyFirst;`)() as (s: string) => boolean;
    const dir = path.join(ROOT, "supabase/migrations");
    const files = readdirSync(dir).filter((f) => f.endsWith(".sql"));
    const disagree = files.filter((f) => {
      const t = readFileSync(path.join(dir, f), "utf8");
      return inline(t) !== declaresApplyFirst(t);
    });
    expect(disagree).toEqual([]);
    expect(files.filter((f) => inline(readFileSync(path.join(dir, f), "utf8"))).length).toBeGreaterThanOrEqual(4);
  });
  it("cannot be skipped: the aggregator always runs, the gate step has no condition, and no job needs the aggregator", () => {
    const doc = parse(CI) as { jobs: Record<string, { if?: string; needs?: string | string[]; steps?: Array<{ name?: string; if?: string }> }> };
    expect(doc.jobs["browser-e2e"].if).toBe("always()");
    const step = doc.jobs["browser-e2e"].steps!.find((s) => s.name === "Production apply evidence")!;
    expect(step.if).toBeUndefined();
    const needers = Object.entries(doc.jobs).filter(([, j]) => [j.needs ?? []].flat().includes("browser-e2e")).map(([k]) => k);
    expect(needers).toEqual([]);
  });
});
