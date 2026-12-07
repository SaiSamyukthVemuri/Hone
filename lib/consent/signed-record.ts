import type { ConsentRowState } from "./signature-status";

export type PhotoConsentResponse = "accepted" | "denied";

export type SignedConsentRecordLike = {
  template_title_snapshot: string;
  template_body_snapshot: string;
  template_version: number;
  template_hash: string | null;
  signature_name: string;
  signed_at: string;
  response: string | null;
  response_label_snapshot: string | null;
};

export type SignedRecordReview = { ok: true } | { ok: false; warning: string };

export function reviewSignedRecord(
  record: SignedConsentRecordLike,
  formType: string,
): SignedRecordReview {
  if (!record.template_body_snapshot || record.template_body_snapshot.trim().length === 0) {
    return { ok: false, warning: "This signed record is missing its form text and needs review." };
  }
  if (!record.signature_name || record.signature_name.trim().length === 0) {
    return { ok: false, warning: "This signed record is missing the client's signature and needs review." };
  }
  if (formType === "photo_consent") {
    if (record.response !== "accepted" && record.response !== "denied") {
      return {
        ok: false,
        warning: "This photo-consent response is unavailable or unrecognized and needs review.",
      };
    }
  }
  return { ok: true };
}

export type PhotoConsentSummary = {
  label: "Photo use consented" | "Photo use not consented" | "Photo consent not completed" | "Consent response unavailable: needs review";
  tone: "ok" | "warn" | "neutral";
};

export function photoConsentSummary(
  state: ConsentRowState | null,
): PhotoConsentSummary {
  switch (state) {
    case "granted":
      return { label: "Photo use consented", tone: "ok" };
    case "denied":
      return { label: "Photo use not consented", tone: "warn" };
    case "not_answered":
    case "not_signed":
      return { label: "Photo consent not completed", tone: "neutral" };
    case null:
    case "signed":
    case "outdated":
    default:
      return { label: "Consent response unavailable: needs review", tone: "warn" };
  }
}
