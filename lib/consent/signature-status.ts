export type ConsentTemplateLite = {
  id: string;
  title: string;
  form_type: string;
  version: number;
  is_live?: boolean;
};

export type ConsentSigLite = {
  template_version: number;
  response?: string | null;
};

export type ConsentRowState =
  | "signed"
  | "not_signed"
  | "outdated"
  | "granted"
  | "denied"
  | "not_answered";

export const TREATMENT_CONSENT_STATUS_LABEL = {
  signed: "Signed current version",
  outdated: "Updated consent required",
  not_signed: "Awaiting signature",
} as const;

export type TreatmentConsentState = keyof typeof TREATMENT_CONSENT_STATUS_LABEL;

export function treatmentConsentState(
  template: Pick<ConsentTemplateLite, "version">,
  sig: ConsentSigLite | undefined,
): TreatmentConsentState {
  if (!sig || sig.response === "denied") return "not_signed";
  return sig.template_version === template.version ? "signed" : "outdated";
}

export function consentRowState(
  template: Pick<ConsentTemplateLite, "form_type" | "version">,
  sig: ConsentSigLite | undefined,
): ConsentRowState {
  if (template.form_type === "treatment_consent") {
    return treatmentConsentState(template, sig);
  }
  const isPhoto = template.form_type === "photo_consent";
  if (!sig) return isPhoto ? "not_answered" : "not_signed";
  if (
    template.form_type !== "card_authorization" &&
    sig.template_version < template.version
  ) {
    return "outdated";
  }
  if (isPhoto) return sig.response === "denied" ? "denied" : "granted";
  return "signed";
}

export function consentRowNeedsAttention(state: ConsentRowState): boolean {
  return (
    state === "not_signed" || state === "not_answered" || state === "outdated"
  );
}

export type ConsentSummary = {
  total: number;
  notSigned: number;
  outdated: number;
  needsAttention: number;
};

export function summarizeConsent(
  templates: ConsentTemplateLite[],
  sigByTemplateId: Map<string, ConsentSigLite>,
): ConsentSummary {
  let total = 0;
  let notSigned = 0;
  let outdated = 0;
  for (const t of templates) {
    if (t.form_type === "card_authorization") continue;
    if (t.form_type === "treatment_consent" && t.is_live === false) continue;
    total += 1;
    const state = consentRowState(t, sigByTemplateId.get(t.id));
    if (state === "not_signed" || state === "not_answered") notSigned += 1;
    else if (state === "outdated") outdated += 1;
  }
  return { total, notSigned, outdated, needsAttention: notSigned + outdated };
}
