import {
  isIntakeConsentCollectedFormType,
  type IntakeConsentFormView,
} from "./consent-forms";
import type { PortalPhotoConsentView } from "@/lib/consent/queries";

export type HistoricalConsentProvenance =
  | "superseded_by_portal"
  // Same template_id and a portal answer exists, but the intake record carries
  // no responded_at, so which came first is NOT provable. Weaker, honest claim.
  | "also_answered_in_portal"
  // No live portal form shares this template_id. The intake simply stopped
  // collecting this type. Nothing superseded it; nothing may say so.
  | "no_longer_collected";

export type HistoricalConsentEntry = {
  form: IntakeConsentFormView;
  provenance: HistoricalConsentProvenance;
};

export type ConsentReviewModel = {
  currentIntakeForms: IntakeConsentFormView[];
  currentPortalPhotos: PortalPhotoConsentView[];
  history: HistoricalConsentEntry[];
};

function portalIsProvablyNewer(
  portalIso: string | null | undefined,
  intakeIso: string | null | undefined,
): boolean {
  if (!portalIso || !intakeIso) return false;
  const portal = Date.parse(portalIso);
  const intake = Date.parse(intakeIso);
  if (!Number.isFinite(portal) || !Number.isFinite(intake)) return false;
  return portal >= intake;
}

export function buildConsentReviewModel(args: {
  intakeForms: IntakeConsentFormView[];
  portalPhotos: PortalPhotoConsentView[];
}): ConsentReviewModel {
  const { intakeForms, portalPhotos } = args;

  const currentIntakeForms: IntakeConsentFormView[] = [];
  const history: HistoricalConsentEntry[] = [];

  for (const form of intakeForms) {
    if (isIntakeConsentCollectedFormType(form.formType)) {
      currentIntakeForms.push(form);
      continue;
    }

    const sameTemplate = portalPhotos.find(
      (p) => p.templateId === form.templateId && p.record !== null,
    );

    let provenance: HistoricalConsentProvenance = "no_longer_collected";
    if (sameTemplate?.record) {
      provenance = portalIsProvablyNewer(
        sameTemplate.record.signed_at,
        form.respondedAtIso,
      )
        ? "superseded_by_portal"
        : "also_answered_in_portal";
    }

    history.push({ form, provenance });
  }

  return { currentIntakeForms, currentPortalPhotos: portalPhotos, history };
}
