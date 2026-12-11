import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
// @ts-expect-error plain .mjs utility without type declarations
import { declaresApplyFirst } from "../../scripts/deploy-before-apply.mjs";
const ROOT = path.resolve(__dirname, "../..");
const parse = (createRequire(path.join(ROOT, "package.json"))("js-yaml") as { load(src: string): unknown }).load;
const WORKFLOW_FILE = ".github/workflows/production-apply-evidence.yml";
const WORKFLOW = readFileSync(path.join(ROOT, WORKFLOW_FILE), "utf8");
type Step = { name?: string; if?: string; uses?: string; env?: Record<string, string>; run?: string };
type Job = { name?: string; if?: string; needs?: unknown; permissions?: unknown; steps: Step[] };
const DOC = parse(WORKFLOW) as { on: Record<string, { types?: string[]; paths?: unknown; branches?: unknown }>; jobs: Record<string, Job> };
const STEP = DOC.jobs.evidence.steps.find((s) => s.name === "Production apply evidence");
if (!STEP?.run || !STEP.run.includes("hone/production-apply")) throw new Error("Production apply evidence step not found");
const PINNED_KEY_LINE = 'const PUBLIC_KEY = "";';
const KEYS = generateKeyPairSync("ed25519");
const STRANGER = generateKeyPairSync("ed25519");
const TEST_KEY_LINE = `const PUBLIC_KEY = "${KEYS.publicKey.export({ format: "der", type: "spki" }).toString("base64")}";`;
if (STEP.run.split(PINNED_KEY_LINE).length !== 2) throw new Error("the pinned PUBLIC_KEY line must appear exactly once");
const SCRIPT = STEP.run.replace(PINNED_KEY_LINE, TEST_KEY_LINE);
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
const signFor = (payload: string, key = KEYS.privateKey) => sign(null, Buffer.from(payload), key).toString("base64url");
const payloadOf = (sha: string, description: string) => {
  const m = /^applied: (\S+) read: (\S+)$/.exec(description);
  return m ? `${sha}|${m[1]}|${m[2]}` : `${sha}|${description}`;
};
const urlWith = (sig: string) => `https://github.com/o/r/commit/${"a".repeat(40)}#sig=${sig}`;
const status = (state: string, description: string, login = "SaiSamyukthVemuri", target_url = urlWith(signFor(payloadOf("a".repeat(40), description)))) =>
  ({ context: "hone/production-apply", state, description, creator: { login }, target_url });
const statusesAt = (sha: string, list: unknown[]) => ({ [`/commits/${sha}/statuses?per_page=100`]: { body: list } });
const GOOD = "applied: 0454 read: 2026-12-11T20:00:00Z";
const MB = "d".repeat(40);
const BASE_MIGRATIONS: Record<string, string> = { "0453_refund_review_per_failure.sql": "blob-0453" };
function trees(commit: string, names: Record<string, string>): Fixture {
  return {
    [`/git/trees/${commit}`]: { body: { tree: [{ path: "app", type: "tree", sha: `${commit}-app` }, { path: "supabase", type: "tree", sha: `${commit}-sb` }] } },
    [`/git/trees/${commit}-sb`]: { body: { tree: [{ path: "migrations", type: "tree", sha: `${commit}-m` }, { path: "config.toml", type: "blob", sha: "cfg" }] } },
    [`/git/trees/${commit}-m`]: { body: { tree: Object.entries(names).map(([p, sha]) => ({ path: p, type: "blob", sha })) } },
  };
}
function pr(files: string[], over: Fixture = {}, migrationText = APPLY_FIRST, base: Record<string, string> = BASE_MIGRATIONS): Fixture {
  const head = { ...base };
  for (const f of files) if (/^supabase\/migrations\/[^/]+\.sql$/.test(f)) head[path.basename(f)] = `blob-new-${path.basename(f)}`;
  return {
    [`/compare/${BASE}...${HEAD}`]: { body: { merge_base_commit: { sha: MB }, files: files.map((filename) => ({ filename, status: "added" })) } },
    ...trees(MB, base),
    ...trees(HEAD, head),
    [at("docs/production/pending-releases/7.json")]: receipt({ deploy_before_apply: "requires_apply_first", deploy_before_apply_reason: "x" }),
    [at(M454)]: b64(migrationText),
    [at(M453)]: b64(PLAIN),
    ...over,
  };
}
let n = 0;
function gate(fx: Fixture, env: Record<string, string> = {}, script = SCRIPT) {
  const log = path.join(DIR, `log-${n++}`);
  writeFileSync(log, "");
  try {
    const out = execFileSync("bash", ["-c", script], {
      env: {
        NODE_ENV: "test", PATH: process.env.PATH ?? "", NODE_OPTIONS: `--import=${pathToFileURL(STUB).href}`, APPLY_FIXTURE: JSON.stringify(fx), APPLY_LOG: log,
        APPLY_API: "https://api.example", APPLY_REPO: "o/r", APPLY_PR: "7", APPLY_BASE: BASE, APPLY_HEAD: HEAD, APPLY_READ_TOKEN: "t", ...env,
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
  it("#2206 reproduced: its receipt had no field, yet its apply-first header holds it until the status exists", () => {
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
  const SAFE = { [at("docs/production/pending-releases/7.json")]: receipt({ deploy_before_apply: "safe", deploy_before_apply_reason: "x" }) };
  const MIGRATION_ONLY = [M454, "supabase/rollbacks/0454_x.down.sql", "tests/db/x.db.test.ts", "supabase/schema-snapshot.json", "docs/production/pending-releases/7.json"];
  it("split PR A: a migration-only PR whose header orders apply-first is held without the status, even when marked safe", () => {
    const r = gate({ ...pr(MIGRATION_ONLY, SAFE), ...statusesAt(HEAD, []) });
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/no hone\/production-apply status on a{40}: 0454 must be applied/);
    expect(gate({ ...pr(MIGRATION_ONLY, SAFE), ...statusesAt(HEAD, [status("success", GOOD)]) }).code).toBe(0);
  });
  it("split PR B: an app PR with no migration passes, because its base can only hold 0454 after A's apply", () => {
    const merged = { ...BASE_MIGRATIONS, "0454_export_client_intake_forms.sql": "blob-new-0454_export_client_intake_forms.sql" };
    const r = gate({ ...pr(["lib/export/studio-export.ts"], { [at("docs/production/pending-releases/7.json")]: receipt({ migrations: [] }) }, APPLY_FIRST, merged), ...statusesAt(HEAD, []) });
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/adds or changes no migration/);
  });
  it("a backward-compatible migration without an apply-first header may be safe and merge before any apply", () => {
    expect(gate({ ...pr(MIGRATION_ONLY, SAFE, PLAIN), ...statusesAt(HEAD, []) }).code).toBe(0);
  });
  it("safe with shipped code passes when no header orders apply-first", () => {
    const fx = pr(SHIPS, { [at("docs/production/pending-releases/7.json")]: receipt({ deploy_before_apply: "safe", deploy_before_apply_reason: "x" }) }, PLAIN);
    expect(gate(fx).code).toBe(0);
  });
  it("a PR without migrations passes, with or without a receipt", () => {
    expect(gate(pr(["app/page.tsx"])).code).toBe(0);
    expect(gate(pr(["docs/production/current-state.md"], { [at("docs/production/pending-releases/7.json")]: false })).code).toBe(0);
    expect(gate(pr(["app/page.tsx"])).out).toMatch(/adds or changes no migration/);
  });
  it.each([["no PR number", { APPLY_PR: "" }], ["no head", { APPLY_HEAD: "" }], ["no base", { APPLY_BASE: "x" }]])("fails closed with %s", (_n, env) => {
    const r = gate({ __throw: true }, env);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/cannot identify the pull request/);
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
  it("lists migrations from the trees with no file-count limit: an edited migration counts, a deleted one does not", () => {
    const edited = { ...pr([]), ...trees(HEAD, { "0453_refund_review_per_failure.sql": "blob-edited" }), ...statusesAt(HEAD, []) };
    expect(gate(edited).out).toMatch(/0453 must be applied/);
    const deleted = { ...pr([]), ...trees(HEAD, {}), ...statusesAt(HEAD, []) };
    expect(gate(deleted).out).toMatch(/adds or changes no migration/);
    const many = Array.from({ length: 400 }, (_, i) => `lib/f${i}.ts`);
    const big = { ...pr([...many, M454], { [`/compare/${BASE}...${HEAD}`]: { body: { merge_base_commit: { sha: MB } } } }), ...statusesAt(HEAD, []) };
    expect(gate(big).out).toMatch(/0454 must be applied/);
  });
  it.each([
    ["a truncated migrations tree", { [`/git/trees/${HEAD}-m`]: { body: { tree: [], truncated: true } } }, /the migrations tree .* is unreadable/],
    ["a truncated root tree", { [`/git/trees/${HEAD}`]: { body: { tree: [{ path: "app", type: "tree", sha: "x" }], truncated: true } } }, /the tree a{40} is unreadable/],
    ["no merge base", { [`/compare/${BASE}...${HEAD}`]: { body: { files: [] } } }, /no merge base/],
    ["a tree API error", { [`/git/trees/${MB}`]: { status: 500, body: {} } }, /returned HTTP 500/],
  ])("fails closed on %s", (_n, over, why) => {
    const r = gate({ ...pr([M454], over as Fixture), ...statusesAt(HEAD, [status("success", GOOD)]) });
    expect(r.code).toBe(1);
    expect(r.out).toMatch(why as RegExp);
  });
  it("the inline header rule agrees with scripts/deploy-before-apply.mjs on every repository migration", () => {
    const src = /function declaresApplyFirst\(sql\) \{[\s\S]*?\n\}\n/.exec(SCRIPT)?.[0];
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
  const FORGED = (target_url: unknown, description = GOOD, login = "SaiSamyukthVemuri") => [{ ...status("success", description, login), target_url }];
  it.each([
    ["no target_url", FORGED(undefined), /carries no signature/],
    ["a target_url without a signature", FORGED(`https://github.com/o/r/commit/${HEAD}`), /carries no signature/],
    ["a malformed signature", FORGED(urlWith("x".repeat(20))), /carries no signature/],
    ["a signature outside the fragment", FORGED(`https://github.com/o/r/commit/${HEAD}?sig=${signFor(payloadOf(HEAD, GOOD))}`), /carries no signature/],
    ["a signature after other fragment text", FORGED(`https://github.com/o/r/commit/${HEAD}#x&sig=${signFor(payloadOf(HEAD, GOOD))}`), /carries no signature/],
    ["a non-https target_url", FORGED(`http://github.com/o/r/commit/${HEAD}#sig=${signFor(payloadOf(HEAD, GOOD))}`), /carries no signature/],
    ["a signature by another key", FORGED(urlWith(signFor(payloadOf(HEAD, GOOD), STRANGER.privateKey))), /does not verify/],
    ["a signature for another SHA", FORGED(urlWith(signFor(payloadOf(OTHER, GOOD)))), /does not verify/],
    ["a signature for another version set", FORGED(urlWith(signFor(`${HEAD}|0453,0454|2026-12-11T20:00:00Z`))), /does not verify/],
    ["a tampered read time", FORGED(urlWith(signFor(payloadOf(HEAD, GOOD))), "applied: 0454 read: 2026-12-12T20:00:00Z"), /does not verify/],
    ["a signature of random bytes", FORGED(urlWith(Buffer.alloc(64, 7).toString("base64url"))), /does not verify/],
  ])("forgery: a trusted creator's success status with %s is refused", (_n, list, why) => {
    const r = gate({ ...pr(SHIPS), ...statusesAt(HEAD, list) });
    expect(r.code).toBe(1);
    expect(r.out).toMatch(why);
  });
  it("forgery: a valid signature over the exact head, versions and read time passes", () => {
    const r = gate({ ...pr(SHIPS), ...statusesAt(HEAD, [status("success", GOOD)]) });
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/lists 0454 \(read 2026-12-11T20:00:00Z\), signed/);
  });
  it("versions must already be sorted and unique in the description, so the signed text is the text checked", () => {
    const two = pr([...SHIPS, "supabase/migrations/0455_more.sql"], { [at("supabase/migrations/0455_more.sql")]: b64(PLAIN) });
    expect(gate({ ...two, ...statusesAt(HEAD, [status("success", "applied: 0454,0455 read: 2026-12-11T20:00:00Z")]) }).code).toBe(0);
    const r = gate({ ...two, ...statusesAt(HEAD, [status("success", "applied: 0455,0454 read: 2026-12-11T20:00:00Z")]) });
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/lists 0455,0454, but this PR needs exactly 0454,0455/);
  });
  it("the shipped placeholder key holds every apply-first PR and still passes a PR with nothing to hold", () => {
    const shipped = STEP!.run!;
    const r = gate({ ...pr(SHIPS), ...statusesAt(HEAD, [status("success", GOOD)]) }, {}, shipped);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/no production-apply public key is pinned/);
    expect(gate(pr(["app/page.tsx"]), {}, shipped).code).toBe(0);
  });
  it("its definition comes from the base branch: pull_request_target only, every PR event including a retarget, no path filter", () => {
    expect(Object.keys(DOC.on)).toEqual(["pull_request_target"]);
    expect(DOC.on.pull_request_target.types).toEqual(["opened", "synchronize", "reopened", "ready_for_review", "edited"]);
    expect(DOC.on.pull_request_target.paths).toBeUndefined();
    expect(DOC.on.pull_request_target.branches).toBeUndefined();
  });
  it("cannot be skipped: one unconditional job with one unconditional step, and nothing else", () => {
    expect(Object.keys(DOC.jobs)).toEqual(["evidence"]);
    const job = DOC.jobs.evidence;
    expect(job.name).toBe("production apply evidence");
    expect(job.if).toBeUndefined();
    expect(job.needs).toBeUndefined();
    expect(job.steps).toHaveLength(1);
    expect(STEP!.if).toBeUndefined();
  });
  it("no pull_request workflow carries the gate, so no PR-controlled copy decides it", () => {
    const dir = path.join(ROOT, ".github/workflows");
    const carriers = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f) && JSON.stringify(parse(readFileSync(path.join(dir, f), "utf8"))).includes("hone/production-apply"));
    expect(carriers).toEqual(["production-apply-evidence.yml"]);
  });
});
