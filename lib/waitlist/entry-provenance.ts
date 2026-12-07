export const ENTRY_SOURCES = ["public_booking", "practitioner", "legacy_import"] as const;
export type EntrySource = (typeof ENTRY_SOURCES)[number];

export const JOINED_AT_PROVENANCES = ["form", "operator_supplied", "unknown"] as const;
export type JoinedAtProvenance = (typeof JOINED_AT_PROVENANCES)[number];

export function isEntrySource(value: unknown): value is EntrySource {
  return typeof value === "string" && (ENTRY_SOURCES as readonly string[]).includes(value);
}

export function isJoinedAtProvenance(value: unknown): value is JoinedAtProvenance {
  return (
    typeof value === "string" && (JOINED_AT_PROVENANCES as readonly string[]).includes(value)
  );
}

export type JoinedAtClaim =
  | { kind: "observed"; joinedAt: string }
  /**
   * A human asserted it from their own records. The date is as good as their
   * records and is shown AS an assertion — a wait may be computed from it,
   * because the studio is standing behind the date.
   */
  | { kind: "asserted"; joinedAt: string }
  /**
   * Nobody has a date. `joined_at` holds the import instant purely to give the
   * row a position, and it is NOT a join date. No date, no wait, no ordinal.
   */
  | { kind: "unknown" };

export function joinedAtClaim(
  provenance: string | null | undefined,
  joinedAt: string | null | undefined,
): JoinedAtClaim {
  if (typeof joinedAt !== "string" || joinedAt.length === 0) return { kind: "unknown" };
  if (provenance === "form") return { kind: "observed", joinedAt };
  if (provenance === "operator_supplied") return { kind: "asserted", joinedAt };
  return { kind: "unknown" };
}

export function mayRenderAsWait(claim: JoinedAtClaim): claim is
  | { kind: "observed"; joinedAt: string }
  | { kind: "asserted"; joinedAt: string } {
  return claim.kind !== "unknown";
}

export function joinedAtNote(claim: JoinedAtClaim): string | null {
  switch (claim.kind) {
    case "observed":
      return null;
    case "asserted":
      return "from studio records";
    case "unknown":
      return "join date unknown";
  }
}

export const UNKNOWN_JOINED_AT_COPY =
  "Join date unknown — listed from studio records";

export function originLabel(source: string | null | undefined): string | null {
  switch (source) {
    case "practitioner":
      return "Added by the studio";
    case "legacy_import":
      return "From studio records";
    default:
      return null;
  }
}
