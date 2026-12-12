import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
// @ts-expect-error plain .mjs utility without type declarations
import { checkDeployFields, declaresApplyFirst, declaresAppIndependent, ORDER_RULE_CUTOFF } from "../../scripts/deploy-before-apply.mjs";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
const ROOT = path.resolve(__dirname, "../..");
const RECORD_ONLY = /^docs\/production\//;
const MIGRATION = /^supabase\/migrations\//;
const KEYS = new Set(["pr", "runtime", "migrations", "release_receipt", "deploy_before_apply", "deploy_before_apply_reason"]);
export type Verdict = { ok: true } | { ok: false; reason: string };
type MigrationText = (p: string) => string | null;
export function isRecordOnly(changed: string[]): boolean {
  return changed.length > 0 && changed.every((f) => RECORD_ONLY.test(f));
}
export function checkPrReceipt(pr: number, changed: string[], text: string | null, migrationText: MigrationText = () => null, isNew: (p: string) => boolean = () => false): Verdict {
  if (isRecordOnly(changed)) return { ok: true };
  const file = `docs/production/pending-releases/${pr}.json`;
  if (text === null) {
    return { ok: false, reason: `${file} is missing: a PR that is not record-only must carry its release receipt` };
  }
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return { ok: false, reason: `${file} is not valid JSON` };
  }
  if (typeof v !== "object" || v === null || Array.isArray(v)) return { ok: false, reason: `${file} is not a JSON object` };
  const o = v as Record<string, unknown>;
  const extra = Object.keys(o).filter((k) => !KEYS.has(k));
  if (extra.length) return { ok: false, reason: `${file} has unknown key(s) ${JSON.stringify(extra)}` };
  if (o.pr !== pr) return { ok: false, reason: `${file} says pr ${JSON.stringify(o.pr)}, expected ${pr}` };
  if (typeof o.runtime !== "boolean") return { ok: false, reason: `${file}: runtime must be true or false` };
  if (!Array.isArray(o.migrations) || !o.migrations.every((m) => typeof m === "string")) {
    return { ok: false, reason: `${file}: migrations must be an array of paths` };
  }
  if (o.release_receipt !== `01-ops/${pr}-release-receipt.json`) {
    return { ok: false, reason: `${file}: release_receipt must be 01-ops/${pr}-release-receipt.json` };
  }
  const declared = [...(o.migrations as string[])].sort();
  const actual = changed.filter((f) => MIGRATION.test(f)).sort();
  if (JSON.stringify(declared) !== JSON.stringify(actual)) {
    return {
      ok: false,
      reason: `${file}: migrations ${JSON.stringify(declared)} must equal the migration paths this PR changes ${JSON.stringify(actual)}`,
    };
  }
  return checkDeployFields(file, o, declared, { migrationText, isNew }) as Verdict;
}
const good = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ pr: 7, runtime: true, migrations: [], release_receipt: "01-ops/7-release-receipt.json", ...over });
const APP = ["app/page.tsx"];
describe("G1: PR-time pending-release receipt", () => {
  it("record-only PRs need no receipt", () => {
    expect(checkPrReceipt(7, ["docs/production/current-state.md"], null)).toEqual({ ok: true });
    expect(checkPrReceipt(7, ["docs/production/pending-releases/3.json"], null)).toEqual({ ok: true });
  });
  it("a well-formed receipt passes, with and without migrations", () => {
    expect(checkPrReceipt(7, APP, good())).toEqual({ ok: true });
    const m = "supabase/migrations/0300_x.sql";
    expect(checkPrReceipt(7, [...APP, m], good({ migrations: [m], deploy_before_apply: "safe", deploy_before_apply_reason: "Additive." }))).toEqual({ ok: true });
  });
  it("N1: a non-record PR with no receipt fails", () => {
    const v = checkPrReceipt(7, APP, null);
    expect(v.ok).toBe(false);
    expect(v.ok === false && v.reason).toMatch(/pending-releases\/7\.json is missing/);
  });
  it("N1b: docs outside docs/production/ is not record-only", () => {
    expect(checkPrReceipt(7, ["docs/09_DATABASE_AND_RLS.md"], null).ok).toBe(false);
    expect(checkPrReceipt(7, ["docs/production/a.md", "README.md"], null).ok).toBe(false);
  });
  it.each([
    ["not JSON", "{"],
    ["an array", "[]"],
    ["a wrong pr", good({ pr: 8 })],
    ["a string pr", good({ pr: "7" })],
    ["a non-boolean runtime", good({ runtime: "true" })],
    ["a missing runtime", JSON.stringify({ pr: 7, migrations: [], release_receipt: "01-ops/7-release-receipt.json" })],
    ["non-array migrations", good({ migrations: "none" })],
    ["a wrong release_receipt", good({ release_receipt: "01-ops/8-release-receipt.json" })],
    ["an unknown key", good({ extra: 1 })],
    ["a merge key (late receipts are post-merge only)", good({ merge: "a".repeat(40) })],
  ])("N2: %s fails", (_n, text) => {
    expect(checkPrReceipt(7, APP, text).ok).toBe(false);
  });
  it("N3: migrations that disagree with the diff fail, both ways", () => {
    const m = "supabase/migrations/0300_x.sql";
    expect(checkPrReceipt(7, [...APP, m], good()).ok).toBe(false);
    expect(checkPrReceipt(7, APP, good({ migrations: [m] })).ok).toBe(false);
  });
  const M454 = "supabase/migrations/0454_export_client_intake_forms.sql";
  const APPLY_FIRST = "-- Export map.\n--\n-- ORDER: apply this BEFORE the application change that writes the file ships; an app that exports the file against the old map fails.\n\nbegin;\n";
  const PLAIN = "-- Additive column.\n\nbegin;\n-- ORDER: apply this BEFORE the application change ships\n";
  const text = (t: string | null) => () => t;
  const r454 = (over: Record<string, unknown> = {}) => good({ migrations: [M454], ...over });
  const why = { deploy_before_apply_reason: "The export writes a file the old audit map refuses." };
  const SHIPS = ["lib/export/studio-export.ts", M454];
  describe("deploy before apply: records pre-flight (fields and header)", () => {
    it("#2206 reproduced: its receipt (no field) and a safe receipt both fail while it ships the export", () => {
      expect(checkPrReceipt(7, SHIPS, r454(), text(APPLY_FIRST)).ok).toBe(false);
      const v = checkPrReceipt(7, SHIPS, r454({ deploy_before_apply: "safe", ...why }), text(APPLY_FIRST));
      expect(v.ok === false && v.reason).toMatch(/must be "requires_apply_first"/);
    });
    it("requires_apply_first passes pre-flight before the apply, so every lane runs before it", () => {
      expect(checkPrReceipt(7, SHIPS, r454({ deploy_before_apply: "requires_apply_first", ...why }), text(APPLY_FIRST))).toEqual({ ok: true });
    });
    it("split PRs: a migration-only PR with an apply-first header may not be safe, so it cannot merge before its apply", () => {
      const v = checkPrReceipt(7, [M454, "tests/db/x.db.test.ts", "supabase/rollbacks/0454_x.down.sql"], r454({ deploy_before_apply: "safe", ...why }), text(APPLY_FIRST));
      expect(v.ok === false && v.reason).toMatch(/must be "requires_apply_first"/);
      expect(v.ok === false && v.reason).not.toMatch(/split/);
      expect(checkPrReceipt(7, [M454, "tests/db/x.db.test.ts"], r454({ deploy_before_apply: "requires_apply_first", ...why }), text(APPLY_FIRST))).toEqual({ ok: true });
    });
    it("a backward-compatible migration without an apply-first header may be safe and merge first", () => {
      expect(checkPrReceipt(7, [M454, "tests/db/x.db.test.ts"], r454({ deploy_before_apply: "safe", ...why }), text(PLAIN))).toEqual({ ok: true });
    });
    it("safe passes with shipping code when no header orders apply-first", () => {
      expect(checkPrReceipt(7, SHIPS, r454({ deploy_before_apply: "safe", ...why }), text(PLAIN))).toEqual({ ok: true });
    });
    const INDEPENDENT = "-- Backfill.\n-- ORDER: app-independent (only the database uses what it changes; no app code reads or writes it, now or later)\n\nbegin;\n";
    const M455 = "supabase/migrations/0455_backfill.sql";
    const r455 = (over: Record<string, unknown> = {}) => good({ migrations: [M455], ...over });
    it("the cutoff is pinned at the repository max when the rule landed", () => {
      expect(ORDER_RULE_CUTOFF).toBe("0454");
    });
    it("a migration above the cutoff must state its order: a header-less one fails, naming both canonical spellings", () => {
      const v = checkPrReceipt(7, [M455, "tests/db/x.db.test.ts"], r455({ deploy_before_apply: "safe", ...why }), text(PLAIN.split("begin;")[0]));
      expect(v.ok === false && v.reason).toMatch(/0455_backfill\.sql has no ORDER header.*-- ORDER: apply this BEFORE the application change ships.*-- ORDER: app-independent \(only the database uses what it changes/);
      expect(checkPrReceipt(7, [M455], r455({ deploy_before_apply: "safe", ...why }), text(INDEPENDENT))).toEqual({ ok: true });
      expect(checkPrReceipt(7, [M455], r455({ deploy_before_apply: "requires_apply_first", ...why }), text(APPLY_FIRST))).toEqual({ ok: true });
    });
    it("an EDIT to a migration above the cutoff that strips its header is refused, even though the file is already on main", () => {
      const v = checkPrReceipt(7, [M455, "lib/export/studio-export.ts"], r455({ deploy_before_apply: "safe", ...why }), text("-- Backfill.\n\nbegin;\nalter table x add column y text;\n"));
      expect(v.ok === false && v.reason).toMatch(/0455_backfill\.sql has no ORDER header/);
    });
    it("migrations at or below the cutoff are frozen history and are not asked for a header", () => {
      expect(checkPrReceipt(7, [M454], r454({ deploy_before_apply: "safe", ...why }), text("-- Additive column.\n\nbegin;\n"))).toEqual({ ok: true });
    });
    it("a NEW header-less migration in a free slot at or below the cutoff is refused; an existing one edited stays exempt", () => {
      const M448 = "supabase/migrations/0448_late_slot.sql";
      const r448 = good({ migrations: [M448], deploy_before_apply: "safe", ...why });
      const v = checkPrReceipt(7, [M448], r448, text("-- Late slot.\n\nbegin;\n"), () => true);
      expect(v.ok === false && v.reason).toMatch(/0448_late_slot\.sql has no ORDER header/);
      expect(checkPrReceipt(7, [M448], r448, text("-- Late slot.\n\nbegin;\n"), () => false)).toEqual({ ok: true });
    });
    it("records pre-flight wiring: a new header-less 0448 in a real git diff is refused", () => {
      const dir = mkdtempSync(path.join(tmpdir(), "preflight-"));
      const g = (...a: string[]) => execFileSync("git", a, { cwd: dir, encoding: "utf8" });
      g("init", "-q"); g("-c", "user.email=t@example.invalid", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "base");
      const base = g("rev-parse", "HEAD").trim();
      const M448 = "supabase/migrations/0448_late_slot.sql";
      mkdirSync(path.join(dir, "supabase/migrations"), { recursive: true });
      mkdirSync(path.join(dir, "docs/production/pending-releases"), { recursive: true });
      writeFileSync(path.join(dir, M448), "-- Late slot.\n\nbegin;\n");
      writeFileSync(path.join(dir, "docs/production/pending-releases/7.json"), good({ migrations: [M448], deploy_before_apply: "safe", ...why }));
      g("add", "-A"); g("-c", "user.email=t@example.invalid", "-c", "user.name=t", "commit", "-q", "-m", "head");
      const v = preflightFromGit((...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8" }), 7, base, g("rev-parse", "HEAD").trim());
      expect(v.ok === false && v.reason).toMatch(/0448_late_slot\.sql has no ORDER header/);
    });
    it("records pre-flight wiring: a header-less migration above the cutoff in a real git diff is refused", () => {
      const dir = mkdtempSync(path.join(tmpdir(), "preflight-"));
      const g = (...a: string[]) => execFileSync("git", a, { cwd: dir, encoding: "utf8" });
      g("init", "-q"); g("-c", "user.email=t@example.invalid", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "base");
      const base = g("rev-parse", "HEAD").trim();
      mkdirSync(path.join(dir, "supabase/migrations"), { recursive: true });
      mkdirSync(path.join(dir, "docs/production/pending-releases"), { recursive: true });
      writeFileSync(path.join(dir, M455), "-- Backfill.\n\nbegin;\n");
      writeFileSync(path.join(dir, "docs/production/pending-releases/7.json"), r455({ deploy_before_apply: "safe", ...why }));
      g("add", "-A"); g("-c", "user.email=t@example.invalid", "-c", "user.name=t", "commit", "-q", "-m", "head");
      const head = g("rev-parse", "HEAD").trim();
      const v = preflightFromGit((...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8" }), 7, base, head);
      expect(v.ok === false && v.reason).toMatch(/0455_backfill\.sql has no ORDER header/);
    });
    it("app-independent is its own label: it never reads as apply-first, and apply-first wins when both appear", () => {
      expect([declaresApplyFirst(INDEPENDENT), declaresAppIndependent(INDEPENDENT)]).toEqual([false, true]);
      const both = "-- ORDER: app-independent\n-- ORDER: apply this BEFORE the application change ships\nbegin;";
      expect([declaresApplyFirst(both), declaresAppIndependent(both)]).toEqual([true, false]);
      expect(declaresAppIndependent(PLAIN)).toBe(false);
      expect(declaresAppIndependent("-- app-independent, no label\nbegin;")).toBe(false);
    });
    it("requires_apply_first needs a migration whose header orders apply-first", () => {
      const v = checkPrReceipt(7, SHIPS, r454({ deploy_before_apply: "requires_apply_first", ...why }), text(PLAIN));
      expect(v.ok === false && v.reason).toMatch(/-- ORDER: apply this BEFORE the application change ships/);
    });
    it.each([
      ["a missing value", r454(why)],
      ["an unknown value", r454({ deploy_before_apply: "later", ...why })],
      ["a missing reason", r454({ deploy_before_apply: "safe" })],
      ["a blank reason", r454({ deploy_before_apply: "safe", deploy_before_apply_reason: " " })],
    ])("a receipt with migrations and %s fails, naming both fields and the README", (_n, t) => {
      const v = checkPrReceipt(7, SHIPS, t, text(PLAIN));
      expect(v.ok === false && v.reason).toMatch(/deploy_before_apply .*deploy_before_apply_reason.*pending-releases\/README\.md/);
    });
    it("a receipt without migrations must not declare deploy_before_apply", () => {
      expect(checkPrReceipt(7, APP, good({ deploy_before_apply: "safe", ...why })).ok).toBe(false);
    });
    it.each([
      ["the canonical spelling", "-- ORDER: apply this BEFORE the application change ships\nbegin;", true],
      ["an indented line", "  -- ORDER: apply this BEFORE the app ships\nbegin;", true],
      ["a space before the colon", "-- ORDER : apply this BEFORE the app ships\nbegin;", true],
      ["a wrapped line", "-- ORDER: apply this migration\n--   BEFORE the application change ships\nbegin;", true],
      ["a DEPLOYMENT ORDER prefix", "-- DEPLOYMENT ORDER: migration first, then the app\nbegin;", true],
      ["an APPLY ORDER prefix", "-- APPLY ORDER: apply this before the app deploys\nbegin;", true],
      ["deploy the app after", "-- ORDER: deploy the application only after this is applied\nbegin;", true],
      ["migration-to-migration order", "-- Order: applies after 0432 (studio taxes)\nbegin;", false],
      ["APPLY ORDER between migrations", "-- APPLY ORDER: 0443 before 0451\nbegin;", false],
      ["a lock order", "-- LOCK ORDER: block, then its entries\nbegin;", false],
      ["apply-before across a sentence break", "-- APPLY ORDER: never apply a chain before caller rollout. The application rollback stays compatible\nbegin;", false],
      ["no ORDER label", "-- Apply before the caller upgrade.\nbegin;", false],
      ["an ORDER line below the first statement", "-- x\nbegin;\n-- ORDER: apply this BEFORE the application change ships", false],
    ])("header: %s -> %s", (_n, sql, want) => {
      expect(declaresApplyFirst(sql)).toBe(want);
    });
    it("the header rule matches exactly 0213, 0386, 0404 and 0454 among the repository's migrations", () => {
      const dir = path.join(ROOT, "supabase/migrations");
      const hits = readdirSync(dir).filter((f) => f.endsWith(".sql") && declaresApplyFirst(readFileSync(path.join(dir, f), "utf8"))).map((f) => f.slice(0, 4));
      expect(hits.filter((v) => v <= "0454")).toEqual(["0213", "0386", "0404", "0454"]);
    });
    it("every receipt in this checkout that declares deploy_before_apply agrees with its migration headers", () => {
      const dir = path.join(ROOT, "docs/production/pending-releases");
      const files = (p: string) => (existsSync(path.join(ROOT, p)) ? readFileSync(path.join(ROOT, p), "utf8") : null);
      for (const f of readdirSync(dir).filter((n) => n.endsWith(".json"))) {
        const t = readFileSync(path.join(dir, f), "utf8");
        const o = JSON.parse(t) as { pr: number; migrations: string[]; deploy_before_apply?: string };
        if (!o.migrations.length || o.deploy_before_apply === undefined) continue;
        const v = checkPrReceipt(o.pr, o.migrations, t, files);
        expect(v.ok ? "ok" : v.reason, f).toBe("ok");
      }
    });
  });
  it("the live PR carries its receipt (pull_request runs only)", () => {
    const eventPath = process.env.GITHUB_EVENT_PATH;
    if (process.env.GITHUB_EVENT_NAME !== "pull_request" || !eventPath || !existsSync(eventPath)) return;
    const pr = (JSON.parse(readFileSync(eventPath, "utf8")) as {
      pull_request: { number: number; base: { sha: string }; head: { sha: string } };
    }).pull_request;
    const git = (...a: string[]) => execFileSync("git", a, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 << 20 });
    const v = preflightFromGit(git, pr.number, pr.base.sha, pr.head.sha);
    expect(v.ok ? "ok" : v.reason).toBe("ok");
  });
});
function preflightFromGit(git: (...a: string[]) => string, number: number, baseSha: string, headSha: string): Verdict {
  const mb = git("merge-base", baseSha, headSha).trim();
  const changed = git("diff", "--name-only", "--no-renames", mb, headSha).split("\n").filter(Boolean);
  const show = (ref: string) => {
    try {
      return git("show", ref);
    } catch {
      return null;
    }
  };
  return checkPrReceipt(number, changed, show(`${headSha}:docs/production/pending-releases/${number}.json`), (p) => show(`${headSha}:${p}`), (p) => show(`${mb}:${p}`) === null);
}
