import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

/**
 * HON-144 repository hardening (audit batch S1).
 *
 * The production ruleset's required checks, CODEOWNERS, Dependabot and the
 * disclosure policy are repository FILES here, so a reviewer can see them in a
 * diff and CI can hold them to the workflow that actually runs. Nothing in this
 * file calls GitHub: the live ruleset is compared by the operator, read-only,
 * with the command recorded in `.github/required-checks.json`.
 */

// js-yaml is reached the same way tests/ci/ci-config.test.ts reaches it (a
// transitive dev dependency without type declarations).
const nodeRequire = createRequire(path.resolve("package.json"));
const yaml = nodeRequire("js-yaml") as { load(src: string): unknown };

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);

const CI_PATH = ".github/workflows/ci.yml";
const MANIFEST_PATH = ".github/required-checks.json";
const CODEOWNERS_PATH = ".github/CODEOWNERS";
const DEPENDABOT_PATH = ".github/dependabot.yml";
const SECURITY_PATH = "SECURITY.md";
const OWNER = "@SaiSamyukthVemuri";

const ciDoc = yaml.load(readFileSync(CI_PATH, "utf8"));
const ciJobs: Rec = isRec(ciDoc) && isRec(ciDoc.jobs) ? ciDoc.jobs : {};

/** Every ci.yml job's display name, by job id. A missing `name` displays as the id. */
const jobNames: Array<{ id: string; name: string }> = Object.entries(ciJobs).map(([id, def]) => ({
  id,
  name: isRec(def) && typeof def.name === "string" ? def.name : id,
}));
const isDynamic = (name: string) => name.includes("${{");

type Manifest = {
  ruleset: { name: string; id: number };
  integration_id: number;
  workflow: string;
  required: string[];
  not_required: Array<{ name: string; reason: string }>;
};

describe("required checks are checked in and match the CI that reports them", () => {
  it("the manifest exists and has the expected shape", () => {
    expect(existsSync(MANIFEST_PATH), `${MANIFEST_PATH} must exist`).toBe(true);
  });

  const manifest = (existsSync(MANIFEST_PATH)
    ? JSON.parse(readFileSync(MANIFEST_PATH, "utf8"))
    : { required: [], not_required: [] }) as Manifest;

  it("names the production ruleset, the GitHub Actions integration and ci.yml", () => {
    expect(manifest.ruleset).toEqual({ name: "hone-production-no-rewrite", id: 24719346 });
    expect(manifest.integration_id).toBe(15368);
    expect(manifest.workflow).toBe(CI_PATH);
  });

  it("lists each required context once", () => {
    expect(manifest.required.length).toBeGreaterThan(0);
    expect(new Set(manifest.required).size).toBe(manifest.required.length);
  });

  it("every required context is the stable name of exactly one ci.yml job", () => {
    for (const ctx of manifest.required) {
      const owners = jobNames.filter((j) => j.name === ctx);
      expect(owners.map((j) => j.id), `required check "${ctx}"`).toHaveLength(1);
      expect(isDynamic(ctx), `required check "${ctx}" must not be a dynamic (matrix) name`).toBe(false);
    }
  });

  it("no job that says it is not required is listed as required", () => {
    for (const ctx of manifest.required) {
      expect(ctx).not.toMatch(/not required/i);
    }
  });

  it("every static ci.yml job is classified exactly once: required or not_required with a reason", () => {
    const notRequired = manifest.not_required.map((n) => n.name);
    for (const n of manifest.not_required) {
      expect(n.reason.trim().length, `reason for "${n.name}"`).toBeGreaterThan(10);
      expect(manifest.required, `"${n.name}" is in both lists`).not.toContain(n.name);
    }
    const staticNames = jobNames.map((j) => j.name).filter((n) => !isDynamic(n)).sort();
    expect([...manifest.required, ...notRequired].sort()).toEqual(staticNames);
  });

  it("ci.yml reports these checks on pull requests", () => {
    const on = isRec(ciDoc) ? ciDoc.on : undefined;
    expect(isRec(on) && "pull_request" in on).toBe(true);
  });
});

describe("CODEOWNERS", () => {
  const text = existsSync(CODEOWNERS_PATH) ? readFileSync(CODEOWNERS_PATH, "utf8") : "";
  const rules = text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"))
    .map((l) => {
      const [pattern, ...owners] = l.split(/\s+/);
      return { pattern, owners };
    });

  it("exists in .github/", () => {
    expect(existsSync(CODEOWNERS_PATH)).toBe(true);
  });

  it("every rule names at least one owner, and only the repository owner", () => {
    expect(rules.length).toBeGreaterThan(0);
    for (const r of rules) {
      expect(r.owners.length, `rule "${r.pattern}"`).toBeGreaterThan(0);
      for (const o of r.owners) expect(o, `owner on "${r.pattern}"`).toBe(OWNER);
    }
  });

  it("covers the default, the CI and repository settings, and migrations", () => {
    const patterns = rules.map((r) => r.pattern);
    for (const p of ["*", "/.github/", "/supabase/migrations/"]) expect(patterns).toContain(p);
  });

  it("has no rule for a path that does not exist", () => {
    for (const r of rules.filter((x) => x.pattern.startsWith("/"))) {
      expect(existsSync(r.pattern.slice(1)), `CODEOWNERS path ${r.pattern}`).toBe(true);
    }
  });
});

describe("Dependabot version updates", () => {
  const doc = existsSync(DEPENDABOT_PATH) ? yaml.load(readFileSync(DEPENDABOT_PATH, "utf8")) : null;
  const updates = (isRec(doc) && Array.isArray(doc.updates) ? doc.updates : []) as Rec[];
  const byEco = (eco: string) => updates.find((u) => u["package-ecosystem"] === eco);

  it("exists, is version 2, and covers exactly GitHub Actions and npm at the root", () => {
    expect(isRec(doc) && doc.version).toBe(2);
    expect(updates.map((u) => u["package-ecosystem"]).sort()).toEqual(["github-actions", "npm"]);
    for (const u of updates) {
      expect(u.directory).toBe("/");
      expect(isRec(u.schedule) && typeof u.schedule.interval === "string").toBe(true);
    }
  });

  it("follows the default branch, so a rename to main needs no edit here", () => {
    for (const u of updates) expect(u, "no target-branch").not.toHaveProperty("target-branch");
  });

  it("never proposes a supabase/setup-cli major bump (CLAUDE.md §5: v1 is a grants-parity invariant)", () => {
    const gha = byEco("github-actions");
    const ignore = (isRec(gha) && Array.isArray(gha.ignore) ? gha.ignore : []) as Rec[];
    const rule = ignore.find((i) => i["dependency-name"] === "supabase/setup-cli");
    expect(rule, "supabase/setup-cli ignore rule").toBeDefined();
    expect(rule?.["update-types"]).toContain("version-update:semver-major");
  });

  it("keeps npm pull requests bounded", () => {
    const npm = byEco("npm");
    const limit = isRec(npm) ? npm["open-pull-requests-limit"] : undefined;
    expect(typeof limit === "number" && limit >= 1 && limit <= 5).toBe(true);
  });
});

describe("SECURITY.md", () => {
  const text = existsSync(SECURITY_PATH) ? readFileSync(SECURITY_PATH, "utf8") : "";

  it("exists at the repository root and points reporters at private reporting", () => {
    expect(existsSync(SECURITY_PATH)).toBe(true);
    expect(text).toMatch(/Report a vulnerability/);
    expect(text).toMatch(/do not open a public issue/i);
  });

  it("names no personal address; only a hone.care role mailbox", () => {
    const emails = text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) ?? [];
    for (const e of emails) expect(e).toMatch(/^(security|privacy|support|hello)@hone\.care$/);
  });

  it("does not hard-code the production branch name", () => {
    expect(text).not.toContain("claude/build-hone-saas-hOex7");
  });
});
