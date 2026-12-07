export const INTAKE_CONSENT_COLLECTED_FORM_TYPES = [
  "treatment_consent",
] as const;

export const INTAKE_CONSENT_FORM_TYPES = [
  "treatment_consent",
  "photo_consent",
] as const;

export type IntakeConsentFormType = (typeof INTAKE_CONSENT_FORM_TYPES)[number];

export function isIntakeConsentFormType(
  value: unknown,
): value is IntakeConsentFormType {
  return (
    typeof value === "string" &&
    (INTAKE_CONSENT_FORM_TYPES as ReadonlyArray<string>).includes(value)
  );
}

export function isIntakeConsentCollectedFormType(
  value: unknown,
): value is IntakeConsentFormType {
  return (
    typeof value === "string" &&
    (INTAKE_CONSENT_COLLECTED_FORM_TYPES as ReadonlyArray<string>).includes(
      value,
    )
  );
}

export const INTAKE_CONSENT_RESPONSES = {
  id: "intake_consent_responses",
  version: 1,
} as const;

export type IntakeConsentResponse = "accepted" | "denied";

export type IntakeConsentFormRecord = {
  template_id: string;
  form_type: IntakeConsentFormType;
  template_version: number;
  title_snapshot: string;
  body_snapshot: string;
  template_hash: string;
  response: IntakeConsentResponse;
  response_label_snapshot: string | null;
  responded_at?: string;
};

export type IntakeConsentResponsesRecord = {
  version: number;
  forms: IntakeConsentFormRecord[];
};

export function retainedHistoricalConsentForms(
  storedResponses: Record<string, unknown> | null | undefined,
): IntakeConsentFormRecord[] {
  const map =
    storedResponses &&
    typeof storedResponses === "object" &&
    !Array.isArray(storedResponses)
      ? (storedResponses as Record<string, unknown>)
      : {};
  const raw = map[INTAKE_CONSENT_RESPONSES.id];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
  const formsRaw = (raw as Record<string, unknown>).forms;
  if (!Array.isArray(formsRaw)) return [];

  const out: IntakeConsentFormRecord[] = [];
  for (const entry of formsRaw) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const r = entry as Record<string, unknown>;
    if (!isIntakeConsentFormType(r.form_type)) continue;
    if (isIntakeConsentCollectedFormType(r.form_type)) continue;
    if (typeof r.template_id !== "string") continue;
    if (r.response !== "accepted" && r.response !== "denied") continue;
    if (typeof r.title_snapshot !== "string") continue;
    if (typeof r.body_snapshot !== "string") continue;
    if (typeof r.template_hash !== "string") continue;
    if (!Number.isFinite(Number(r.template_version))) continue;
    const record: IntakeConsentFormRecord = {
      template_id: r.template_id,
      form_type: r.form_type,
      template_version: Number(r.template_version),
      title_snapshot: r.title_snapshot,
      body_snapshot: r.body_snapshot,
      template_hash: r.template_hash,
      response: r.response,
      response_label_snapshot:
        typeof r.response_label_snapshot === "string"
          ? r.response_label_snapshot
          : null,
    };
    if (typeof r.responded_at === "string") record.responded_at = r.responded_at;
    out.push(record);
  }
  return out;
}

export type IntakeConsentFormClaim = {
  template_id: string;
  form_type: IntakeConsentFormType;
  rendered_template_hash: string;
  response: IntakeConsentResponse;
};

export type IntakeConsentClaims = {
  version: number;
  forms: IntakeConsentFormClaim[];
};

const MAX_ID_CHARS = 200;
const MAX_HASH_CHARS = 200;
const MAX_CLAIM_FORMS = 50;

function boundedString(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  if (value.length === 0 || value.length > max) return null;
  return value;
}

function normalizeFormClaim(value: unknown): IntakeConsentFormClaim | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const templateId = boundedString(raw.template_id, MAX_ID_CHARS);
  const renderedHash = boundedString(raw.rendered_template_hash, MAX_HASH_CHARS);
  if (templateId === null || renderedHash === null) return null;
  if (!isIntakeConsentFormType(raw.form_type)) return null;
  if (raw.response !== "accepted" && raw.response !== "denied") return null;
  return {
    template_id: templateId,
    form_type: raw.form_type,
    rendered_template_hash: renderedHash,
    response: raw.response,
  };
}

export function normalizeIntakeConsentClaims(
  value: unknown,
): IntakeConsentClaims | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (!Array.isArray(raw.forms)) return null;
  const seen = new Set<string>();
  const forms: IntakeConsentFormClaim[] = [];
  for (const entry of raw.forms.slice(0, MAX_CLAIM_FORMS)) {
    const claim = normalizeFormClaim(entry);
    if (!claim) continue;
    if (seen.has(claim.template_id)) continue;
    seen.add(claim.template_id);
    forms.push(claim);
  }
  return { version: INTAKE_CONSENT_RESPONSES.version, forms };
}

export type IntakeConsentFormView = {
  templateId: string;
  formType: IntakeConsentFormType;
  titleSnapshot: string;
  bodySnapshot: string;
  templateVersion: number;
  response: IntakeConsentResponse;
  responseLabelSnapshot: string | null;
  respondedAtIso: string | null;
};

export type IntakeConsentView =
  | { state: "recorded"; forms: IntakeConsentFormView[] }
  // No record on a draft. Says nothing about how far the client got.
  | { state: "no_record" }
  // No record on a submitted/reviewed intake: it was submitted before live
  // consent forms were part of intake, or the studio had none live at the
  // time. Either way the client was never shown a form here.
  | { state: "none_recorded" }
  // A record exists but does not match the shape we write. Reported as-is
  // rather than dressed up as a completion.
  | { state: "unreadable" };

export type IntakeLifecycleStatus = "in_progress" | "submitted" | "reviewed";

function readFormRecord(value: unknown): IntakeConsentFormView | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (!isIntakeConsentFormType(raw.form_type)) return null;
  if (raw.response !== "accepted" && raw.response !== "denied") return null;
  if (typeof raw.title_snapshot !== "string") return null;
  if (typeof raw.body_snapshot !== "string") return null;
  const version = Number(raw.template_version);
  if (!Number.isFinite(version)) return null;
  if (typeof raw.template_id !== "string" || raw.template_id.length === 0) {
    return null;
  }
  return {
    templateId: raw.template_id,
    formType: raw.form_type,
    titleSnapshot: raw.title_snapshot,
    bodySnapshot: raw.body_snapshot,
    templateVersion: version,
    response: raw.response,
    responseLabelSnapshot:
      typeof raw.response_label_snapshot === "string"
        ? raw.response_label_snapshot
        : null,
    respondedAtIso:
      typeof raw.responded_at === "string" && raw.responded_at.length > 0
        ? raw.responded_at
        : null,
  };
}

export function readIntakeConsentResponses(
  responses: Record<string, unknown> | null | undefined,
  status: IntakeLifecycleStatus,
): IntakeConsentView {
  const map =
    responses && typeof responses === "object" && !Array.isArray(responses)
      ? (responses as Record<string, unknown>)
      : {};
  const raw = map[INTAKE_CONSENT_RESPONSES.id];
  if (raw === undefined || raw === null) {
    return status === "in_progress"
      ? { state: "no_record" }
      : { state: "none_recorded" };
  }
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return { state: "unreadable" };
  }
  const formsRaw = (raw as Record<string, unknown>).forms;
  if (!Array.isArray(formsRaw)) return { state: "unreadable" };
  if (formsRaw.length === 0) {
    return status === "in_progress"
      ? { state: "no_record" }
      : { state: "none_recorded" };
  }
  const forms: IntakeConsentFormView[] = [];
  for (const entry of formsRaw) {
    const view = readFormRecord(entry);
    if (view) forms.push(view);
  }
  if (forms.length === 0) return { state: "unreadable" };
  return { state: "recorded", forms };
}

export const INTAKE_CONSENT_REVIEW_COPY = {
  heading: "Consent forms",
  acknowledged: "Acknowledged",
  accepted: "Accepted",
  denied: "Denied",
  notCompleted: "Not completed",
  noRecord: "No consent forms recorded. This intake is still in progress.",
  noneRecorded:
    "No consent forms were recorded with this intake. The studio may have had no live forms at the time.",
  unreadable:
    "A consent entry is present but could not be read. Treat these forms as not completed.",
  caveat:
    "Recorded inside the intake as the client's response to the studio's forms. This is not a signature; the portal's signed records are separate.",
  historicalNote:
    "Shows the form text and version the client read at the time, not the current version.",
  recordedInIntake: "Recorded with this intake",

  currentHeading: "Current consent",
  historyHeading: "Previous consent history",
  historyToggle: "Show previous consent history",
  previousResponse: "Previous response",
  supersededByPortal: "Superseded by a newer portal response",
  alsoAnsweredInPortal: "Also answered in the client portal",
  noLongerCollected: "Photo consent is no longer collected in the intake",
  viewRecordedForm: "View recorded form",
  viewPreviousForm: "View previous form",
} as const;

export const PORTAL_PHOTO_CONSENT_COPY = {
  granted: "Consent granted",
  denied: "Consent denied",
  notCompleted: "Not completed",
  needsReview: "Needs review",
  completedInPortal: "Completed in client portal",
  currentPortalResponse: "Current portal response",
  notCompletedHint: "The client has not answered this form in their portal yet.",
  needsReviewHint:
    "The client answered an earlier version of this form. Ask them to complete the current one.",
} as const;

export function intakeConsentResponseLabel(
  view: Pick<IntakeConsentFormView, "formType" | "response">,
): string {
  if (view.formType === "photo_consent") {
    return view.response === "accepted"
      ? INTAKE_CONSENT_REVIEW_COPY.accepted
      : INTAKE_CONSENT_REVIEW_COPY.denied;
  }
  return INTAKE_CONSENT_REVIEW_COPY.acknowledged;
}
