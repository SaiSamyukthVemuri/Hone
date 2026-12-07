import { createHash } from "node:crypto";

export type FingerprintAppointment = { id: string; updated_at: string | null };
export type FingerprintTimedBlock = {
  id: string;
  starts_at: string;
  ends_at: string;
  category: string;
  practitioner_id?: string | null;
  updated_at: string | null;
};
export type FingerprintBlockout = { id: string; starts_on: string; ends_on: string };
export type FingerprintOccurrence = {
  id: string;
  starts_at: string;
  ends_at: string;
  rule?: { id?: string | null; label?: string | null; updated_at?: string | null } | null;
};

export type FingerprintRows = {
  appointments: ReadonlyArray<FingerprintAppointment>;
  timedBlocks: ReadonlyArray<FingerprintTimedBlock>;
  blockouts: ReadonlyArray<FingerprintBlockout>;
  occurrences: ReadonlyArray<FingerprintOccurrence>;
};

const FINGERPRINT_VERSION = "cf1";

function byId<T extends { id: string }>(rows: ReadonlyArray<T>): T[] {
  return [...rows].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export function calendarFingerprint(rows: FingerprintRows): string {
  const canonical = JSON.stringify([
    FINGERPRINT_VERSION,
    byId(rows.appointments).map((r) => [r.id, r.updated_at ?? null]),
    byId(rows.timedBlocks).map((r) => [r.id, r.starts_at, r.ends_at, r.category, r.practitioner_id ?? null, r.updated_at ?? null]),
    byId(rows.blockouts).map((r) => [r.id, r.starts_on, r.ends_on]),
    byId(rows.occurrences).map((r) => [
      r.id,
      r.starts_at,
      r.ends_at,
      r.rule ? [r.rule.id ?? null, r.rule.label ?? null, r.rule.updated_at ?? null] : null,
    ]),
  ]);
  return createHash("sha256").update(canonical).digest("hex").slice(0, 32);
}
