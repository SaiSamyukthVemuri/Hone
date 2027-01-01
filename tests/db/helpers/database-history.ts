// @ts-expect-error - .mjs utility ships without type declarations
import { expectedSchema } from "../../../scripts/database-history.mjs";
import { adminQuery } from "./harness";

export type DatabaseHistory = {
  kind: "repository" | "production";
  applied: ReadonlySet<string>;
  /** Public tables and own functions this exact list of migrations must produce, read from the migration sources. */
  tables: readonly string[];
  functions: ReadonlySet<string>;
};

/** Throws when the database has neither supported history (see scripts/database-history.mjs). */
export async function readDatabaseHistory(): Promise<DatabaseHistory> {
  const { rows } = await adminQuery("select version from supabase_migrations.schema_migrations order by version");
  const applied = (rows as { version: string }[]).map((r) => r.version);
  const expected = expectedSchema(applied) as { kind: DatabaseHistory["kind"]; tables: string[]; functions: string[] };
  return { kind: expected.kind, applied: new Set(applied), tables: expected.tables, functions: new Set(expected.functions) };
}
