import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
// @ts-expect-error plain .mjs utility without type declarations
import { declaresApplyFirst, declaresAppIndependent, ORDER_RULE_CUTOFF } from "../../scripts/deploy-before-apply.mjs";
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
const INDEPENDENT = "-- Backfill.\n-- ORDER: app-independent (only the database uses what it changes; no app code reads or writes it, now or later)\n\nbegin;\n";
const DIR = mkdtempSync(path.join(tmpdir(), "apply-evidence-"));
const STUB = path.join(DIR, "stub.mjs");
writeFileSync(STUB, `import { appendFileSync, readFileSync } from "node:fs";
const fx = JSON.parse(readFileSync(process.env.APPLY_FIXTURE, "utf8"));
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
const BLOB_OF: Record<string, string> = {
  "docs/production/pending-releases/7.json": "receipt-7",
  "supabase/migrations/0454_export_client_intake_forms.sql": "blob-new-0454_export_client_intake_forms.sql",
  "supabase/migrations/0453_refund_review_per_failure.sql": "blob-0453",
};
const at = (p: string) => `/git/blobs/${BLOB_OF[p] ?? `blob-new-${path.basename(p)}`}`;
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
    [`/git/trees/${commit}`]: { body: { tree: [{ path: "app", type: "tree", sha: `${commit}-app` }, { path: "docs", type: "tree", sha: `${commit}-docs` }, { path: "supabase", type: "tree", sha: `${commit}-sb` }] } },
    [`/git/trees/${commit}-docs`]: { body: { tree: [{ path: "production", type: "tree", sha: `${commit}-prod` }] } },
    [`/git/trees/${commit}-prod`]: { body: { tree: [{ path: "pending-releases", type: "tree", sha: `${commit}-pr` }] } },
    [`/git/trees/${commit}-pr`]: { body: { tree: commit === HEAD ? [{ path: "7.json", type: "blob", sha: "receipt-7" }] : [] } },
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
function gate(input: Fixture, env: Record<string, string> = {}, script = SCRIPT) {
  const fx: Fixture = { ...input };
  if (!(at("docs/production/pending-releases/7.json") in fx) && `/git/trees/${HEAD}-pr` in fx) fx[`/git/trees/${HEAD}-pr`] = { body: { tree: [] } };
  const log = path.join(DIR, `log-${n}`);
  const fixture = path.join(DIR, `fixture-${n++}.json`);
  writeFileSync(log, "");
  writeFileSync(fixture, JSON.stringify(fx));
  try {
    const out = execFileSync("bash", ["-c", script], {
      env: {
        NODE_ENV: "test", PATH: process.env.PATH ?? "", NODE_OPTIONS: `--import=${pathToFileURL(STUB).href}`, APPLY_FIXTURE: fixture, APPLY_LOG: log,
        APPLY_EVENT: "pull_request_target", APPLY_API: "https://api.example", APPLY_REPO: "o/r", APPLY_PR: "7", APPLY_BASE: BASE, APPLY_HEAD: HEAD, APPLY_READ_TOKEN: "t", ...env,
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
  it("an app-independent migration may be safe and merge before any apply", () => {
    expect(gate({ ...pr(MIGRATION_ONLY, SAFE, INDEPENDENT), ...statusesAt(HEAD, []) }).code).toBe(0);
  });
  it("safe with shipped code passes when the new migration says app-independent", () => {
    const fx = pr(SHIPS, { [at("docs/production/pending-releases/7.json")]: receipt({ deploy_before_apply: "safe", deploy_before_apply_reason: "x" }) }, INDEPENDENT);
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
    const edited = { ...pr([]), ...trees(HEAD, { "0453_refund_review_per_failure.sql": "blob-edited" }), "/git/blobs/blob-edited": b64(APPLY_FIRST), ...statusesAt(HEAD, []) };
    expect(gate(edited).out).toMatch(/0453 must be applied/);
    const deleted = { ...pr([]), ...trees(HEAD, {}), ...statusesAt(HEAD, []) };
    expect(gate(deleted).out).toMatch(/adds or changes no migration/);
    const many = Array.from({ length: 400 }, (_, i) => `lib/f${i}.ts`);
    const big = { ...pr([...many, M454], { [`/compare/${BASE}...${HEAD}`]: { body: { merge_base_commit: { sha: MB } } } }), ...statusesAt(HEAD, []) };
    expect(gate(big).out).toMatch(/0454 must be applied/);
  });
  it.each([
    ["a truncated migrations tree", { [`/git/trees/${HEAD}-m`]: { body: { tree: [], truncated: true } } }, /the tree a{40}-m is unreadable/],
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
  it("the inline app-independent rule agrees with scripts/deploy-before-apply.mjs", () => {
    const src = /function declaresApplyFirst\(sql\) \{[\s\S]*?\n\}\nfunction declaresAppIndependent\(sql\) \{[\s\S]*?\n\}\n/.exec(SCRIPT)?.[0];
    expect(src).toBeTruthy();
    const inline = new Function(`${src}; return declaresAppIndependent;`)() as (s: string) => boolean;
    const corpus = [INDEPENDENT, PLAIN, APPLY_FIRST, "-- ORDER: application-independent\nbegin;", "-- ORDER : App Independent, additive\nbegin;", "-- app-independent, no label\nbegin;",
      "-- ORDER: app-independent\n-- ORDER: apply this BEFORE the application change ships\nbegin;", "begin;\n-- ORDER: app-independent\n", "-- ORDER: not app-independent\nbegin;"];
    expect(corpus.map((t) => inline(t))).toEqual(corpus.map((t) => declaresAppIndependent(t)));
    expect(corpus.map((t) => inline(t))).toEqual([true, false, false, true, true, false, false, false, false]);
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
    const two = pr([...SHIPS, "supabase/migrations/0455_more.sql"], { [at("supabase/migrations/0455_more.sql")]: b64(INDEPENDENT) });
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
  it("its definition comes from the base branch on every PR event including a retarget, and from main's own file after a merge", () => {
    expect(Object.keys(DOC.on)).toEqual(["pull_request_target", "push"]);
    expect(DOC.on.push).toEqual({ branches: ["main"] });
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
  it("reads files by blob SHA, so a migration over 1 MB is still read and still holds the PR", () => {
    const big = APPLY_FIRST + "-- filler\n".repeat(130_000);
    expect(big.length).toBeGreaterThan(1_100_000);
    const r = gate({ ...pr(SHIPS, { [at(M454)]: b64(big) }), ...statusesAt(HEAD, []) });
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/0454 must be applied/);
    expect(r.read).not.toMatch(/\/contents\//);
  });
  const M455 = "supabase/migrations/0455_backfill.sql";
  const SAFE455 = { [at("docs/production/pending-releases/7.json")]: receipt({ migrations: [M455], deploy_before_apply: "safe", deploy_before_apply_reason: "x" }) };
  it("the cutoff is pinned once in the gate and equals the helper's", () => {
    expect(SCRIPT.match(/^const ORDER_RULE_CUTOFF = "([0-9]{4})";$/gm)).toEqual([`const ORDER_RULE_CUTOFF = "${ORDER_RULE_CUTOFF}";`]);
  });
  it("a new migration above the cutoff without an ORDER header fails", () => {
    const fx = { ...pr([M455], SAFE455), [at(M455)]: b64(PLAIN), ...statusesAt(HEAD, []) };
    const r = gate(fx);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/"0455_backfill\.sql" has no ORDER header.*app-independent \(only the database uses what it changes/);
  });
  it("an edit to an unapplied migration above the cutoff that strips its header is refused, though the file is already on main", () => {
    const base = { ...BASE_MIGRATIONS, "0455_backfill.sql": "blob-455-old" };
    const fx = { ...pr([], SAFE455, APPLY_FIRST, base), ...trees(HEAD, { ...base, "0455_backfill.sql": "blob-455-stripped" }), "/git/blobs/blob-455-stripped": b64(PLAIN), ...statusesAt(HEAD, []) };
    const r = gate(fx);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/"0455_backfill\.sql" has no ORDER header/);
  });
  it("a NEW header-less migration in a free slot at or below the cutoff is refused", () => {
    const M448 = "supabase/migrations/0448_late_slot.sql";
    const fx = { ...pr([M448], { [at("docs/production/pending-releases/7.json")]: receipt({ migrations: [M448], deploy_before_apply: "safe", deploy_before_apply_reason: "x" }) }), [at(M448)]: b64(PLAIN), ...statusesAt(HEAD, []) };
    const r = gate(fx);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/"0448_late_slot\.sql" has no ORDER header/);
  });
  it("an edit to a migration at or below the cutoff that already exists at the merge base stays exempt", () => {
    const edited = { ...pr([]), ...trees(HEAD, { "0453_refund_review_per_failure.sql": "blob-edited" }), "/git/blobs/blob-edited": b64(PLAIN), [at("docs/production/pending-releases/7.json")]: receipt({ migrations: ["supabase/migrations/0453_refund_review_per_failure.sql"], deploy_before_apply: "safe", deploy_before_apply_reason: "x" }) };
    expect(gate(edited).code).toBe(0);
    const base454 = { ...BASE_MIGRATIONS, "0454_export_client_intake_forms.sql": "blob-454-old" };
    expect(gate({ ...pr(SHIPS, { [at("docs/production/pending-releases/7.json")]: receipt({ deploy_before_apply: "safe", deploy_before_apply_reason: "x" }) }, PLAIN, base454), ...statusesAt(HEAD, []) }).code).toBe(0);
  });
  it("migration names reach the log JSON-escaped, so a newline in a name cannot start a workflow command", () => {
    const evil = "0455_x\n::warning::injected.sql";
    const fx: Fixture = { ...pr([]), ...trees(HEAD, { ...BASE_MIGRATIONS, [evil]: "blob-evil" }), "/git/blobs/blob-evil": b64(INDEPENDENT) };
    delete fx[at("docs/production/pending-releases/7.json")];
    const r = gate(fx);
    expect(r.code).toBe(1);
    expect(r.out.split("\n").some((l) => l.startsWith("::warning::"))).toBe(false);
  });
});

const BEFORE = "e".repeat(40);
const AFTER = "f".repeat(40);
const C1 = "1".repeat(40);
function push(prFixture: Fixture, over: Fixture = {}, pulls: unknown[] = [{ number: 7, merged_at: "2026-12-12T01:00:00Z", base: { ref: "main", sha: BASE }, head: { sha: HEAD } }]): Fixture {
  const after: Record<string, string> = { ...BASE_MIGRATIONS, "0454_export_client_intake_forms.sql": "blob-new-0454_export_client_intake_forms.sql" };
  return {
    ...prFixture,
    [`/compare/${BEFORE}...${AFTER}`]: { body: { merge_base_commit: { sha: BEFORE }, total_commits: 1, commits: [{ sha: C1 }] } },
    ...trees(BEFORE, BASE_MIGRATIONS),
    ...trees(AFTER, after),
    [`/commits/${C1}/pulls`]: { body: pulls },
    ...over,
  };
}
const PUSH_ENV = { APPLY_EVENT: "push", APPLY_BEFORE: BEFORE, APPLY_AFTER: AFTER, APPLY_PR: "", APPLY_BASE: "", APPLY_HEAD: "" };
describe("deploy before apply: the post-merge detector on push to main", () => {
  it("a merged apply-first PR whose head carries a valid signed status passes", () => {
    const r = gate(push({ ...pr(SHIPS), ...statusesAt(HEAD, [status("success", GOOD)]) }), PUSH_ENV);
    expect(r.out).toMatch(/post-merge: #7 .*signed/);
    expect(r.code).toBe(0);
  });
  it.each([
    ["no status", []],
    ["an unsigned status", [{ ...status("success", GOOD), target_url: `https://github.com/o/r/commit/${HEAD}` }]],
    ["a status signed by another key", [{ ...status("success", GOOD), target_url: urlWith(signFor(payloadOf(HEAD, GOOD), STRANGER.privateKey)) }]],
  ])("a merged apply-first PR with %s fails the production run loudly", (_n, list) => {
    const r = gate(push({ ...pr(SHIPS), ...statusesAt(HEAD, list) }), PUSH_ENV);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/::error title=hone\/production-apply::post-merge: #7/);
  });
  it("a push without migrations passes without reading any PR", () => {
    const r = gate(push({}, { ...trees(AFTER, BASE_MIGRATIONS) }), PUSH_ENV);
    expect(r.code).toBe(0);
    expect(r.read).not.toMatch(/\/pulls/);
  });
  it("an apply-first migration pushed without a merged PR fails", () => {
    const r = gate(push({ ...pr(SHIPS), ...statusesAt(HEAD, [status("success", GOOD)]) }, {}, []), PUSH_ENV);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/"0454_export_client_intake_forms\.sql" reached main without a verified PR/);
  });
  it.each([
    ["a new branch (no before commit)", { APPLY_BEFORE: "0".repeat(40) }, { [`/compare/${"0".repeat(40)}...${AFTER}`]: { body: { total_commits: 1, commits: [{ sha: C1 }] } }, ...trees("0".repeat(40), {}) }, /cannot identify the pushed range/],
    ["more commits than one compare page", {}, { [`/compare/${BEFORE}...${AFTER}`]: { body: { merge_base_commit: { sha: BEFORE }, total_commits: 300, commits: [{ sha: C1 }] } } }, /too long to re-verify/],
    ["a PR lookup error", {}, { [`/commits/${C1}/pulls`]: { status: 500, body: {} } }, /pulls returned HTTP 500/],
  ])("fails closed on %s", (_n, env, over, why) => {
    const r = gate(push({ ...pr(SHIPS), ...statusesAt(HEAD, [status("success", GOOD)]) }, over as Fixture), { ...PUSH_ENV, ...env });
    expect(r.code).toBe(1);
    expect(r.out).toMatch(why);
  });
  it("an unknown event fails closed", () => {
    expect(gate({ __throw: true }, { APPLY_EVENT: "workflow_dispatch" }).code).toBe(1);
  });
});

describe("deploy before apply: no other workflow can answer to the check's name", () => {
  const NAME = "production apply evidence";
  const norm = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim().toLowerCase();
  // Expression-built names are refused unless listed here byte for byte; each listed one starts with a fixed literal that cannot become the check's name.
  const EXPRESSION_NAMES = new Set([
    "browser shard ${{ matrix.shard }} (${{ needs.changes.outputs.browser_extended == 'true' && 'extended' || 'targeted' }})",
    "full matrix (${{ matrix.lane }})",
  ]);
  function impostors(docs: Array<[string, unknown]>): string[] {
    const out: string[] = [];
    for (const [file, doc] of docs) {
      if (file === "production-apply-evidence.yml") continue;
      const jobs = (doc as { jobs?: Record<string, { name?: unknown }> })?.jobs ?? {};
      for (const [key, job] of Object.entries(jobs)) {
        if (norm(key).includes(NAME) || norm(job?.name).includes(NAME) || norm(key.replace(/[-_]/g, " ")).includes(NAME) || (String(job?.name ?? "").includes("${{") && !EXPRESSION_NAMES.has(String(job?.name)))) out.push(`${file}: ${key}`);
      }
    }
    return out;
  }
  const dir = path.join(ROOT, ".github/workflows");
  const real = (): Array<[string, unknown]> => readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)).map((f) => [f, parse(readFileSync(path.join(dir, f), "utf8"))]);
  it("the real workflow directory has the name only in the evidence workflow", () => {
    expect(impostors(real())).toEqual([]);
    expect(real().filter(([f]) => f === "production-apply-evidence.yml")).toHaveLength(1);
  });
  it.each([
    ["a job named like the check", { jobs: { fake: { name: "Production  Apply Evidence", "runs-on": "x", steps: [] } } }],
    ["a job keyed like the check", { jobs: { "production-apply-evidence": { "runs-on": "x", steps: [] } } }],
    ["a job whose name is built by an expression", { jobs: { fake: { name: "production ${{ 'apply' }} evidence", "runs-on": "x", steps: [] } } }],
    ["a matrix-named job", { jobs: { fake: { name: "${{ matrix.n }}", strategy: { matrix: { n: ["production apply evidence"] } }, "runs-on": "x", steps: [] } } }],
  ])("RED control: %s in a pull_request workflow is refused", (_n, doc) => {
    expect(impostors([...real(), ["ci.yml", doc]])).toEqual(["ci.yml: " + Object.keys(doc.jobs)[0]]);
  });
});

describe("deploy before apply: the signing setup requires confirmation on every key access", () => {
  const doc = readFileSync(path.join(ROOT, "docs/engineering/production-apply-signing.md"), "utf8");
  it("the key is stored with an empty trusted-application list, and setup tells the owner to stop without a prompt", () => {
    expect(doc).toMatch(/add-generic-password -a \$\{ACCOUNT\} -s \$\{SERVICE\} -T "" -w \$\{der\}/);
    expect(doc).not.toMatch(/Optional hardening/);
    expect(doc).toMatch(/UNVERIFIED-ON-MAC/);
    expect(doc).toMatch(/no dialog appears.*stop/is);
  });
  it("the doc no longer claims a PR cannot replace the gate, or that old signatures stop verifying", () => {
    const sources = [doc, readFileSync(path.join(ROOT, "CLAUDE.md"), "utf8"), readFileSync(path.join(ROOT, ".github/workflows/production-apply-evidence.yml"), "utf8"), readFileSync(path.join(ROOT, "docs/engineering/proposals/production-apply-evidence-rulesets.md"), "utf8")].join("\n");
    expect(sources).not.toMatch(/cannot (?:edit|change), weaken or delete the gate|a PR cannot change the gate|stop verifying once/i);
    expect(sources).toMatch(/retarget/i);
    expect(sources, "push runs use the merged commit's file, not main's").not.toMatch(/main's own (?:file|definition)/i);
    expect(sources).toMatch(/merged commit's (?:copy of (?:this|the) )?(?:file|workflow)/i);
  });
});
