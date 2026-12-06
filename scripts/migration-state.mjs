#!/usr/bin/env node
// ---------------------------------------------------------------------------
// Canonical migration-state utility.
//
// WHY THIS EXISTS
// Before this, the repository migration max was hard-coded in 18 places: a
// `toBe(165)` here, a `/^01(6[6-9]|[7-9]\d)_/` "trip on the next one" regex
// there, plus scripts/verify-production.mjs and the docs guards. Every new
// migration meant a mechanical edit across all of them, and the pins lived in
// BOTH tests/migrations/ and tests/docs/ and tests/scripts/, so a run scoped to
// the "obviously relevant" directory missed some and CI went red after push.
// That happened on 0163, 0164 and 0165.
//
// Repository state is DERIVABLE from filenames, so it is derived here, once.
//
// HOSTED state is NOT derivable from the repo: a file on disk says nothing
// about what production has applied. That single fact stays declared in the
// canonical ledger record (docs/production/migration-state.json) and is read
// from there, never duplicated.
//
// Usage:
//   node scripts/migration-state.mjs           # human summary
//   node scripts/migration-state.mjs --json    # machine-readable
// Import:
//   import { getMigrationState } from "./scripts/migration-state.mjs";
// ---------------------------------------------------------------------------

import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = join(HERE, "..");
export const MIGRATIONS_DIR = join(REPO_ROOT, "supabase", "migrations");
export const CANONICAL_STATE_FILE = join(
  REPO_ROOT,
  "docs",
  "production",
  "migration-state.json",
);

/**
 * Reserved numbers are ALSO declared as one marker file per number in this directory (docs/production/reserved-migrations/NNNN), so two
 * pull requests that add or remove different reservations never edit the same line. The single array in the canonical record is still
 * honoured. A README.md is the only other name allowed.
 */
export const RESERVED_DIR = join(REPO_ROOT, "docs", "production", "reserved-migrations");

/** Migration numbers deliberately never used. Documented, not guessed. */
// 0158: see the migration ledger. 0425: claimed by #2012 and vacated before any apply anywhere (#2012 renumbered to 0429, HON-93).
export const PERMANENTLY_SKIPPED = Object.freeze([158, 425]);

const FILENAME_RE = /^(\d{4})_([a-z0-9_]+)\.sql$/;

export class MigrationStateError extends Error {}

function pad(n) {
  return String(n).padStart(4, "0");
}

/**
 * Scan supabase/migrations and derive repository state.
 * Throws on malformed prefixes and duplicate versions: a silent pass there is
 * exactly how a bad migration number would reach production.
 */
export function scanMigrations(dir = MIGRATIONS_DIR) {
  if (!existsSync(dir)) {
    throw new MigrationStateError(`migrations directory not found: ${dir}`);
  }
  const all = readdirSync(dir).filter((f) => f.endsWith(".sql"));

  const malformed = all.filter((f) => !FILENAME_RE.test(f));
  if (malformed.length > 0) {
    throw new MigrationStateError(
      `malformed migration filename(s): ${malformed.join(", ")}. ` +
        `Expected NNNN_snake_case_name.sql with a four-digit prefix.`,
    );
  }

  const entries = all
    .map((file) => {
      const m = FILENAME_RE.exec(file);
      return { file, version: m[1], number: Number.parseInt(m[1], 10), name: m[2] };
    })
    .sort((a, b) => a.number - b.number);

  const seen = new Map();
  const duplicates = [];
  for (const e of entries) {
    if (seen.has(e.number)) duplicates.push({ number: e.number, files: [seen.get(e.number), e.file] });
    else seen.set(e.number, e.file);
  }
  if (duplicates.length > 0) {
    throw new MigrationStateError(
      `duplicate migration version(s): ` +
        duplicates.map((d) => `${pad(d.number)} (${d.files.join(" and ")})`).join("; ") +
        `. Two migrations must never share a number.`,
    );
  }

  if (entries.length === 0) {
    throw new MigrationStateError("no migrations found");
  }

  return entries;
}

/** The one canonical declaration of hosted state (not derivable from files). */
export function readCanonicalRecord(file = CANONICAL_STATE_FILE) {
  if (!existsSync(file)) {
    throw new MigrationStateError(
      `canonical migration-state record not found: ${file}. ` +
        `Hosted state cannot be derived from filenames and must be declared once.`,
    );
  }
  const raw = JSON.parse(readFileSync(file, "utf8"));
  for (const k of ["hosted_migration_max", "hosted_applied_at", "hosted_note"]) {
    if (!(k in raw)) {
      throw new MigrationStateError(`canonical record missing required key: ${k}`);
    }
  }
  if (!/^\d{4}$/.test(raw.hosted_migration_max)) {
    throw new MigrationStateError(
      `hosted_migration_max must be a four-digit string, got ${JSON.stringify(raw.hosted_migration_max)}`,
    );
  }
  // NULL IS A LEGITIMATE VALUE, and 0186's is null: its exact apply date/time
  // was never captured, so the field is left empty rather than filled with the
  // nearest plausible value. A non-null value must still be the ISO date or
  // instant every earlier record uses — accepting any string would let a
  // consumer's date parsing fail on something that loaded cleanly.
  const appliedAt = raw.hosted_applied_at;
  if (
    appliedAt !== null &&
    !(typeof appliedAt === "string" &&
      /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}Z)?$/.test(appliedAt))
  ) {
    throw new MigrationStateError(
      `hosted_applied_at must be null or YYYY-MM-DD[THH:MM:SSZ], got ${JSON.stringify(appliedAt)}`,
    );
  }
  return raw;
}

/**
 * The operator's apply records come in three shapes under the 01-ops handoff folder, and the record must be for THIS version:
 *   01-ops/RECORD-NNNN-APPLIED-YYYYMMDD.md
 *   01-ops/NNNN-APPLY-RESULT-YYYYMMDDTHHMMZ.md
 *   01-ops/rmin-NNNN-apply-YYYYMMDD/NOTES.md
 */
export function applyRecordNamesVersion(path, version) {
  if (typeof path !== "string" || !/^\d{4}$/.test(version)) return false;
  return [
    new RegExp(`^01-ops/RECORD-${version}-APPLIED-\\d{8}\\.md$`),
    new RegExp(`^01-ops/${version}-APPLY-RESULT-\\d{8}T\\d{4}Z\\.md$`),
    new RegExp(`^01-ops/rmin-${version}-apply-\\d{8}/NOTES\\.md$`),
  ].some((re) => re.test(path));
}

/**
 * OUT-OF-ORDER STAGES. A stage may apply a migration ahead of lower, still
 * unapplied ones (0248 ahead of 0247). The canonical record declares each such
 * migration in `hosted_out_of_order`:
 *
 *   [{ "version": "0248", "unhosted_below": ["0247"] }]
 *
 * meaning: 0248 IS hosted, and 0247 is deliberately NOT hosted yet. This is the
 * only way a number at or below the hosted max may be absent from production.
 *
 * A migration production HAS applied whose file is not in this tree yet is declared in `hosted_without_repo_file`
 * ([{ "version": "0301", "apply_record": "01-ops/RECORD-0301-APPLIED-20261106.md" }]); it is neither a gap nor unhosted.
 * It is refused when it has a repo file, is above the hosted max, lacks an apply record, is duplicated, or also appears in
 * `unhosted_below` or as a hosted_out_of_order entry.
 *
 * Two failures, both fatal in tests/docs/canonical-production-facts.test.ts:
 *   undeclared_gaps       a number between the first migration and the hosted
 *                         max that has no repo file, is not permanently
 *                         skipped and is not named in any `unhosted_below`
 *   invalid_declarations  an entry that cannot be true: not a four-digit
 *                         version, above the hosted max (declared hosted but
 *                         not hosted), no repo file, listing a version at or
 *                         above itself, a duplicate, or one that is both
 *                         declared hosted and declared unhosted
 * Pure on its inputs so the negative controls can drive it directly.
 */
export function evaluateOutOfOrder({ numbers, hostedMaxNumber, skipped = PERMANENTLY_SKIPPED, declared = [], hostedWithoutFile = [] }) {
  const present = new Set(numbers);
  const invalid = [];
  const asNumber = (v) => (typeof v === "string" && /^\d{4}$/.test(v) ? Number.parseInt(v, 10) : null);

  if (!Array.isArray(declared)) {
    return { undeclared_gaps: [], invalid_declarations: ["hosted_out_of_order must be an array"] };
  }
  const hostedDeclared = new Set();
  const unhostedDeclared = new Set();
  for (const entry of declared) {
    const n = asNumber(entry?.version);
    if (n === null) {
      invalid.push(`entry has no four-digit version: ${JSON.stringify(entry)}`);
      continue;
    }
    const label = pad(n);
    if (hostedDeclared.has(n)) invalid.push(`${label} is declared twice`);
    hostedDeclared.add(n);
    if (n > hostedMaxNumber) invalid.push(`${label} is declared hosted but is above hosted_migration_max`);
    if (!present.has(n)) invalid.push(`${label} is declared hosted but has no repo file`);
    const below = entry.unhosted_below;
    if (!Array.isArray(below) || below.length === 0) {
      invalid.push(`${label} must list at least one unhosted_below version`);
      continue;
    }
    for (const b of below) {
      const bn = asNumber(b);
      if (bn === null) invalid.push(`${label} lists a malformed unhosted_below version: ${JSON.stringify(b)}`);
      else if (bn >= n) invalid.push(`${label} lists ${pad(bn)}, which is not below it`);
      else unhostedDeclared.add(bn);
    }
  }
  for (const n of unhostedDeclared) {
    if (hostedDeclared.has(n)) invalid.push(`${pad(n)} is declared both hosted and unhosted`);
  }

  // HOSTED WITHOUT A REPO FILE. A migration production HAS applied whose file is not in this tree yet (its carrier PR has not merged).
  // `unhosted_below` cannot say that (it means "deliberately NOT hosted"), and a hosted_out_of_order entry requires a repo file.
  // Each entry is { version, apply_record }; the apply record is the operator's record the claim comes from.
  const withoutFile = new Set();
  if (!Array.isArray(hostedWithoutFile)) {
    invalid.push("hosted_without_repo_file must be an array");
  } else {
    for (const entry of hostedWithoutFile) {
      const n = asNumber(entry?.version);
      if (n === null) {
        invalid.push(`hosted_without_repo_file entry has no four-digit version: ${JSON.stringify(entry)}`);
        continue;
      }
      const label = pad(n);
      if (withoutFile.has(n)) invalid.push(`${label} is declared twice in hosted_without_repo_file`);
      withoutFile.add(n);
      for (const k of Object.keys(entry)) {
        if (k !== "version" && k !== "apply_record") invalid.push(`${label} has an unknown key: ${k}`);
      }
      if (typeof entry.apply_record !== "string" || entry.apply_record.trim() === "") {
        invalid.push(`${label} must name the apply record it comes from (apply_record)`);
      } else if (!applyRecordNamesVersion(entry.apply_record, label)) {
        invalid.push(`${label} apply_record is not an operator apply-record path for ${label}: ${JSON.stringify(entry.apply_record)}`);
      }
      if (n > hostedMaxNumber) invalid.push(`${label} is declared hosted_without_repo_file but is above hosted_migration_max`);
      if (present.has(n)) invalid.push(`${label} is declared hosted_without_repo_file but has a repo file`);
      if (unhostedDeclared.has(n)) invalid.push(`${label} is declared both hosted_without_repo_file and unhosted_below`);
      if (hostedDeclared.has(n)) invalid.push(`${label} is declared both hosted_without_repo_file and a hosted_out_of_order entry`);
    }
  }

  const first = Math.min(...numbers);
  const skippedSet = new Set(skipped);
  const gaps = [];
  for (let n = first; n <= hostedMaxNumber; n += 1) {
    if (!present.has(n) && !skippedSet.has(n) && !unhostedDeclared.has(n) && !withoutFile.has(n)) gaps.push(pad(n));
  }
  return { undeclared_gaps: gaps, invalid_declarations: invalid };
}

/**
 * RESERVED-UNALLOCATED NUMBERS ABOVE THE HOSTED MAX. Several numbers between the hosted max and a pending migration can be held by
 * work that is not in this tree yet (a claimed but unmerged migration). The canonical record declares them once:
 *
 *   "reserved_unallocated_above_hosted": ["0275", "0276"]
 *
 * meaning: those numbers are deliberately absent from the repo (not a hole), and are neither hosted nor available. A declaration is valid
 * only when it is a strictly ascending list of four-digit strings, every one STRICTLY between the hosted max and the repo max, and none has
 * a repo file (a number that has a file is pending, not reserved). Anything else is invalid, and the pending-suffix shape rule is not
 * relaxed for it. Pure on its inputs.
 */
export function evaluateReserved({ numbers, hostedMaxNumber, repoMaxNumber, declared }) {
  const invalid = [];
  if (declared === undefined) return { reserved: [], invalid };
  if (!Array.isArray(declared)) {
    return { reserved: [], invalid: ["reserved_unallocated_above_hosted must be an array"] };
  }
  const present = new Set(numbers);
  const reserved = [];
  let prev = -1;
  for (const v of declared) {
    if (!(typeof v === "string" && /^\d{4}$/.test(v))) {
      invalid.push(`${JSON.stringify(v)} is not a four-digit string`);
      continue;
    }
    const n = Number.parseInt(v, 10);
    if (n <= prev) invalid.push(`${v} is not strictly ascending (duplicate or out of order)`);
    prev = Math.max(prev, n);
    if (n <= hostedMaxNumber) invalid.push(`${v} is at or below the hosted max ${pad(hostedMaxNumber)}; use hosted_out_of_order for that`);
    else if (n >= repoMaxNumber) invalid.push(`${v} is not below the repo max ${pad(repoMaxNumber)}, so it cannot be a hole under it`);
    if (present.has(n)) invalid.push(`${v} is declared reserved but has a repo file (it is pending, not reserved)`);
    reserved.push(v);
  }
  return { reserved: invalid.length ? [] : reserved, invalid };
}

/**
 * Reserved numbers declared as marker files. `names` are the directory entries. A four-digit name is a reservation; README.md is ignored;
 * anything else is invalid (a typo must not silently reserve nothing). Pure on its inputs.
 */
export function reservedFromDirectory(names) {
  const declared = [];
  const invalid = [];
  for (const n of names) {
    if (n === "README.md") continue;
    if (/^\d{4}$/.test(n)) declared.push(n);
    else invalid.push(`reserved-migrations/${n} is not a four-digit marker file name`);
  }
  declared.sort();
  return { declared, invalid };
}

/**
 * Combine the array in the canonical record with the directory markers. A number declared in BOTH is invalid (ambiguous ownership);
 * a non-array record value is passed through so evaluateReserved reports it. Pure on its inputs.
 */
export function mergeReservedDeclarations(arrayDeclared, dirDeclared) {
  if (arrayDeclared === undefined) return { declared: dirDeclared.length ? dirDeclared : undefined, invalid: [] };
  if (!Array.isArray(arrayDeclared)) return { declared: arrayDeclared, invalid: [] };
  // The canonical array is validated AS WRITTEN (strictly ascending, four-digit, no duplicates) by evaluateReserved.
  // Merging would sort and de-duplicate it and so hide exactly those errors, so a malformed array, or one with no
  // markers beside it, is passed through untouched.
  const strictlyAscending = arrayDeclared.every((v, i) => typeof v === "string" && /^\d{4}$/.test(v) && (i === 0 || arrayDeclared[i - 1] < v));
  if (!strictlyAscending || dirDeclared.length === 0) return { declared: arrayDeclared, invalid: [] };
  const invalid = [];
  const inArray = new Set(arrayDeclared);
  for (const v of dirDeclared) if (inArray.has(v)) invalid.push(`${v} is declared reserved both in the canonical record array and as a marker file`);
  const merged = [...new Set([...arrayDeclared, ...dirDeclared])];
  const ok = merged.every((v) => typeof v === "string" && /^\d{4}$/.test(v));
  if (ok) merged.sort();
  return { declared: merged, invalid };
}

/**
 * Repo migration files that hosted has NOT applied. Everything above the hosted
 * max, PLUS every version a declaration lists as unhosted_below that has a repo
 * file (F-OOO-1): a stage that put 0248 ahead of 0247 leaves 0247 BELOW the
 * hosted max, where "number > hosted max" alone would never call it pending even
 * after its file lands in the repo. Pure on its inputs.
 */
export function pendingMigrationVersions({ entries, hostedMaxNumber, declared = [] }) {
  const unhosted = new Set();
  if (Array.isArray(declared)) {
    for (const entry of declared) {
      for (const b of Array.isArray(entry?.unhosted_below) ? entry.unhosted_below : []) {
        if (typeof b === "string" && /^\d{4}$/.test(b)) unhosted.add(Number.parseInt(b, 10));
      }
    }
  }
  return entries
    .filter((e) => e.number > hostedMaxNumber || unhosted.has(e.number))
    .map((e) => e.version);
}

/**
 * Full state: repository facts DERIVED, hosted facts DECLARED.
 */
export function getMigrationState({ dir, canonicalFile, reservedDir } = {}) {
  const entries = scanMigrations(dir);
  const numbers = entries.map((e) => e.number);
  const repoMaxNumber = numbers[numbers.length - 1];

  // The next free number skips any permanently-skipped slot.
  let next = repoMaxNumber + 1;
  while (PERMANENTLY_SKIPPED.includes(next)) next += 1;

  const record = readCanonicalRecord(canonicalFile);
  const hostedMaxNumber = Number.parseInt(record.hosted_migration_max, 10);

  const pending = pendingMigrationVersions({
    entries,
    hostedMaxNumber,
    declared: record.hosted_out_of_order ?? [],
  });

  const outOfOrder = evaluateOutOfOrder({
    numbers,
    hostedMaxNumber,
    declared: record.hosted_out_of_order ?? [],
    hostedWithoutFile: record.hosted_without_repo_file ?? [],
  });

  // The marker directory is read for the real record only; a caller that supplies its own canonicalFile (a test) opts in explicitly.
  const markerDir = reservedDir ?? (canonicalFile === undefined ? RESERVED_DIR : undefined);
  const markers = markerDir !== undefined && existsSync(markerDir)
    ? reservedFromDirectory(readdirSync(markerDir))
    : { declared: [], invalid: [] };
  const mergedReserved = mergeReservedDeclarations(record.reserved_unallocated_above_hosted, markers.declared);
  const reservedEval = evaluateReserved({
    numbers,
    hostedMaxNumber,
    repoMaxNumber,
    declared: mergedReserved.declared,
  });
  reservedEval.invalid.push(...markers.invalid, ...mergedReserved.invalid);
  if (reservedEval.invalid.length) reservedEval.reserved = [];

  return {
    repo_migration_max: pad(repoMaxNumber),
    repo_migration_max_number: repoMaxNumber,
    next_free_migration: pad(next),
    next_free_migration_number: next,
    total_migrations_in_repo: entries.length,
    permanently_skipped: PERMANENTLY_SKIPPED.map(pad),
    hosted_migration_max: record.hosted_migration_max,
    hosted_migration_max_number: hostedMaxNumber,
    hosted_applied_at: record.hosted_applied_at,
    // Travels WITH hosted_applied_at, never separately. That field is not
    // guaranteed to be a full instant: 0182's apply was reported with no clock
    // reading attached, so it carries a calendar DATE. Emitting the bare date
    // without this qualifier is exactly how a machine consumer ends up parsing
    // it as the fabricated instant the qualifier exists to prevent. Null when
    // the record declares an unqualified value.
    hosted_applied_at_precision: record.hosted_applied_at_precision ?? null,
    hosted_note: record.hosted_note,
    repo_equals_hosted: repoMaxNumber === hostedMaxNumber,
    pending_migrations: pending,
    hosted_out_of_order: record.hosted_out_of_order ?? [],
    hosted_without_repo_file: record.hosted_without_repo_file ?? [],
    reserved_unallocated_above_hosted: reservedEval.reserved,
    invalid_reserved_declarations: reservedEval.invalid,
    undeclared_gaps: outOfOrder.undeclared_gaps,
    invalid_out_of_order_declarations: outOfOrder.invalid_declarations,
    versions: entries.map((e) => e.version),
    files: entries.map((e) => e.file),
  };
}

/** Convenience for tests: assert nothing above the repo max exists. */
export function assertIsRepoMax(version, opts) {
  const s = getMigrationState(opts);
  if (s.repo_migration_max !== version) {
    throw new MigrationStateError(
      `expected ${version} to be the repo migration max, but it is ${s.repo_migration_max}`,
    );
  }
  return s;
}

if (process.argv[1] && process.argv[1].endsWith("migration-state.mjs")) {
  const state = getMigrationState();
  if (process.argv.includes("--json")) {
    console.log(JSON.stringify(state, null, 2));
  } else {
    console.log(`repo max            ${state.repo_migration_max}`);
    console.log(`hosted max          ${state.hosted_migration_max}`);
    console.log(
      // Null renders as words, not as a bare "null" that reads like a broken
      // tool. 0186's apply date/time was never captured.
      `hosted applied at   ${state.hosted_applied_at ?? "NOT CAPTURED"}` +
        (state.hosted_applied_at_precision ? ` (precision qualified — see the canonical record)` : ""),
    );
    console.log(`next free           ${state.next_free_migration}`);
    console.log(`total in repo       ${state.total_migrations_in_repo}`);
    console.log(`permanently skipped ${state.permanently_skipped.join(", ") || "(none)"}`);
    console.log(
      `pending             ${state.pending_migrations.join(", ") || "(none, repo == hosted)"}`,
    );
  }
}
