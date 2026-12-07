export const ELECTROLYSIS_ACKNOWLEDGEMENT = {
  id: "electrolysis_acknowledgement",

  version: "v1",

  questionKey: "ack_electrolysis_nature",

  wording:
    "I understand that electrolysis is a course of treatment rather than a single appointment: hair is treated one follicle at a time, permanent results build over a series of sessions spaced across months, and the number of sessions varies from person to person. I understand that treatment involves some sensation, that temporary skin reactions such as redness or swelling can follow a session, and that my electrologist will talk through what to expect for my own skin and hair.",

  helpText:
    "Ticking this box is not a signature and is not a consent form. Your electrologist will still go through consent and aftercare with you in person.",
} as const;

export type ElectrolysisAcknowledgementRecord = {
  id: string;
  version: string;
  wording: string;
  accepted: boolean;
  accepted_at?: string;
};

export type ElectrolysisAcknowledgementClaim = {
  id: string;
  version: string;
  wording: string;
  accepted: boolean;
};

const MAX_CLAIM_FIELD_CHARS = 4000;

function boundedString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (value.length > MAX_CLAIM_FIELD_CHARS) return null;
  return value;
}

export function normalizeElectrolysisAcknowledgementClaim(
  value: unknown,
): ElectrolysisAcknowledgementClaim | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const id = boundedString(raw.id);
  const version = boundedString(raw.version);
  const wording = boundedString(raw.wording);
  if (id === null || version === null || wording === null) return null;
  return { id, version, wording, accepted: raw.accepted === true };
}

export type IntakeLifecycleStatus = "in_progress" | "submitted" | "reviewed";

export type AcknowledgementView =
  | {
      state: "acknowledged";
      version: string;
      wording: string;
      acceptedAtIso: string | null;
    }
  // Record present, client has not ticked the box. It used to be true that
  // this was "only reachable on a draft, because submission is refused
  // without an acceptance", retirement removed that gate, so a draft left
  // unticked before retirement can now be submitted and arrive here with
  // status `submitted`/`reviewed`. The copy below must therefore claim
  // nothing about submission being blocked.
  | { state: "not_acknowledged"; version: string; wording: string }
  // No record, and the intake is still being filled in. Deliberately
  // says nothing about how far the client got.
  | { state: "no_record" }
  // No record on a submitted/reviewed intake. RENAMED from "predates" at
  // retirement: that word asserted the intake was submitted BEFORE this
  // acknowledgement existed, which the database cannot prove any more. Now
  // that #518 is retired, an intake submitted TODAY also carries no record,
  // and calling that "predates" would be a plain falsehood on a clinical
  // surface. The state now reports only what is true: nothing was recorded.
  | { state: "not_recorded" }
  // A record exists but does not match the shape we write. Shown as-is
  // rather than dressed up as an acceptance.
  | { state: "unreadable" };

export function readElectrolysisAcknowledgement(
  responses: Record<string, unknown> | null | undefined,
  status: IntakeLifecycleStatus,
): AcknowledgementView {
  const map =
    responses && typeof responses === "object" && !Array.isArray(responses)
      ? (responses as Record<string, unknown>)
      : {};
  const raw = map[ELECTROLYSIS_ACKNOWLEDGEMENT.id];
  if (raw === undefined || raw === null) {
    return status === "in_progress"
      ? { state: "no_record" }
      : { state: "not_recorded" };
  }
  const claim = normalizeElectrolysisAcknowledgementClaim(raw);
  if (!claim || claim.id !== ELECTROLYSIS_ACKNOWLEDGEMENT.id) {
    return { state: "unreadable" };
  }
  if (claim.accepted !== true) {
    return {
      state: "not_acknowledged",
      version: claim.version,
      wording: claim.wording,
    };
  }
  const acceptedAtRaw = (raw as Record<string, unknown>).accepted_at;
  return {
    state: "acknowledged",
    version: claim.version,
    wording: claim.wording,
    acceptedAtIso:
      typeof acceptedAtRaw === "string" && acceptedAtRaw.length > 0
        ? acceptedAtRaw
        : null,
  };
}

export const ACKNOWLEDGEMENT_REVIEW_COPY = {
  heading: "Electrolysis acknowledgement",
  acknowledged: "Acknowledged by the client.",
  notAcknowledged: "Not acknowledged. The client did not tick this box.",
  noRecord: "No acknowledgement recorded. This intake is still in progress.",
  notRecorded:
    "No versioned electrolysis acknowledgement was recorded with this intake.",
  unreadable:
    "An acknowledgement entry is present but could not be read. Treat this intake as not acknowledged.",
  caveat:
    "An acknowledgement of what electrolysis involves. It is not a signature and not a consent form.",
} as const;
