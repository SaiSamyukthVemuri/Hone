import { describe, expect, it } from "vitest";
import SCHEMA_SNAPSHOT from "@/supabase/schema-snapshot.json";
import { EXPORT_RESOURCE_REGISTRY, STORAGE_RESOURCE_PREFIX } from "@/lib/export/resource-registry";
import { inventoryFor, RESOURCES_BY_DIVERGENT_MIGRATION, RESOURCES_WITHOUT_REPO_FILE } from "@/lib/export/resource-inventory";
import { migrationState } from "@/tests/migrations/helpers/migration-state";
// @ts-expect-error - .mjs utility ships without type declarations
import { classifyDatabaseHistory, expectedSchema, readHostedOnlySchema } from "../../scripts/database-history.mjs";
// @ts-expect-error - .mjs utility ships without type declarations
import { buildSchemaSnapshot } from "../../scripts/schema-snapshot.mjs";

type Schema = { kind: string; tables: string[]; functions: string[] };
const state = migrationState() as ReturnType<typeof migrationState> & { hosted_without_repo_file: { version: string }[] };
const withoutFile = state.hosted_without_repo_file.map((e) => e.version);
const hosted = [...state.versions.filter((v) => !state.pending_migrations.includes(v)), ...withoutFile];

describe("which history a database has", () => {
  const facts = { repo: ["0001", "0002", "0003", "0005"], pending: ["0002", "0005"], withoutFile: ["0004"] };
  const classify = (applied: string[]) => classifyDatabaseHistory(applied, facts) as string;
  it("accepts every repository file, or every declared hosted version with any declared-pending ones on top", () => {
    expect(classify(["0001", "0002", "0003", "0005"])).toBe("repository");
    expect(classify(["0001", "0003", "0004"])).toBe("production");
    expect(classify(["0001", "0003", "0004", "0005"])).toBe("production");
  });
  it.each([
    ["a repository file is missing", ["0001", "0002", "0003"]],
    ["a hosted version is missing", ["0001", "0004", "0005"]],
    ["a version is declared nowhere", ["0001", "0003", "0004", "0099"]],
    ["it is empty", []],
  ])("refuses a database where %s", (_, applied) => {
    expect(() => classify(applied)).toThrow(/neither the repository history nor the declared production history/);
  });
});

describe("the schema each history must have", () => {
  it("is the committed snapshot for the repository history", () => {
    const { kind, tables, functions } = expectedSchema(state.versions) as Schema;
    expect({ kind, tables, functions }).toEqual({ kind: "repository", ...SCHEMA_SNAPSHOT.public });
  });
  it("describes every hosted version without a repository file, and only those", () => {
    expect(Object.keys(readHostedOnlySchema().migrations).sort()).toEqual([...withoutFile].sort());
  });
  it("adds what only production has and drops what no applied migration creates", () => {
    const production = expectedSchema(hosted) as Schema;
    expect(production.kind).toBe("production");
    for (const v of withoutFile) expect(production.tables).toEqual(expect.arrayContaining(readHostedOnlySchema().migrations[v].tables));
    expect(SCHEMA_SNAPSHOT.public.functions).toEqual(expect.arrayContaining(["set_client_portrait"]));
    expect(production.functions).toEqual(expect.arrayContaining(["set_client_portrait", "has_studio_permission"]));
  });
});

describe("the export inventory names the right migration for each record type", () => {
  const tablesOf = (resources: readonly string[]) => resources.filter((r) => !r.startsWith(STORAGE_RESOURCE_PREFIX)).sort();
  it.each(Object.entries(RESOURCES_BY_DIVERGENT_MIGRATION))("%s provides exactly its record types, and its first one is a table", (version, resources) => {
    const without = (buildSchemaSnapshot(undefined, (v: string) => v !== version) as typeof SCHEMA_SNAPSHOT).public.tables;
    const provided = state.versions.includes(version)
      ? SCHEMA_SNAPSHOT.public.tables.filter((t) => !without.includes(t))
      : (readHostedOnlySchema().migrations[version].tables as string[]);
    expect(tablesOf(resources)).toEqual([...provided].sort());
    expect(resources[0].startsWith(STORAGE_RESOURCE_PREFIX)).toBe(false);
  });
  it("covers every record type without a repository file, once, and never an exported file", () => {
    const all = Object.values(RESOURCES_BY_DIVERGENT_MIGRATION).flat() as string[];
    expect(new Set(all).size).toBe(all.length);
    expect(Object.keys(RESOURCES_WITHOUT_REPO_FILE).filter((r) => r in EXPORT_RESOURCE_REGISTRY)).toEqual([]);
    for (const r of all) expect((RESOURCES_WITHOUT_REPO_FILE[r] ?? EXPORT_RESOURCE_REGISTRY[r])?.kind, r).toMatch(/^(pending|excluded)$/);
    expect(Object.keys(RESOURCES_WITHOUT_REPO_FILE).filter((r) => !all.includes(r))).toEqual([]);
  });
  it("equals the registry on the repository history", () => {
    expect([...inventoryFor((m) => state.versions.includes(m)).resources].sort()).toEqual(Object.keys(EXPORT_RESOURCE_REGISTRY).sort());
  });
});
