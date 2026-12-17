import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, "..", "..");
export const DEFAULT_MIGRATIONS = path.join(REPO_ROOT, "supabase", "migrations");
export const DEFAULT_SEED = path.join(HERE, "seed.sql");
export const DEFAULT_SQL = path.join(HERE, "sql.mjs");
export const DEFAULT_ALLOWED = path.join(HERE, "allowed-seeded-tables.json");
export const DEFAULT_CACHE = process.env.HONE_DB_BASELINE_CACHE;

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

export function migrationsDigest(dir) {
  const names = readdirSync(dir).filter((n) => statSync(path.join(dir, n)).isFile()).sort();
  const lines = names.map((n) => `${n} ${sha256(readFileSync(path.join(dir, n)))}\n`);
  return { count: names.length, digest: sha256(lines.join("")) };
}

export function computeKey({ migrationsDir = DEFAULT_MIGRATIONS, seedFile = DEFAULT_SEED, sqlFile = DEFAULT_SQL, allowedFile = DEFAULT_ALLOWED } = {}) {
  const migrations = migrationsDigest(migrationsDir);
  const seed = sha256(readFileSync(seedFile));
  const sql = sha256(readFileSync(sqlFile));
  const allowed = sha256(readFileSync(allowedFile));
  const key = sha256(`migrations ${migrations.digest}\nseed ${seed}\nsql ${sql}\nallowed ${allowed}\n`);
  return { key, migrations, seed, sql, allowed };
}

export function entryDir(cacheDir, key) {
  return path.join(cacheDir, key);
}

export function lookup(cacheDir, inputs) {
  const k = computeKey(inputs);
  const dir = entryDir(cacheDir, k.key);
  if (!existsSync(dir)) return { ok: false, reason: `no baseline for these inputs (key ${k.key.slice(0, 12)}); build one from a fresh migration chain`, ...k };
  if (!existsSync(path.join(dir, "verified.json"))) return { ok: false, reason: `the entry for key ${k.key.slice(0, 12)} was never verified (no verified.json); seal it or rebuild`, ...k };
  return { ok: true, dir, ...k };
}
