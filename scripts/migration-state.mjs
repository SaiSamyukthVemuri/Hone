#!/usr/bin/env node

import { readdirSync, readFileSync, existsSync, lstatSync } from "node:fs";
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

export const RESERVED_DIR = join(REPO_ROOT, "docs", "production", "reserved-migrations");

export const PERMANENTLY_SKIPPED = Object.freeze([158, 425]);

const FILENAME_RE = /^(\d{4})_([a-z0-9_]+)\.sql$/;

export class MigrationStateError extends Error {}

function pad(n) {
  return String(n).padStart(4, "0");
}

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

export function applyRecordNamesVersion(path, version) {
  if (typeof path !== "string" || !/^\d{4}$/.test(version)) return false;
  return [
    new RegExp(`^01-ops/RECORD-${version}-APPLIED-\\d{8}\\.md$`),
    new RegExp(`^01-ops/${version}-APPLY-RESULT-\\d{8}T\\d{4}Z\\.md$`),
    new RegExp(`^01-ops/rmin-${version}-apply-\\d{8}/NOTES\\.md$`),
  ].some((re) => re.test(path));
}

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

export function mergeReservedDeclarations(arrayDeclared, dirDeclared) {
  if (arrayDeclared === undefined) return { declared: dirDeclared.length ? dirDeclared : undefined, invalid: [] };
  if (!Array.isArray(arrayDeclared)) return { declared: arrayDeclared, invalid: [] };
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

// Constraint: Keep overtaken reservations until a migration replaces each marker and its hold.
function heldMarkers(record, markerDir, markers, numbers, hosted, outOfOrder) {
  const versions = record.held_markers_below_hosted;
  if (versions === undefined) return { held: [], invalid: [] };
  if (!Array.isArray(versions)) {
    return { held: [], invalid: ["held_markers_below_hosted must be an array"] };
  }
  const invalid = [];
  if (versions.length && (outOfOrder.invalid_declarations.length || outOfOrder.undeclared_gaps.length)) {
    invalid.push("a held marker needs valid out-of-order declarations and a complete ledger");
  }
  const gaps = new Set();
  for (const entry of Array.isArray(record.hosted_out_of_order) ? record.hosted_out_of_order : []) {
    if (Array.isArray(entry?.unhosted_below)) for (const v of entry.unhosted_below) gaps.add(v);
  }
  for (const [index, v] of versions.entries()) {
    if (typeof v !== "string" || !/^\d{4}$/.test(v)) {
      invalid.push("a held marker must be a four-digit string");
      continue;
    }
    const n = Number(v);
    if (index && versions[index - 1] >= v) invalid.push(`${v} is a duplicate or out of order`);
    if (n < numbers[0] || n >= hosted || PERMANENTLY_SKIPPED.includes(n) || !gaps.has(v)) {
      invalid.push(`${v} is not a recorded gap below the hosted maximum`);
    }
    if (numbers.includes(n)) invalid.push(`${v} is held but has a migration file`);
    if (!markers.includes(v)) {
      invalid.push(`${v} is held without its marker file`);
      continue;
    }
    const marker = lstatSync(join(markerDir, v));
    if (!marker.isFile() || marker.size !== 0) invalid.push(`${v} needs a regular empty marker file`);
  }
  return { held: invalid.length ? [] : versions, invalid };
}

export function getMigrationState({ dir, canonicalFile, reservedDir } = {}) {
  const entries = scanMigrations(dir);
  const numbers = entries.map((e) => e.number);
  const repoMaxNumber = numbers[numbers.length - 1];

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

  const markerDir = reservedDir ?? (canonicalFile === undefined ? RESERVED_DIR : undefined);
  const markers = markerDir !== undefined && existsSync(markerDir)
    ? reservedFromDirectory(readdirSync(markerDir))
    : { declared: [], invalid: [] };
  const below = heldMarkers(record, markerDir, markers.declared, numbers, hostedMaxNumber, outOfOrder);
  const above = markers.declared.filter((v) => !below.held.includes(v));
  const mergedReserved = mergeReservedDeclarations(record.reserved_unallocated_above_hosted, above);
  const reservedEval = evaluateReserved({
    numbers,
    hostedMaxNumber,
    repoMaxNumber,
    declared: mergedReserved.declared,
  });
  reservedEval.invalid.push(...markers.invalid, ...mergedReserved.invalid, ...below.invalid);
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
    hosted_applied_at_precision: record.hosted_applied_at_precision ?? null,
    hosted_note: record.hosted_note,
    repo_equals_hosted: repoMaxNumber === hostedMaxNumber,
    pending_migrations: pending,
    hosted_out_of_order: record.hosted_out_of_order ?? [],
    hosted_without_repo_file: record.hosted_without_repo_file ?? [],
    held_markers_below_hosted: reservedEval.invalid.length ? [] : below.held,
    reserved_unallocated_above_hosted: reservedEval.reserved,
    invalid_reserved_declarations: reservedEval.invalid,
    undeclared_gaps: outOfOrder.undeclared_gaps,
    invalid_out_of_order_declarations: outOfOrder.invalid_declarations,
    versions: entries.map((e) => e.version),
    files: entries.map((e) => e.file),
  };
}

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
