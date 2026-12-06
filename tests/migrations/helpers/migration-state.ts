// @ts-expect-error - .mjs utility ships without type declarations
import { getMigrationState, scanMigrations } from "../../../scripts/migration-state.mjs";

export type MigrationState = {
  repo_migration_max: string;
  repo_migration_max_number: number;
  next_free_migration: string;
  next_free_migration_number: number;
  total_migrations_in_repo: number;
  permanently_skipped: string[];
  hosted_migration_max: string;
  hosted_migration_max_number: number;
  hosted_applied_at: string | null;
  hosted_applied_at_precision: string | null;
  repo_equals_hosted: boolean;
  pending_migrations: string[];
  versions: string[];
  files: string[];
};

export const migrationState = (): MigrationState => getMigrationState() as MigrationState;
export const migrationFiles = (): string[] => migrationState().files;
export const migrationVersions = (): string[] => migrationState().versions;

export function isRepoMax(version: string): boolean {
  return migrationState().repo_migration_max === version;
}

export function versionsAbove(version: string): string[] {
  const n = Number.parseInt(version, 10);
  return migrationVersions().filter((v) => Number.parseInt(v, 10) > n);
}

export function countVersion(version: string): number {
  return migrationVersions().filter((v) => v === version).length;
}

export function fileForVersion(version: string): string {
  const f = migrationFiles().find((x) => x.startsWith(`${version}_`));
  if (!f) throw new Error(`no migration file for version ${version}`);
  return f;
}

export { scanMigrations };
