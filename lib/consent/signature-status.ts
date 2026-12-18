export type ConsentTemplateLite = {
  id: string;
  title: string;
  form_type: string;
  version: number;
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

export function consentRowState(
  template: Pick<ConsentTemplateLite, "form_type" | "version">,
  sig: ConsentSigLite | undefined,
): ConsentRowState {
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
    total += 1;
    const state = consentRowState(t, sigByTemplateId.get(t.id));
    if (state === "not_signed" || state === "not_answered") notSigned += 1;
    else if (state === "outdated") outdated += 1;
  }
  return { total, notSigned, outdated, needsAttention: notSigned + outdated };
}
