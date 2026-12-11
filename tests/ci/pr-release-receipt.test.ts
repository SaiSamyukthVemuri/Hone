import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
// @ts-expect-error plain .mjs utility without type declarations
import { pendingMigrationVersions } from "../../scripts/migration-state.mjs";
const ROOT = path.resolve(__dirname, "../..");
const RECORD_ONLY = /^docs\/production\//;
const MIGRATION = /^supabase\/migrations\//;
const KEYS = new Set(["pr", "runtime", "migrations", "release_receipt", "deploy_before_apply", "deploy_before_apply_reason"]);
export type Verdict = { ok: true } | { ok: false; reason: string };
export type DeployContext = { migrationText: (p: string) => string | null; isHosted: (version: string) => boolean };
const NOTHING_KNOWN: DeployContext = { migrationText: () => null, isHosted: () => false };
export function declaresApplyFirst(sql: string): boolean {
  const header: string[] = [];
  for (const line of sql.split("\n")) {
    if (!/^\s*(--|$)/.test(line)) break;
    header.push(line);
  }
  return header.some((l) => /^--\s*ORDER:.*\bapply\b.*\bbefore\b/i.test(l));
}
export function deployContext(state: { hosted_migration_max: string; hosted_out_of_order?: unknown }, migrationText: DeployContext["migrationText"]): DeployContext {
  const hostedMaxNumber = Number.parseInt(state.hosted_migration_max, 10);
  const declared = state.hosted_out_of_order ?? [];
  return {
    migrationText,
    isHosted: (version) => pendingMigrationVersions({ entries: [{ number: Number.parseInt(version, 10), version }], hostedMaxNumber, declared }).length === 0,
  };
}
export function isRecordOnly(changed: string[]): boolean {
  return changed.length > 0 && changed.every((f) => RECORD_ONLY.test(f));
}
export function checkPrReceipt(pr: number, changed: string[], text: string | null, ctx: DeployContext = NOTHING_KNOWN): Verdict {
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
  return checkDeployBeforeApply(file, o, declared, ctx);
}
function checkDeployBeforeApply(file: string, o: Record<string, unknown>, declared: string[], ctx: DeployContext): Verdict {
  const mode = o.deploy_before_apply;
  if (!declared.length) {
    if (mode !== undefined || o.deploy_before_apply_reason !== undefined) {
      return { ok: false, reason: `${file}: deploy_before_apply belongs only on a receipt whose migrations are not empty` };
    }
    return { ok: true };
  }
  if (mode !== "safe" && mode !== "requires_apply_first") {
    return { ok: false, reason: `${file}: a receipt with migrations must set deploy_before_apply to "safe" or "requires_apply_first"` };
  }
  if (typeof o.deploy_before_apply_reason !== "string" || !o.deploy_before_apply_reason.trim()) {
    return { ok: false, reason: `${file}: deploy_before_apply_reason must be one sentence saying why` };
  }
  const applyFirst = declared.filter((m) => declaresApplyFirst(ctx.migrationText(m) ?? ""));
  if (mode === "safe" && applyFirst.length) {
    return { ok: false, reason: `${file}: ${applyFirst.join(", ")} has an "-- ORDER: apply ... BEFORE" header, so deploy_before_apply must be "requires_apply_first"` };
  }
  if (mode === "requires_apply_first") {
    if (!applyFirst.length) {
      return { ok: false, reason: `${file}: deploy_before_apply is "requires_apply_first", so one of its migrations must say so in an "-- ORDER: apply ... BEFORE" header line` };
    }
    const unhosted = declared.map((m) => /^(\d{4})_/.exec(path.basename(m))?.[1]).filter((v): v is string => !!v && !ctx.isHosted(v));
    if (unhosted.length) {
      return { ok: false, reason: `${file}: deploy_before_apply is "requires_apply_first" and ${unhosted.join(", ")} is not hosted in docs/production/migration-state.json on the base branch; apply it, record the apply, then update this branch` };
    }
  }
  return { ok: true };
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
  const PLAIN = "-- Additive column.\n\nbegin;\n-- ORDER: apply this BEFORE nothing; a body comment is not the header.\n";
  const at441 = (texts: Record<string, string> = { [M454]: APPLY_FIRST }) => deployContext({ hosted_migration_max: "0441", hosted_out_of_order: [] }, (p) => texts[p] ?? null);
  const r454 = (over: Record<string, unknown> = {}) => good({ migrations: [M454], ...over });
  const why = { deploy_before_apply_reason: "The export writes a file the old audit map refuses." };
  describe("deploy before apply", () => {
    it("#2206 reproduced: a runtime receipt adding 0454 (ORDER apply-first) while hosted max is 0441 fails", () => {
      expect(checkPrReceipt(7, [...APP, M454], r454(), at441()).ok).toBe(false);
      const v = checkPrReceipt(7, [...APP, M454], r454({ deploy_before_apply: "requires_apply_first", ...why }), at441());
      expect(v.ok === false && v.reason).toMatch(/0454 is not hosted/);
    });
    it("requires_apply_first passes once migration-state.json declares the migration hosted", () => {
      const hosted = deployContext({ hosted_migration_max: "0454", hosted_out_of_order: [] }, () => APPLY_FIRST);
      expect(checkPrReceipt(7, [...APP, M454], r454({ deploy_before_apply: "requires_apply_first", ...why }), hosted)).toEqual({ ok: true });
    });
    it("a version at or below the hosted max but listed unhosted_below is not hosted", () => {
      const gap = deployContext({ hosted_migration_max: "0455", hosted_out_of_order: [{ version: "0455", unhosted_below: ["0454"] }] }, () => APPLY_FIRST);
      const v = checkPrReceipt(7, [...APP, M454], r454({ deploy_before_apply: "requires_apply_first", ...why }), gap);
      expect(v.ok === false && v.reason).toMatch(/0454 is not hosted/);
    });
    it("safe passes while the migration is unhosted when no header orders apply-first", () => {
      expect(checkPrReceipt(7, [...APP, M454], r454({ deploy_before_apply: "safe", ...why }), at441({ [M454]: PLAIN }))).toEqual({ ok: true });
    });
    it("an ORDER apply-BEFORE header forbids safe", () => {
      const v = checkPrReceipt(7, [...APP, M454], r454({ deploy_before_apply: "safe", ...why }), at441());
      expect(v.ok === false && v.reason).toMatch(/must be "requires_apply_first"/);
    });
    it("requires_apply_first needs a migration whose header orders apply-first", () => {
      const hosted = deployContext({ hosted_migration_max: "0454", hosted_out_of_order: [] }, () => PLAIN);
      const v = checkPrReceipt(7, [...APP, M454], r454({ deploy_before_apply: "requires_apply_first", ...why }), hosted);
      expect(v.ok === false && v.reason).toMatch(/ORDER/);
    });
    it.each([
      ["a missing value", r454(why)],
      ["an unknown value", r454({ deploy_before_apply: "later", ...why })],
      ["a missing reason", r454({ deploy_before_apply: "safe" })],
      ["a blank reason", r454({ deploy_before_apply: "safe", deploy_before_apply_reason: " " })],
    ])("a receipt with migrations and %s fails", (_n, text) => {
      expect(checkPrReceipt(7, [...APP, M454], text, at441({ [M454]: PLAIN })).ok).toBe(false);
    });
    it("a receipt without migrations must not declare deploy_before_apply", () => {
      expect(checkPrReceipt(7, APP, good({ deploy_before_apply: "safe", ...why })).ok).toBe(false);
    });
    it("the header rule reads the leading comment block of the real apply-first migrations only", () => {
      const sql = (v: string) => readFileSync(path.join(ROOT, "supabase/migrations", readdirSync(path.join(ROOT, "supabase/migrations")).find((f) => f.startsWith(`${v}_`)) as string), "utf8");
      for (const v of ["0386", "0404", "0454"]) expect(declaresApplyFirst(sql(v)), v).toBe(true);
      for (const v of ["0030", "0210", "0453"]) expect(declaresApplyFirst(sql(v)), v).toBe(false);
    });
    it("every receipt in this checkout that declares deploy_before_apply agrees with its migration headers", () => {
      const dir = path.join(ROOT, "docs/production/pending-releases");
      const files = (p: string) => (existsSync(path.join(ROOT, p)) ? readFileSync(path.join(ROOT, p), "utf8") : null);
      for (const f of readdirSync(dir).filter((n) => n.endsWith(".json"))) {
        const text = readFileSync(path.join(dir, f), "utf8");
        const o = JSON.parse(text) as { pr: number; migrations: string[]; deploy_before_apply?: string };
        if (!o.migrations.length || o.deploy_before_apply === undefined) continue;
        const v = checkPrReceipt(o.pr, o.migrations, text, { migrationText: files, isHosted: () => true });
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
    const mb = git("merge-base", pr.base.sha, pr.head.sha).trim();
    const changed = git("diff", "--name-only", "--no-renames", mb, pr.head.sha).split("\n").filter(Boolean);
    let text: string | null = null;
    try {
      text = git("show", `${pr.head.sha}:docs/production/pending-releases/${pr.number}.json`);
    } catch {
      text = null;
    }
    const show = (ref: string) => {
      try {
        return git("show", ref);
      } catch {
        return null;
      }
    };
    const state = JSON.parse(git("show", `${pr.base.sha}:docs/production/migration-state.json`));
    const v = checkPrReceipt(pr.number, changed, text, deployContext(state, (p) => show(`${pr.head.sha}:${p}`)));
    expect(v.ok ? "ok" : v.reason).toBe("ok");
  });
});
