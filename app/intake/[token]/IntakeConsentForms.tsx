"use client";

import type {
  IntakeConsentFormClaim,
  IntakeConsentResponse,
} from "@/lib/intake/consent-forms";

export type RenderedConsentForm = {
  templateId: string;
  formType: "treatment_consent" | "photo_consent";
  title: string;
  description: string | null;
  body: string;
  version: number;
  renderedTemplateHash: string;
  portalCompletion: {
    response: "accepted" | "denied";
    signedAtIso: string;
    templateVersion: number;
  } | null;
};

type Props = {
  forms: RenderedConsentForm[];
  answers: Record<string, IntakeConsentResponse>;
  onChange: (templateId: string, response: IntakeConsentResponse | null) => void;
  errors: Record<string, string>;
};

export function buildIntakeConsentClaims(
  forms: RenderedConsentForm[],
  answers: Record<string, IntakeConsentResponse>,
): IntakeConsentFormClaim[] {
  const out: IntakeConsentFormClaim[] = [];
  for (const form of forms) {
    if (form.portalCompletion) continue;
    const response = answers[form.templateId];
    if (response !== "accepted" && response !== "denied") continue;
    out.push({
      template_id: form.templateId,
      form_type: form.formType,
      rendered_template_hash: form.renderedTemplateHash,
      response,
    });
  }
  return out;
}

export function findIncompleteConsentForms(
  forms: RenderedConsentForm[],
  answers: Record<string, IntakeConsentResponse>,
): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const form of forms) {
    if (form.portalCompletion) continue;
    const response = answers[form.templateId];
    if (form.formType === "treatment_consent") {
      if (response !== "accepted") {
        errors[form.templateId] =
          "Please confirm you have read and agree to this form.";
      }
      continue;
    }
    if (response !== "accepted" && response !== "denied") {
      errors[form.templateId] = "Please choose Accept or Deny.";
    }
  }
  return errors;
}

export function IntakeConsentForms({
  forms,
  answers,
  onChange,
  errors,
}: Props) {
  return (
    <div className="flex flex-col gap-8">
      {forms.map((form) => {
        const errorId = `consent-error-${form.templateId}`;
        const error = errors[form.templateId];
        return (
          <section
            key={form.templateId}
            className="flex flex-col gap-3"
            id={`consent-form-${form.templateId}`}
            data-testid="intake-consent-form"
            data-form-type={form.formType}
          >
            <div>
              <h3 className="text-[17px] font-semibold leading-snug [font-synthesis-weight:auto]">
                {form.title}
              </h3>
              {form.description && (
                <p className="mt-1 text-sm text-neutral-600">
                  {form.description}
                </p>
              )}
            </div>

            <div
              className="max-w-full whitespace-pre-wrap break-words rounded-md border border-neutral-200 bg-neutral-50 p-4 text-sm leading-relaxed text-neutral-800"
              data-testid="intake-consent-body"
            >
              {form.body}
            </div>

            {form.portalCompletion ? (
              <p
                className="text-sm font-medium text-neutral-800"
                data-testid="intake-consent-already-completed"
                data-response={form.portalCompletion.response}
              >
                {form.formType === "photo_consent"
                  ? form.portalCompletion.response === "accepted"
                    ? "Already answered: Accepted. You completed this form previously, no need to answer again."
                    : "Already answered: Denied. You completed this form previously, no need to answer again."
                  : "Already agreed. You completed this form previously, no need to agree again."}
              </p>
            ) : form.formType === "treatment_consent" ? (
              <label className="flex min-h-[44px] cursor-pointer items-start gap-3 py-1 text-sm text-neutral-800">
                <input
                  type="checkbox"
                  className="mt-0.5 h-5 w-5 shrink-0 rounded border-neutral-400"
                  data-testid="intake-consent-agree"
                  data-template-id={form.templateId}
                  checked={answers[form.templateId] === "accepted"}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? errorId : undefined}
                  onChange={(e) =>
                    onChange(form.templateId, e.target.checked ? "accepted" : null)
                  }
                />
                <span>I have read and agree to this form.</span>
              </label>
            ) : (
              <fieldset
                className="flex flex-col gap-1"
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? errorId : undefined}
              >
                <legend className="pb-1 text-sm font-medium text-neutral-800">
                  Photo consent
                </legend>
                {(
                  [
                    ["accepted", "Accept"],
                    ["denied", "Deny"],
                  ] as const
                ).map(([value, label]) => (
                  <label
                    key={value}
                    className="flex min-h-[44px] cursor-pointer items-center gap-3 py-1 text-sm text-neutral-800"
                  >
                    <input
                      type="radio"
                      className="h-5 w-5 shrink-0 border-neutral-400"
                      name={`photo-consent-${form.templateId}`}
                      data-testid={`intake-consent-photo-${value}`}
                      data-template-id={form.templateId}
                      checked={answers[form.templateId] === value}
                      onChange={() => onChange(form.templateId, value)}
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </fieldset>
            )}

            {error && (
              <p
                id={errorId}
                role="alert"
                className="text-sm text-red-700"
                data-testid="intake-consent-error"
              >
                {error}
              </p>
            )}
          </section>
        );
      })}
    </div>
  );
}
