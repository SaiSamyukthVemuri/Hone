import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
// @ts-expect-error plain .mjs utility without type declarations
import * as order from "../../scripts/deploy-before-apply.mjs";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
const { checkDeployFields, declaresApplyFirst, declaresAppIndependent, ORDER_RULE_CUTOFF } = order;
const ROOT = path.resolve(__dirname, "../..");
const RECORD_ONLY = /^docs\/production\//;
const MIGRATION = /^supabase\/migrations\//;
const KEYS = new Set(["pr", "runtime", "migrations", "release_receipt", "deploy_before_apply", "deploy_before_apply_reason", "deploy_first_compatible_proofs", "deploy_first_rollback_order"]);
export type Verdict = { ok: true } | { ok: false; reason: string };
type MigrationText = (p: string) => string | null;
export function isRecordOnly(changed: string[]): boolean {
  return changed.length > 0 && changed.every((f) => RECORD_ONLY.test(f));
}
type Trees = { isHosted?: (version: string) => boolean; baseText?: MigrationText; baseVersionText?: (version: string) => string[]; fileAt?: MigrationText };
export function checkPrReceipt(pr: number, changed: string[], text: string | null, migrationText: MigrationText = () => null, isNew: (p: string) => boolean = () => false, trees: Trees = {}): Verdict {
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
  return checkDeployFields(file, o, declared, { migrationText, isNew, ...trees }) as Verdict;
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
    describe("a header-less file for a version the record declares already applied (operator-approved, 12 Dec 2026)", () => {
      const record = (over: Record<string, unknown> = {}) =>
        JSON.stringify({
          hosted_migration_max: "0454",
          hosted_out_of_order: [{ version: "0454", unhosted_below: ["0447"] }],
          hosted_without_repo_file: [{ version: "0302", apply_record: "x" }],
          ...over,
        });
      const hosted = order.hostedVersionsFrom(record(), record());
      const plain = text("-- Applied long ago.\n\nbegin;\n");
      const verdict = (file: string, isHosted: (v: string) => boolean) =>
        checkPrReceipt(7, [file], good({ migrations: [file], deploy_before_apply: "safe", ...why }), plain, () => true, { isHosted });
      it("passes when its version is hosted", () => {
        expect(verdict("supabase/migrations/0430_paid.sql", hosted)).toEqual({ ok: true });
      });
      it("still fails for a new file with no hosted record", () => {
        expect(verdict("supabase/migrations/0430_paid.sql", order.hostedVersionsFrom(null, record()))).toMatchObject({ ok: false, reason: expect.stringMatching(/0430_paid\.sql has no ORDER header/) });
      });
      it("still fails above the hosted maximum, including the head record raising it past the merge base's", () => {
        expect(verdict("supabase/migrations/0455_new.sql", hosted)).toMatchObject({ ok: false, reason: expect.stringMatching(/0455_new\.sql has no ORDER header/) });
        const raised = order.hostedVersionsFrom(record({ hosted_migration_max: "0460" }), record());
        expect(verdict("supabase/migrations/0458_new.sql", raised)).toMatchObject({ ok: false, reason: expect.stringMatching(/0458_new\.sql has no ORDER header/) });
      });
      it("still fails for a version declared unhosted below the maximum, or hosted without a file", () => {
        expect(verdict("supabase/migrations/0447_pending.sql", hosted)).toMatchObject({ ok: false, reason: expect.stringMatching(/0447_pending\.sql has no ORDER header/) });
        expect(verdict("supabase/migrations/0302_fileless.sql", hosted)).toMatchObject({ ok: false, reason: expect.stringMatching(/0302_fileless\.sql has no ORDER header/) });
      });
      it("still fails when the head drops a version from unhosted_below that the merge base keeps", () => {
        const base = record({ hosted_out_of_order: [{ version: "0454", unhosted_below: ["0448"] }] });
        const dropped = order.hostedVersionsFrom(record({ hosted_out_of_order: [] }), base);
        expect(verdict("supabase/migrations/0448_slot.sql", dropped)).toMatchObject({ ok: false, reason: expect.stringMatching(/0448_slot\.sql has no ORDER header/) });
      });
      it("still fails for a permanently skipped number", () => {
        expect(verdict("supabase/migrations/0158_skipped.sql", hosted)).toMatchObject({ ok: false, reason: expect.stringMatching(/0158_skipped\.sql has no ORDER header/) });
      });
      it("an unreadable record exempts nothing", () => {
        expect(verdict("supabase/migrations/0430_paid.sql", order.hostedVersionsFrom("{", record()))).toMatchObject({ ok: false });
        expect(verdict("supabase/migrations/0430_paid.sql", order.hostedVersionsFrom(record(), null))).toMatchObject({ ok: false });
      });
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
        const v = checkPrReceipt(o.pr, o.migrations, t, files, () => false, { fileAt: files });
        expect(v.ok ? "ok" : v.reason, f).toBe("ok");
      }
    });
  });
  describe("deploy-first: records pre-flight", () => {
    const HEADER = "-- ORDER: deploy-first (deploy the application, then apply; the old application on this schema is NOT supported, so an application rollback after the apply runs this migration's rollback first)";
    const M509 = "supabase/migrations/0509_one_open_intake.sql";
    const SQL = `${HEADER}\n-- One open intake per client.\nbegin;\ncreate unique index one_open on public.client_intake_forms (client_id);\ncommit;\n`;
    const ORDER_LINE = "Roll back 0509 with its down file before any application rollback.";
    const df = (over: Record<string, unknown> = {}) =>
      good({ migrations: [M509], deploy_before_apply: "deploy_first", deploy_before_apply_reason: "The new app reuses the open intake on 23505; the old app does not.", deploy_first_rollback_order: ORDER_LINE, ...over });
    const run = (receipt: string, base: string | null = null, sql = SQL) =>
      checkPrReceipt(7, [M509, "lib/intake/open-intake.ts"], receipt, (p) => (p === M509 ? sql : null), () => base === null, { baseText: () => base });
    const reason = (v: Verdict) => (v.ok ? "ok" : v.reason);

    it("the header is pinned and reads as deploy-first, never apply-first or app-independent", () => {
      expect(order.DEPLOY_THEN_APPLY_HEADER).toBe(HEADER);
      expect(order.orderClass(SQL)).toBe("deploy_first");
      expect([declaresApplyFirst(SQL), declaresAppIndependent(SQL)]).toEqual([false, false]);
      expect(order.orderClass(`begin;\n${HEADER}\n`)).toBe(null);
    });
    it("passes with the receipt value and a rollback-order line naming the version", () => {
      expect(reason(run(df()))).toBe("ok");
    });
    it("refuses without the rollback-order line, or with one that does not put the rollback before the app rollback or name the version", () => {
      expect(reason(run(df({ deploy_first_rollback_order: undefined })))).toMatch(/deploy_first_rollback_order must say that 0509/);
      expect(reason(run(df({ deploy_first_rollback_order: "Roll the application back, then 0509." })))).toMatch(/deploy_first_rollback_order must say/);
      expect(reason(run(df({ deploy_first_rollback_order: "Roll back the migration before any application rollback." })))).toMatch(/must say that 0509/);
    });
    it("refuses the header under any other receipt value, and the value or the field without the header", () => {
      expect(reason(run(df({ deploy_before_apply: "safe", deploy_first_rollback_order: undefined })))).toMatch(/is deploy-first, so deploy_before_apply must be "deploy_first"/);
      expect(reason(run(df(), null, "-- ORDER: app-independent (only the database uses what it changes; no app code reads or writes it, now or later)\nbegin;\ncommit;\n"))).toMatch(/must say so in its header/);
      expect(reason(run(df({ deploy_before_apply: "safe" })))).toMatch(/deploy_first_rollback_order belongs only/);
    });
    it("only a new migration can be deploy-first", () => {
      expect(reason(run(df(), "-- ORDER: apply this BEFORE the application change ships\nbegin;\ncommit;\n"))).toMatch(/keeps that order/);
      expect(reason(run(df(), "begin;\ncommit;\n"))).toMatch(/only a NEW migration can be deploy-first/);
    });
  });
  describe("deploy-first-compatible: records pre-flight", () => {
    const HEADER = "-- ORDER: deploy-first-compatible (the old and the new application both work whether or not this migration is in production; the receipt names the tests that prove it)";
    const APPLY_FIRST_LINE = "-- ORDER: apply this BEFORE the application change ships";
    const M460 = "supabase/migrations/0460_sms_send_window.sql";
    const M461 = "supabase/migrations/0461_report_cache.sql";
    const SMS = `-- Per-studio SMS send window.\n${HEADER}\n\nbegin;\ncreate table public.studio_sms_send_windows (studio_id uuid);\ncommit;\n`;
    const REPORT = `-- Report cache.\n${HEADER}\n\nbegin;\ncreate table public.report_cache (studio_id uuid);\ncommit;\n`;
    const T = (name: string, version = "0460") => `tests/migrations/${name}-${version}.test.ts`;
    const proofs = (version = "0460", keys = ["old_app_new_schema", "new_app_old_schema", "partial_rollout", "app_rollback_after_apply", "consent", "stop_suppression"]) =>
      Object.fromEntries(keys.map((k) => [k, [T(k.replace(/_/g, "-"), version)]]));
    const FOUR = ["old_app_new_schema", "new_app_old_schema", "partial_rollout", "app_rollback_after_apply"];
    const head = (files: Record<string, string>) => (p: string) => files[p] ?? null;
    const proofFiles = (version = "0460") =>
      Object.fromEntries(["old-app-new-schema", "new-app-old-schema", "partial-rollout", "app-rollback-after-apply", "consent", "stop-suppression"].map((k) => [T(k, version), `// proves ${version}\n`]));
    const dfc = (migration: string, over: Record<string, unknown> = {}) =>
      good({ migrations: [migration], deploy_before_apply: "deploy_first_compatible", deploy_before_apply_reason: "The app treats the new table as absent until it exists.", ...over });
    const run = (migration: string, sql: string, receipt: string, files: Record<string, string> = proofFiles(), base: string | null = null) =>
      checkPrReceipt(7, [migration, "lib/sms/send-window.ts"], receipt, (p) => (p === migration ? sql : null), () => base === null, { baseText: () => base, fileAt: head(files) });
    const reason = (v: Verdict) => (v.ok ? "ok" : v.reason);

    it("the header is pinned, never reads as apply-first or app-independent, and apply-first still wins beside it", () => {
      expect(order.DEPLOY_FIRST_HEADER).toBe(HEADER);
      expect(order.orderClass(SMS)).toBe("deploy_first_compatible");
      expect([declaresApplyFirst(SMS), declaresAppIndependent(SMS)]).toEqual([false, false]);
      expect(order.orderClass(`${HEADER}\n${APPLY_FIRST_LINE}\nbegin;`)).toBe("apply_first");
      expect(order.orderClass(`${APPLY_FIRST_LINE}\n${HEADER}\nbegin;`)).toBe("apply_first");
      expect(order.orderClass(`-- ORDER: app-independent\n${HEADER}\nbegin;`)).toBe("deploy_first_compatible");
      expect(order.orderClass("-- deploy-first-compatible, no label\nbegin;")).toBe(null);
      expect(order.orderClass(`begin;\n${HEADER}\n`)).toBe(null);
    });
    it("a new SMS migration with the header, the receipt value and all six named proofs passes", () => {
      expect(reason(run(M460, SMS, dfc(M460, { deploy_first_compatible_proofs: proofs() })))).toBe("ok");
    });
    it("a migration that touches no SMS or consent object needs only the four rollout proofs", () => {
      const files = proofFiles("0461");
      expect(reason(run(M461, REPORT, dfc(M461, { deploy_first_compatible_proofs: proofs("0461", FOUR) }), files))).toBe("ok");
    });
    it.each([
      ["consent", ["consent"]],
      ["stop_suppression", ["stop_suppression"]],
    ])("an SMS migration without the %s proof is refused", (key, drop) => {
      const p = proofs();
      for (const k of drop) delete p[k];
      expect(reason(run(M460, SMS, dfc(M460, { deploy_first_compatible_proofs: p })))).toMatch(new RegExp(`touches SMS or consent objects.*${key}`));
    });
    it.each(FOUR)("any migration without the %s proof is refused", (key) => {
      const p = proofs("0461", FOUR);
      delete p[key];
      expect(reason(run(M461, REPORT, dfc(M461, { deploy_first_compatible_proofs: p }), proofFiles("0461")))).toMatch(new RegExp(`deploy_first_compatible_proofs.*${key}`));
    });
    it.each([
      ["no proofs at all", undefined, /deploy_first_compatible_proofs/],
      ["proofs that are not an object", ["tests/x.test.ts"], /deploy_first_compatible_proofs must be an object/],
      ["an empty proof list", { ...proofs(), partial_rollout: [] }, /partial_rollout/],
      ["an unknown proof key", { ...proofs(), vibes: [T("consent")] }, /unknown proof key.*vibes/],
      ["a proof that is not a test file", { ...proofs(), consent: ["lib/sms/consent-gate.ts"] }, /lib\/sms\/consent-gate\.ts is not a test file/],
      ["a proof path that climbs out", { ...proofs(), consent: ["tests/../lib/x.test.ts"] }, /is not a test file/],
      ["a proof file missing at the head", { ...proofs(), consent: ["tests/migrations/nowhere-0460.test.ts"] }, /nowhere-0460\.test\.ts does not exist at the PR head/],
    ])("%s is refused", (_n, p, why) => {
      expect(reason(run(M460, SMS, dfc(M460, p === undefined ? {} : { deploy_first_compatible_proofs: p })))).toMatch(why);
    });
    it("a proof that never names the migration's version is refused, so an unrelated test cannot stand in", () => {
      const files = { ...proofFiles(), "tests/sms/unrelated.test.ts": "// nothing about this migration\n" };
      const v = run(M460, SMS, dfc(M460, { deploy_first_compatible_proofs: { ...proofs(), partial_rollout: ["tests/sms/unrelated.test.ts"] } }), files);
      expect(reason(v)).toMatch(/partial_rollout.*0460/);
    });
    it("a proof whose path names the version but whose content does not is refused", () => {
      const files = { ...proofFiles(), [T("partial-rollout")]: "// nothing proven here\n" };
      expect(reason(run(M460, SMS, dfc(M460, { deploy_first_compatible_proofs: proofs() }), files))).toMatch(/partial_rollout names no test whose content mentions 0460/);
    });
    it.each([
      ["a .spec.ts under tests/ that vitest never collects", "tests/sms/send-window-0460.spec.ts"],
      ["a plain .test.ts under tests/db/ that neither vitest config collects", "tests/db/send-window-0460.test.ts"],
      ["a .test.ts under e2e/ that the browser lanes do not run", "e2e/send-window-0460.test.ts"],
      ["a file outside every test root", "e2e-other/send-window-0460.spec.ts"],
    ])("a proof that no test runner collects is refused: %s", (_n, file) => {
      const v = run(M460, SMS, dfc(M460, { deploy_first_compatible_proofs: { ...proofs(), consent: [file] } }), { ...proofFiles(), [file]: "// proves 0460\n" });
      expect(reason(v)).toMatch(/is not a test file the runners collect/);
    });
    it.each(["tests/db/send-window-0460.db.test.ts", "e2e/send-window-0460.spec.ts", "e2e-mobile/send-window-0460.spec.ts", "e2e-payment/send-window-0460.spec.ts", "e2e-google/send-window-0460.spec.ts"])("a proof the runners collect is accepted: %s", (file) => {
      const v = run(M460, SMS, dfc(M460, { deploy_first_compatible_proofs: { ...proofs(), consent: [file] } }), { ...proofFiles(), [file]: "// proves 0460\n" });
      expect(reason(v)).toBe("ok");
    });
    it("the collected-file rule matches the runner configs it encodes", () => {
      const vitest = readFileSync(path.join(ROOT, "vitest.config.ts"), "utf8");
      expect(vitest).toMatch(/include: \["tests\/\*\*\/\*\.test\.ts"\]/);
      expect(vitest).toMatch(/exclude: \[[^\]]*"tests\/db\/\*\*"/);
      expect(readFileSync(path.join(ROOT, "vitest.db.config.ts"), "utf8")).toMatch(/include: \["tests\/db\/\*\*\/\*\.db\.test\.ts"\]/);
      const dirs = readdirSync(ROOT).filter((f) => /^playwright(\.[\w-]+)?\.config\.ts$/.test(f)).map((f) => /testDir: "\.\/([\w-]+)"/.exec(readFileSync(path.join(ROOT, f), "utf8"))?.[1]).filter(Boolean);
      expect([...new Set(dirs)].sort()).toEqual(["e2e", "e2e-google", "e2e-mobile", "e2e-payment"]);
    });
    it("the header must be spelled exactly: a loose variant is no ORDER header at all", () => {
      expect(order.orderClass("-- ORDER: Deploy First Compatible, trust me\nbegin;")).toBe(null);
      expect(order.orderClass("-- ORDER: deploy first compatible\nbegin;")).toBe(null);
      expect(order.orderClass(`-- note\n  ${HEADER}  \nbegin;`)).toBe("deploy_first_compatible");
      const loose = SMS.replace(HEADER, "-- ORDER: deploy-first-compatible");
      expect(reason(run(M460, loose, dfc(M460, { deploy_first_compatible_proofs: proofs() })))).toMatch(/has no ORDER header/);
    });
    it("the receipt value without the header is refused", () => {
      const plain = SMS.replace(HEADER, "-- ORDER: app-independent (only the database uses what it changes; no app code reads or writes it, now or later)");
      expect(reason(run(M460, plain, dfc(M460, { deploy_first_compatible_proofs: proofs() })))).toMatch(/one of its migrations must say so in its header.*deploy-first-compatible/);
    });
    it("the header beside \"safe\" is refused, so the proofs cannot be skipped by calling it safe", () => {
      expect(reason(run(M460, SMS, dfc(M460, { deploy_before_apply: "safe" })))).toMatch(/must be "deploy_first_compatible"/);
    });
    it("proofs on a receipt of another class are refused", () => {
      expect(reason(run(M460, APPLY_FIRST, dfc(M460, { deploy_before_apply: "requires_apply_first", deploy_first_compatible_proofs: proofs() })))).toMatch(/deploy_first_compatible_proofs belongs only/);
    });
    it("an apply-first migration in the same PR keeps the whole PR apply-first: deploy_first_compatible is refused", () => {
      const v = checkPrReceipt(7, [M460, M454], dfc(M460, { migrations: [M454, M460].sort(), deploy_first_compatible_proofs: proofs() }), (p) => (p === M460 ? SMS : APPLY_FIRST), () => true, { baseText: () => null, fileAt: head(proofFiles()) });
      expect(reason(v)).toMatch(/must be "requires_apply_first"/);
      expect(reason(checkPrReceipt(7, [M460, M454], dfc(M460, { migrations: [M454, M460].sort(), deploy_before_apply: "requires_apply_first" }), (p) => (p === M460 ? SMS : APPLY_FIRST), () => true, { baseText: () => null, fileAt: head(proofFiles()) }))).toBe("ok");
    });
    describe("no header swap on a migration that already exists at the merge base", () => {
      const APPLY_FIRST_460 = `-- Per-studio SMS send window.\n${APPLY_FIRST_LINE}\n\nbegin;\ncreate table public.studio_sms_send_windows (studio_id uuid);\ncommit;\n`;
      it("apply-first edited to deploy-first-compatible is refused", () => {
        expect(reason(run(M460, SMS, dfc(M460, { deploy_first_compatible_proofs: proofs() }), proofFiles(), APPLY_FIRST_460))).toMatch(/0460_sms_send_window\.sql already exists.*apply-first.*keeps that order/);
      });
      it("apply-first edited to app-independent and marked safe is refused", () => {
        const ind = SMS.replace(HEADER, "-- ORDER: app-independent (only the database uses what it changes; no app code reads or writes it, now or later)");
        expect(reason(run(M460, ind, dfc(M460, { deploy_before_apply: "safe" }), {}, APPLY_FIRST_460))).toMatch(/already exists.*keeps that order/);
      });
      it("an already-applied apply-first migration at or below the cutoff cannot lose its header either", () => {
        const v = checkPrReceipt(7, [M454], r454({ deploy_before_apply: "safe", ...why }), text(PLAIN.split("begin;")[0]), () => false, { baseText: () => APPLY_FIRST, fileAt: () => null });
        expect(reason(v)).toMatch(/0454_export_client_intake_forms\.sql already exists.*keeps that order/);
      });
      it("deploy-first-compatible edited to app-independent is refused", () => {
        const ind = SMS.replace(HEADER, "-- ORDER: app-independent (only the database uses what it changes; no app code reads or writes it, now or later)");
        expect(reason(run(M460, ind, dfc(M460, { deploy_before_apply: "safe" }), {}, SMS))).toMatch(/already exists.*deploy-first-compatible.*keeps that order/);
      });
      it("a header-less existing migration cannot be newly classified deploy-first-compatible", () => {
        expect(reason(run(M460, SMS, dfc(M460, { deploy_first_compatible_proofs: proofs() }), proofFiles(), "-- old\nbegin;\n"))).toMatch(/only a NEW migration can be deploy-first-compatible/);
      });
      it("an existing deploy-first-compatible migration edited in place keeps its class and still needs its proofs", () => {
        expect(reason(run(M460, SMS, dfc(M460, { deploy_first_compatible_proofs: proofs() }), proofFiles(), SMS))).toBe("ok");
        expect(reason(run(M460, SMS, dfc(M460), proofFiles(), SMS))).toMatch(/deploy_first_compatible_proofs/);
      });
      it("tightening is always allowed: an existing app-independent or deploy-first-compatible migration re-headed apply-first passes as requires_apply_first", () => {
        const ind = SMS.replace(HEADER, "-- ORDER: app-independent (only the database uses what it changes; no app code reads or writes it, now or later)");
        for (const was of [ind, SMS]) expect(reason(run(M460, APPLY_FIRST_460, dfc(M460, { deploy_before_apply: "requires_apply_first" }), {}, was))).toBe("ok");
      });
      it("an existing app-independent migration cannot be re-headed deploy-first-compatible", () => {
        const ind = SMS.replace(HEADER, "-- ORDER: app-independent (only the database uses what it changes; no app code reads or writes it, now or later)");
        expect(reason(run(M460, SMS, dfc(M460, { deploy_first_compatible_proofs: proofs() }), proofFiles(), ind))).toMatch(/only a NEW migration can be deploy-first-compatible/);
      });
      it("a rename keeps the version's class: a new file name for a version already at the merge base is compared with that version's base file", () => {
        const M460B = "supabase/migrations/0460_sms_send_window_v2.sql";
        const v = checkPrReceipt(7, [M460B], dfc(M460B, { deploy_first_compatible_proofs: proofs() }), (p) => (p === M460B ? SMS : null), () => true, {
          baseText: () => null,
          baseVersionText: (version: string) => (version === "0460" ? [APPLY_FIRST_460] : []),
          fileAt: head(proofFiles()),
        });
        expect(reason(v)).toMatch(/0460_sms_send_window_v2\.sql already exists at the merge base as apply-first and keeps that order/);
      });
      it("an existing apply-first migration that stays apply-first is unchanged", () => {
        expect(reason(run(M460, APPLY_FIRST_460, dfc(M460, { deploy_before_apply: "requires_apply_first" }), {}, APPLY_FIRST_460))).toBe("ok");
      });
    });
    it("the SMS/consent trigger fires on the texting stack's objects and on every repository migration named for SMS or consent", () => {
      for (const sql of [
        "create table public.sms_consent_events ();",
        "create table public.sms_stop_start_events ();",
        "alter table public.clients add column sms_opted_out_at timestamptz;",
        "create table public.studio_sms_pause_events ();",
        "create function public.resolve_approved_studio_sms_sender() returns void;",
        "create table public.phone_suppressions ();",
        "alter table public.studios add column twilio_messaging_service_sid text;",
        "create type public.opt_out_source as enum ('x');",
      ]) expect(order.touchesSmsOrConsent(sql), sql).toBe(true);
      expect(order.touchesSmsOrConsent("create table public.report_cache (studio_id uuid);")).toBe(false);
      const dir = path.join(ROOT, "supabase/migrations");
      const named = readdirSync(dir).filter((f) => /sms|consent|twilio|opt_?out|suppress/i.test(f));
      expect(named.length).toBeGreaterThan(10);
      expect(named.filter((f) => !order.touchesSmsOrConsent(readFileSync(path.join(dir, f), "utf8")))).toEqual([]);
    });
    it("records pre-flight wiring: an apply-first migration on main re-headed deploy-first-compatible in a real git diff is refused", () => {
      const dir = mkdtempSync(path.join(tmpdir(), "preflight-"));
      const g = (...a: string[]) => execFileSync("git", a, { cwd: dir, encoding: "utf8" });
      const commit = (m: string) => { g("add", "-A"); g("-c", "user.email=t@example.invalid", "-c", "user.name=t", "commit", "-q", "-m", m); };
      g("init", "-q");
      mkdirSync(path.join(dir, "supabase/migrations"), { recursive: true });
      mkdirSync(path.join(dir, "docs/production/pending-releases"), { recursive: true });
      mkdirSync(path.join(dir, "tests/migrations"), { recursive: true });
      writeFileSync(path.join(dir, M460), SMS.replace(HEADER, APPLY_FIRST_LINE));
      commit("base");
      const base = g("rev-parse", "HEAD").trim();
      writeFileSync(path.join(dir, M460), SMS);
      for (const [p, t] of Object.entries(proofFiles())) writeFileSync(path.join(dir, p), t);
      writeFileSync(path.join(dir, "docs/production/pending-releases/7.json"), dfc(M460, { deploy_first_compatible_proofs: proofs() }));
      commit("head");
      const v = preflightFromGit((...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8" }), 7, base, g("rev-parse", "HEAD").trim());
      expect(reason(v)).toMatch(/already exists.*keeps that order/);
    });
    it("records pre-flight wiring: an apply-first migration renamed and re-headed deploy-first-compatible in a real git diff is refused", () => {
      const dir = mkdtempSync(path.join(tmpdir(), "preflight-"));
      const g = (...a: string[]) => execFileSync("git", a, { cwd: dir, encoding: "utf8" });
      const commit = (m: string) => { g("add", "-A"); g("-c", "user.email=t@example.invalid", "-c", "user.name=t", "commit", "-q", "-m", m); };
      g("init", "-q");
      mkdirSync(path.join(dir, "supabase/migrations"), { recursive: true });
      mkdirSync(path.join(dir, "docs/production/pending-releases"), { recursive: true });
      mkdirSync(path.join(dir, "tests/migrations"), { recursive: true });
      writeFileSync(path.join(dir, M460), SMS.replace(HEADER, APPLY_FIRST_LINE));
      commit("base");
      const base = g("rev-parse", "HEAD").trim();
      const M460B = "supabase/migrations/0460_sms_send_window_v2.sql";
      g("rm", "-q", M460);
      mkdirSync(path.join(dir, "supabase/migrations"), { recursive: true });
      writeFileSync(path.join(dir, M460B), SMS);
      for (const [p, t] of Object.entries(proofFiles())) writeFileSync(path.join(dir, p), t);
      writeFileSync(path.join(dir, "docs/production/pending-releases/7.json"), dfc(M460B, { migrations: [M460, M460B], deploy_first_compatible_proofs: proofs() }));
      commit("head");
      const v = preflightFromGit((...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8" }), 7, base, g("rev-parse", "HEAD").trim());
      expect(reason(v)).toMatch(/0460_sms_send_window_v2\.sql already exists at the merge base as apply-first and keeps that order/);
    });
    it("records pre-flight wiring: a new deploy-first-compatible migration reads its proofs from the head tree", () => {
      const dir = mkdtempSync(path.join(tmpdir(), "preflight-"));
      const g = (...a: string[]) => execFileSync("git", a, { cwd: dir, encoding: "utf8" });
      const commit = (m: string) => { g("add", "-A"); g("-c", "user.email=t@example.invalid", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", m); };
      g("init", "-q");
      commit("base");
      const base = g("rev-parse", "HEAD").trim();
      mkdirSync(path.join(dir, "supabase/migrations"), { recursive: true });
      mkdirSync(path.join(dir, "docs/production/pending-releases"), { recursive: true });
      mkdirSync(path.join(dir, "tests/migrations"), { recursive: true });
      writeFileSync(path.join(dir, M460), SMS);
      const files = proofFiles();
      delete files[T("stop-suppression")];
      for (const [p, t] of Object.entries(files)) writeFileSync(path.join(dir, p), t);
      writeFileSync(path.join(dir, "docs/production/pending-releases/7.json"), dfc(M460, { deploy_first_compatible_proofs: proofs() }));
      commit("head");
      const v = preflightFromGit((...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8" }), 7, base, g("rev-parse", "HEAD").trim());
      expect(reason(v)).toMatch(/stop-suppression-0460\.test\.ts does not exist at the PR head/);
      writeFileSync(path.join(dir, T("stop-suppression")), "// proves 0460\n");
      commit("fix");
      expect(reason(preflightFromGit((...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8" }), 7, base, g("rev-parse", "HEAD").trim()))).toBe("ok");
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
  const baseMigrations = (show(`${mb}:supabase/migrations`) ?? "").split("\n").filter((f) => /^[0-9]{4}_[^/]*\.sql$/.test(f));
  return checkPrReceipt(number, changed, show(`${headSha}:docs/production/pending-releases/${number}.json`), (p) => show(`${headSha}:${p}`), (p) => show(`${mb}:${p}`) === null, {
    isHosted: order.hostedVersionsFrom(show(`${headSha}:docs/production/migration-state.json`), show(`${mb}:docs/production/migration-state.json`)),
    baseText: (p) => show(`${mb}:${p}`),
    baseVersionText: (version) => baseMigrations.filter((f) => f.startsWith(`${version}_`)).map((f) => show(`${mb}:supabase/migrations/${f}`) ?? ""),
    fileAt: (p) => show(`${headSha}:${p}`),
  });
}
