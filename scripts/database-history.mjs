import { readFileSync } from "node:fs";
import path from "node:path";
import { getMigrationState } from "./migration-state.mjs";
import { buildSchemaSnapshot, REPO_ROOT } from "./schema-snapshot.mjs";

export const HOSTED_ONLY_SCHEMA_PATH = "supabase/hosted-only-schema.json";

export function readHostedOnlySchema() {
  return JSON.parse(readFileSync(path.join(REPO_ROOT, HOSTED_ONLY_SCHEMA_PATH), "utf8"));
}

/**
 * Which supported history a database has. "repository" is every migration file and nothing else. "production" is every version the
 * canonical record declares hosted (including the ones without a repository file), plus any declared-pending versions already applied on
 * top, as in a release rehearsal. Anything else is refused by name: an unknown history has no expected schema.
 */
export function classifyDatabaseHistory(applied, { repo, pending, withoutFile }) {
  const has = new Set(applied);
  const known = new Set([...repo, ...withoutFile]);
  const undeclared = [...has].filter((v) => !known.has(v)).sort();
  const hosted = [...repo.filter((v) => !pending.includes(v)), ...withoutFile];
  if (undeclared.length === 0) {
    if (repo.every((v) => has.has(v)) && !withoutFile.some((v) => has.has(v))) return "repository";
    if (hosted.every((v) => has.has(v))) return "production";
  }
  const missingFromRepository = repo.filter((v) => !has.has(v));
  const missingFromProduction = hosted.filter((v) => !has.has(v)).sort();
  throw new Error(
    "this database has neither the repository history nor the declared production history: " +
      `undeclared [${undeclared.join(", ")}], repository files not applied [${missingFromRepository.join(", ")}], ` +
      `declared hosted versions not applied [${missingFromProduction.join(", ")}]`,
  );
}

/** The public tables and functions a database with exactly these versions must have, read from the migration sources. */
export function expectedSchema(applied, state = getMigrationState(), hostedOnly = readHostedOnlySchema()) {
  const withoutFile = state.hosted_without_repo_file.map((e) => e.version);
  const kind = classifyDatabaseHistory(applied, { repo: state.versions, pending: state.pending_migrations, withoutFile });
  const has = new Set(applied);
  const fromFiles = buildSchemaSnapshot(undefined, (version) => has.has(version)).public;
  const extra = withoutFile.filter((v) => has.has(v)).map((v) => hostedOnly.migrations[v]);
  if (kind === "production") extra.push(hostedOnly.platform);
  return {
    kind,
    tables: [...new Set([...fromFiles.tables, ...extra.flatMap((e) => e.tables)])].sort(),
    functions: [...new Set([...fromFiles.functions, ...extra.flatMap((e) => e.functions)])].sort(),
  };
}
