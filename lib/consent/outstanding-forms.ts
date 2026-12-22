import { INTAKE_CONSENT_RESPONSES } from "@/lib/intake/consent-forms";
import type { ConsentAcceptance } from "@/lib/booking/required-steps-rules";

export type OutstandingFormTemplate = { id: string; form_type: string; version: number; templateHash: string };
export type OutstandingFormSignature = { template_id: string; template_hash: string; template_version: number; response: string };

export function intakeConsentAcceptances(responses: unknown): ConsentAcceptance[] {
  if (responses == null || typeof responses !== "object") return [];
  const record = (responses as Record<string, unknown>)[INTAKE_CONSENT_RESPONSES.id] as
    | { forms?: Array<{ template_id?: unknown; template_hash?: unknown; response?: unknown }> }
    | undefined;
  const forms = Array.isArray(record?.forms) ? record.forms : [];
  return forms.flatMap((f) =>
    typeof f.template_id === "string" && typeof f.template_hash === "string" && typeof f.response === "string"
      ? [{ template_id: f.template_id, template_hash: f.template_hash, response: f.response }]
      : [],
  );
}

// Constraint: matches booking; a form is done once accepted at its current text, signed or inside the intake.
export function consentFormOutstanding(
  t: OutstandingFormTemplate,
  acceptances: { signatures: readonly OutstandingFormSignature[]; intakeConsents: readonly ConsentAcceptance[] },
): boolean {
  const own = acceptances.signatures.filter((s) => s.template_id === t.id);
  if (t.form_type === "card_authorization") return !own.some((s) => s.template_version === t.version);
  if (t.form_type === "photo_consent") {
    return own.length === 0 && !acceptances.intakeConsents.some((r) => r.template_id === t.id);
  }
  const current = (rows: readonly ConsentAcceptance[]) =>
    rows.some((r) => r.template_id === t.id && r.template_hash === t.templateHash && r.response === "accepted");
  return !current(own) && !current(acceptances.intakeConsents);
}
