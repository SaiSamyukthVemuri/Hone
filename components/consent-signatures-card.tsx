import type { PractitionerSignatureSummary } from "@/lib/consent/queries";
import {
  consentRowState,
  summarizeConsent,
  TREATMENT_CONSENT_STATUS_LABEL,
  type ConsentTemplateLite,
} from "@/lib/consent/signature-status";
import { formatStudioDateTime } from "@/lib/clients/last-visit";
import { SignedConsentViewer } from "@/components/signed-consent-viewer";
import { PROFILE_PANEL } from "@/components/profile-panel";
import { cx } from "@/components/ui/control-base";
import { AskToSignButton } from "@/components/ask-to-sign-button";

export function ConsentSignaturesCard({
  clientName,
  activeTemplates,
  latestSignatures,
  unavailable = false,
  timeZone,
  askToSignClientId = null,
}: {
  askToSignClientId?: string | null;
  timeZone: string;
  clientName: string;
  activeTemplates: ConsentTemplateLite[];
  latestSignatures: PractitionerSignatureSummary[];
  unavailable?: boolean;
}) {
  const latestByTemplateId = new Map<string, PractitionerSignatureSummary>();
  for (const s of latestSignatures) {
    if (!latestByTemplateId.has(s.template_id)) {
      latestByTemplateId.set(s.template_id, s);
    }
  }

  const summary = summarizeConsent(unavailable ? [] : activeTemplates, latestByTemplateId);
  const liveNeedingSignature = summarizeConsent(
    unavailable ? [] : activeTemplates.filter((t) => t.is_live === true),
    latestByTemplateId,
  ).needsAttention;

  return (
    <section data-testid="consent-forms-panel" className={cx(PROFILE_PANEL, "flex flex-col gap-3")}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold tracking-tight text-fg">
            Consent forms
          </h2>
          <p className="mt-0.5 text-xs leading-snug text-fg-muted">
            Studio templates and signed records
          </p>
          <p className="mt-1 min-w-0 [overflow-wrap:anywhere] text-xs text-fg-muted">
            Forms {clientName} has signed in the secure client portal.
            Edit the studio&rsquo;s templates in Settings &rarr; Consent forms.
          </p>
        </div>
      </div>

      {summary.total > 0 &&
        (summary.needsAttention === 0 ? (
          <p className="min-w-0 [overflow-wrap:anywhere] rounded-md bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
            All {summary.total} consent form{summary.total === 1 ? "" : "s"} up to
            date for {clientName}.
          </p>
        ) : (
          <p className="rounded-md bg-amber-50 px-3 py-2 text-xs font-medium text-amber-800 dark:bg-amber-950 dark:text-amber-200">
            {summary.needsAttention} of {summary.total} consent form
            {summary.total === 1 ? "" : "s"} need attention before treatment
            {(summary.notSigned > 0 || summary.outdated > 0) && (
              <>
                {": "}
                {[
                  summary.notSigned > 0
                    ? `${summary.notSigned} not signed`
                    : null,
                  summary.outdated > 0
                    ? `${summary.outdated} need re-sign`
                    : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </>
            )}
            .
          </p>
        ))}

      {askToSignClientId && liveNeedingSignature > 0 && (
        <AskToSignButton clientId={askToSignClientId} />
      )}

      {unavailable ? (
        <p role="status" data-testid="consent-forms-unavailable" className="rounded-md bg-amber-50 px-3 py-2 text-xs font-medium text-amber-800 dark:bg-amber-950 dark:text-amber-200">
          Couldn’t check consent forms. Reload to try again.
        </p>
      ) : activeTemplates.length === 0 ? (
        <div className="flex items-start gap-[9px] rounded-[7px] border border-line bg-surface-sunken px-[14px] py-3 text-[13px] text-fg">
          <svg aria-hidden viewBox="0 0 24 24" className="mt-0.5 size-[15px] shrink-0 fill-none stroke-current [stroke-linecap:round] [stroke-linejoin:round] [stroke-width:1.65]">
            <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
            <path d="M14 3v6h6M8 13h8M8 17h5" />
          </svg>
          <div>
            No active consent forms configured for this studio.
            <div className="text-xs text-fg-muted">Existing consent records remain available to the studio.</div>
          </div>
        </div>
      ) : (
        <ul className="flex flex-col">
          {activeTemplates.map((t) => {
            const sig = latestByTemplateId.get(t.id);
            const isPhoto = t.form_type === "photo_consent";
            const isTreatment = t.form_type === "treatment_consent";
            const treatmentPaused = isTreatment && t.is_live === false;
            const state = consentRowState(t, sig);
            const EMERALD =
              "whitespace-nowrap rounded-full bg-success-surface px-2 py-[3px] text-[11px] font-medium text-success-fg";
            const AMBER =
              "whitespace-nowrap rounded-full bg-warning-surface px-2 py-[3px] text-[11px] font-medium text-warning-fg";
            const NEUTRAL =
              "whitespace-nowrap rounded-full bg-status-neutral-surface px-2 py-[3px] text-[11px] font-medium text-status-neutral-fg";
            const badge = {
              signed: { style: EMERALD, label: isTreatment ? TREATMENT_CONSENT_STATUS_LABEL.signed : "Signed" },
              granted: { style: EMERALD, label: "Consent granted" },
              denied: { style: AMBER, label: "Consent denied" },
              outdated: { style: AMBER, label: isTreatment ? TREATMENT_CONSENT_STATUS_LABEL.outdated : "Outdated" },
              not_signed: { style: NEUTRAL, label: isTreatment ? TREATMENT_CONSENT_STATUS_LABEL.not_signed : "Not signed" },
              not_answered: { style: NEUTRAL, label: "Not answered" },
            }[state];
            const subline =
              state === "granted"
                ? "Granted · "
                : state === "denied"
                  ? "Denied · "
                  : state === "signed" || state === "outdated"
                    ? "Signed "
                    : null;
            return (
              <li
                key={t.id}
                className="flex items-center justify-between gap-[14px] border-b border-line py-[14px] first:pt-0 last:border-b-0 last:pb-0"
              >
                <div className="flex min-w-0 flex-col gap-0.5">
                  <p className="text-sm font-semibold text-fg [font-synthesis-weight:auto]">
                    {t.title}
                  </p>
                  {sig ? (
                    <p className="text-[11px] text-neutral-500">
                      {subline}
                      {formatStudioDateTime(sig.signed_at, timeZone)}
                      {" · "}
                      {sig.signature_name}
                      {" · "}
                      v{sig.template_version}
                      {state === "outdated" && !treatmentPaused && (
                        <span className="text-amber-700 dark:text-amber-300">
                          {" · "}re-sign needed (current v{t.version})
                        </span>
                      )}
                    </p>
                  ) : (
                    !isTreatment && <p className="text-[11px] text-neutral-500">
                      {isPhoto ? "Not answered" : "Not signed"}
                    </p>
                  )}
                  {sig && (
                    <SignedConsentViewer
                      record={sig}
                      formType={t.form_type}
                      currentVersion={t.version}
                    />
                  )}
                </div>
                <span className={treatmentPaused ? NEUTRAL : badge.style}>
                  {treatmentPaused ? "Not requested in the portal" : badge.label}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
