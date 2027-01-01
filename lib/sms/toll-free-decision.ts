import { correctionFor, nextCarrierAnswer, readCarrierAnswer, sameDecision, writeCarrierAnswer, type Correction } from "./carrier-answer";
import type { TollfreeVerificationReading } from "./provider/types";
import type { VerificationNews } from "./texting-ready-notice";
import { honeHasAPart, summarizeRejections } from "./toll-free-rejections";

export type RegistrationStatus = "pending" | "requires_information" | "approved" | "rejected" | "suspended";

export type RecordedVerification = { status: string; missing_information?: string | null; provider_reference?: string | null; updated_at?: string | null };

export type HoneTask = {
  why: "number_not_owned" | "unknown_status" | "not_correctable" | "reason_unclear" | "hone_part" | "hone_pages" | "form_closed" | "request_closed" | "campaign_refused" | "setup_stopped" | "account_stopped";
  codes: readonly number[];
};

export type VerificationChange =
  | { kind: "none"; skipped: "no_verification" | "number_not_owned" | "unknown_status" }
  | { kind: "record"; status: RegistrationStatus; missing: string | null; reference: string | null; news: VerificationNews | null; hone: HoneTask | null };

const VERIFICATION_REFERENCE = /^[A-Za-z0-9_-]{1,64}$/;

type Mapped = { ok: true; status: RegistrationStatus | null; missing: string | null; reference: string | null; unknown?: true };

export function mapTollfreeVerification(reading: TollfreeVerificationReading, recorded: string | null = null, now: Date = new Date()): Mapped {
  if (reading.status === null || reading.status === "DRAFT") return { ok: true, status: null, missing: null, reference: null };
  const reference = reading.verificationSid && VERIFICATION_REFERENCE.test(reading.verificationSid) ? reading.verificationSid : null;
  switch (reading.status) {
    case "TWILIO_APPROVED":
      return { ok: true, status: "approved", missing: null, reference };
    case "PENDING_REVIEW":
    case "IN_REVIEW":
      return { ok: true, status: "pending", missing: null, reference };
    case "TWILIO_REJECTED": {
      const codes = reading.errorCodes.filter((c) => Number.isInteger(c) && c > 0);
      const answer = nextCarrierAnswer({ ...reading, codes }, recorded === null ? null : readCarrierAnswer(recorded), now);
      const silent = !reading.editAllowed && answer.codes.length === 0 && !answer.correctBy && !answer.closed;
      return { ok: true, status: reading.editAllowed ? "requires_information" : "rejected", missing: silent ? null : writeCarrierAnswer(answer), reference };
    }
    default:
      return { ok: true, status: null, missing: null, reference, unknown: true };
  }
}

const REFUSED: ReadonlySet<string> = new Set(["requires_information", "rejected"]);

const NEVER_SHOWN_CLOSED_MS = 24 * 60 * 60 * 1000;

type RefusedVerification = RecordedVerification & { status: "requires_information" | "rejected" };

export const isRefused = (recorded: RecordedVerification | undefined): recorded is RefusedVerification => recorded !== undefined && REFUSED.has(recorded.status);

function honeTaskFor(correction: Correction, codes: readonly number[], formOpen: boolean): HoneTask | null {
  if (!formOpen) return { why: "form_closed", codes };
  if (correction.kind === "with_hone") return { why: "not_correctable", codes };
  const { unexplained, honePages } = summarizeRejections(codes, true);
  if (unexplained) return { why: "reason_unclear", codes };
  if (honeHasAPart(codes)) return { why: "hone_part", codes };
  return honePages ? { why: "hone_pages", codes } : null;
}

// Constraint: news and a task for Hone come only from a changed answer, so one answer from Twilio is told once.
export function verificationChange(
  reading: TollfreeVerificationReading,
  recorded: RecordedVerification | undefined,
  { now, formOpen }: { now: Date; formOpen: boolean },
): VerificationChange {
  const stopped = recorded?.status === "approved";
  const refusedBefore = isRefused(recorded);
  // Constraint: closed by a 409 before Twilio showed any request, so "nothing filed" is no news.
  const neverShown = refusedBefore && recorded.provider_reference == null;
  if (!reading.numberOwned) {
    if (recorded?.status === "suspended") return { kind: "none", skipped: "number_not_owned" };
    return { kind: "record", status: "suspended", missing: null, reference: null, news: { kind: "with_hone", stopped }, hone: { why: "number_not_owned", codes: [] } };
  }

  const mapped = mapTollfreeVerification(reading, refusedBefore && !neverShown ? (recorded.missing_information ?? "") : null, now);
  const record = (status: RegistrationStatus, news: VerificationNews | null, hone: HoneTask | null): VerificationChange => ({
    kind: "record",
    status,
    missing: mapped.missing,
    reference: mapped.reference,
    news,
    hone,
  });

  // Constraint: an approval with no verification behind it (deleted, back to draft, number gone) must stop counting.
  if (mapped.status === null) {
    if (mapped.unknown) return stopped ? record("suspended", { kind: "with_hone", stopped }, { why: "unknown_status", codes: [] }) : { kind: "none", skipped: "unknown_status" };
    // Constraint: Hone cannot see why, so after a day the owner may try again instead of waiting forever.
    if (neverShown && now.getTime() - Date.parse(recorded.updated_at ?? "") >= NEVER_SHOWN_CLOSED_MS) return record("pending", null, null);
    const withdrawn = refusedBefore && !neverShown && reading.status === null;
    if (!stopped && !withdrawn && recorded?.status !== "suspended") return { kind: "none", skipped: "no_verification" };
    if (!formOpen) return record("pending", { kind: "with_hone", stopped }, { why: "form_closed", codes: [] });
    return record("pending", stopped ? { kind: "stopped", next: "send_again" } : { kind: "send_again" }, null);
  }

  if (mapped.status === "pending") {
    if (stopped) return record("pending", { kind: "stopped", next: "under_review" }, null);
    if (refusedBefore) return record("pending", { kind: neverShown ? "submitted" : "sent_again" }, null);
    const first = mapped.reference !== null && (recorded === undefined || (recorded.status === "pending" && recorded.provider_reference == null));
    return record("pending", first ? { kind: "submitted" } : null, null);
  }

  if (mapped.status === "approved") return record("approved", null, null);

  const answer = readCarrierAnswer(mapped.missing);
  const correction: Correction = formOpen ? correctionFor(mapped.status, answer, now) : { kind: "with_hone" };
  if (refusedBefore && !neverShown) {
    const before = readCarrierAnswer(recorded.missing_information);
    const wasWithHone = !formOpen || correctionFor(recorded.status, before, now).kind === "with_hone";
    if (sameDecision(before, answer) && wasWithHone === (correction.kind === "with_hone")) return record(mapped.status, null, null);
  }
  return record(mapped.status, { kind: "refused", correction, stopped }, honeTaskFor(correction, answer.codes, formOpen));
}
