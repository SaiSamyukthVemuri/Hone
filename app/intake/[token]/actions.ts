"use server";

import { studioIsSuspended } from "@/lib/studios/suspension";
import { clientIntakeUnavailableMessage } from "@/lib/booking/client-self-service-policy";
import { isDeepStrictEqual } from "node:util";

import { headers } from "next/headers";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { verifyIntakeToken } from "@/lib/intake/tokens";
import {
  findInvalidChoiceAnswers,
  getQuestionByKey,
  findMissingRequiredAnswers,
  isValidIntakeDate,
  type Step,
} from "@/lib/intake/questions";
import { questionnaireForRow, QUESTIONNAIRE_UNAVAILABLE } from "@/lib/intake/questionnaire";
import { sanitizeQuestionResponses } from "@/lib/intake/responses";
import {
  INTAKE_CONSENT_RESPONSES,
  normalizeIntakeConsentClaims,
} from "@/lib/intake/consent-forms";
import {
  buildIntakeConsentDraftRecord,
  validateIntakeConsentResponses,
} from "@/lib/intake/consent-gate";
import { limitTokenRoute, RATE_LIMIT_MESSAGE } from "@/lib/rate-limit/public";
import { recordPractitionerNotification } from "@/lib/notifications/practitioner-notifications";
import { buildIntakeSubmittedText } from "@/lib/notifications/notification-text";
import { intakeRevision, INTAKE_CONFLICT, INTAKE_TERMINAL } from "@/lib/intake/revision";
import { writeIntakeRevision } from "@/lib/intake/write-revision";

export type SaveResult = { ok: true; revision: string } | { ok: false; error: string; code?: "conflict" | "terminal" | "unavailable" };
import { dbErrorCode } from "@/lib/logging/error-class";
import { readClientNameFields } from "@/lib/notifications/client-name";
import { clientDisplayName } from "@/lib/clients/identity";

const INTAKE_GENERIC_ERROR =
  "We couldn't save your intake. Please refresh and try again.";

function logInternalIntakeError(event: string, detail: unknown) {
  try {
    console.error(
      JSON.stringify({ event, detail, timestamp: new Date().toISOString() }),
    );
  } catch {
    console.error(event, detail);
  }
}

const INTAKE_TOKEN_INVALID =
  "This intake link is no longer valid. Please contact the studio if you need a new one.";

function sanitizeResponses(input: unknown, steps: ReadonlyArray<Step>): Record<string, unknown> {
  const out = sanitizeQuestionResponses(input, steps);
  if (!input || typeof input !== "object" || Array.isArray(input)) return out;
  const consentClaims = normalizeIntakeConsentClaims(
    (input as Record<string, unknown>)[INTAKE_CONSENT_RESPONSES.id],
  );
  if (consentClaims) out[INTAKE_CONSENT_RESPONSES.id] = consentClaims;
  return out;
}

export async function saveIntakeStepAction(payload: {
  token: string;
  expectedRevision?: unknown;
  step: number;
  responses: Record<string, unknown>;
}): Promise<SaveResult> {
  if (!payload.token) return { ok: false, error: "Missing token." };

  const gate = await limitTokenRoute({
    routeClass: "intake_save",
    token: payload.token,
    headers: await headers(),
  });
  if (!gate.allowed) return { ok: false, error: RATE_LIMIT_MESSAGE };

  const v = verifyIntakeToken(payload.token);
  if (!v.ok) return { ok: false, error: INTAKE_TOKEN_INVALID };

  const step = Math.floor(Number(payload.step));
  if (!Number.isFinite(step) || step < 1) {
    return { ok: false, error: "Invalid step." };
  }
  const expectedRevision = intakeRevision(payload.expectedRevision);
  if (expectedRevision === null) return { ok: false, code: "conflict", error: INTAKE_CONFLICT };

  const admin = createAdminClient();
  const { data: existing, error: lookupErr } = await admin
    .from("client_intake_forms")
    .select("id, status, responses, studio_id, client_id, revision, questionnaire_snapshot, studio:studios(*)")
    .eq("id", v.intake_id)
    .is("deleted_at", null)
    .maybeSingle();
  if (lookupErr) {
    logInternalIntakeError("intake_lookup_error", { code: dbErrorCode(lookupErr) });
    return { ok: false, error: INTAKE_GENERIC_ERROR };
  }
  if (!existing) return { ok: false, error: "Intake not found." };
  // HON-83: a suspended studio takes no intake online. Nothing is written; restore reopens the link.
  {
    const intakeStudio = (Array.isArray(existing.studio) ? existing.studio[0] : existing.studio) as { name?: string } | null | undefined;
    if (studioIsSuspended(intakeStudio)) {
      return { ok: false, error: clientIntakeUnavailableMessage(intakeStudio?.name ?? null) };
    }
  }
  if (existing.status === "submitted" || existing.status === "reviewed") {
    return { ok: false, code: "terminal", error: INTAKE_TERMINAL };
  }

  const catalogue = questionnaireForRow(existing.questionnaire_snapshot);
  if (catalogue.kind === "invalid") return { ok: false, error: QUESTIONNAIRE_UNAVAILABLE };
  if (!catalogue.steps.some(s => s.id === step)) return { ok: false, error: "Invalid step." };
  const responses = sanitizeResponses(payload.responses, catalogue.steps);

  if (intakeRevision(existing.revision) !== expectedRevision) {
    return { ok: false, code: "conflict", error: INTAKE_CONFLICT };
  }

  const merged = {
    ...((existing.responses as Record<string, unknown>) ?? {}),
    ...responses,
  };

  const invalidYesNo = findInvalidChoiceAnswers(merged, catalogue.steps).filter(
    (key) => Object.hasOwn(responses, key)
      && !isDeepStrictEqual(responses[key], (existing.responses as Record<string, unknown> | null)?.[key])
      && getQuestionByKey(key, catalogue.steps)?.type === "yes_no",
  );
  if (invalidYesNo.length > 0) {
    return { ok: false, error: "Please choose Yes or No for each yes/no answer before saving." };
  }

  if (merged[INTAKE_CONSENT_RESPONSES.id] !== undefined) {
    const draftConsent = await buildIntakeConsentDraftRecord({
      studioId: existing.studio_id as string,
      responses: merged,
      storedResponses: existing.responses as Record<string, unknown> | null,
    });
    if (draftConsent) merged[INTAKE_CONSENT_RESPONSES.id] = draftConsent;
    else delete merged[INTAKE_CONSENT_RESPONSES.id];
  }

  return writeIntakeRevision(admin, {
    intakeId: v.intake_id, studioId: existing.studio_id, clientId: existing.client_id,
    expectedRevision, responses: merged, step, operation: "save",
  });
}

export async function submitIntakeAction(payload: {
  token: string;
  expectedRevision?: unknown;
  responses: Record<string, unknown>;
}): Promise<SaveResult> {
  if (!payload.token) return { ok: false, error: "Missing token." };

  const gate = await limitTokenRoute({
    routeClass: "intake_submit",
    token: payload.token,
    headers: await headers(),
  });
  if (!gate.allowed) return { ok: false, error: RATE_LIMIT_MESSAGE };

  const v = verifyIntakeToken(payload.token);
  if (!v.ok) return { ok: false, error: INTAKE_TOKEN_INVALID };

  const expectedRevision = intakeRevision(payload.expectedRevision);
  if (expectedRevision === null) return { ok: false, code: "conflict", error: INTAKE_CONFLICT };

  const admin = createAdminClient();
  const { data: existing, error: lookupErr } = await admin
    .from("client_intake_forms")
    .select("id, status, responses, studio_id, client_id, revision, questionnaire_snapshot, studio:studios(*)")
    .eq("id", v.intake_id)
    .is("deleted_at", null)
    .maybeSingle();
  if (lookupErr) {
    logInternalIntakeError("intake_lookup_error", { code: dbErrorCode(lookupErr) });
    return { ok: false, error: INTAKE_GENERIC_ERROR };
  }
  if (!existing) return { ok: false, error: "Intake not found." };
  // HON-83: a suspended studio takes no intake online. Nothing is written; restore reopens the link.
  {
    const intakeStudio = (Array.isArray(existing.studio) ? existing.studio[0] : existing.studio) as { name?: string } | null | undefined;
    if (studioIsSuspended(intakeStudio)) {
      return { ok: false, error: clientIntakeUnavailableMessage(intakeStudio?.name ?? null) };
    }
  }
  if (existing.status === "submitted" || existing.status === "reviewed") {
    return { ok: false, code: "terminal", error: INTAKE_TERMINAL };
  }

  const catalogue = questionnaireForRow(existing.questionnaire_snapshot);
  if (catalogue.kind === "invalid") return { ok: false, error: QUESTIONNAIRE_UNAVAILABLE };
  const responses = sanitizeResponses(payload.responses, catalogue.steps);

  if (intakeRevision(existing.revision) !== expectedRevision) {
    return { ok: false, code: "conflict", error: INTAKE_CONFLICT };
  }

  const merged = {
    ...((existing.responses as Record<string, unknown>) ?? {}),
    ...responses,
  };

  const missing = findMissingRequiredAnswers(merged, catalogue.steps);
  if (missing.length > 0) {
    return {
      ok: false,
      error:
        "Please answer all required questions before submitting your intake.",
    };
  }

  const invalidChoices = findInvalidChoiceAnswers(merged, catalogue.steps);
  if (invalidChoices.length > 0) {
    return {
      ok: false,
      error:
        "Please choose one of the listed options for every question before submitting your intake.",
    };
  }

  const consent = await validateIntakeConsentResponses({
    studioId: existing.studio_id,
    clientId: existing.client_id,
    responses: merged,
    respondedAtIso: new Date().toISOString(),
    storedResponses: existing.responses as Record<string, unknown> | null,
  });
  if (!consent.ok) return { ok: false, error: consent.error };
  if (consent.record) {
    merged[INTAKE_CONSENT_RESPONSES.id] = consent.record;
  } else {
    delete merged[INTAKE_CONSENT_RESPONSES.id];
  }

  const written = await writeIntakeRevision(admin, {
    intakeId: v.intake_id, studioId: existing.studio_id, clientId: existing.client_id,
    expectedRevision, responses: merged, step: catalogue.steps[catalogue.steps.length - 1].id, operation: "submit",
    profile: intakeProfileContributions(merged),
  });
  if (!written.ok) return written;

  const { fields: clientFields } = await readClientNameFields(admin, existing.studio_id, existing.client_id);
  const clientName = clientFields ? clientDisplayName(clientFields) : "";
  const intakeText = buildIntakeSubmittedText({ clientName: clientName || null });
  recordPractitionerNotification({
    studioId: existing.studio_id,
    practitionerId: null,
    eventType: "intake_submitted",
    title: intakeText.title,
    body: intakeText.body,
    appointmentId: null,
    clientId: existing.client_id,
    href: `/clients/${existing.client_id}/intake`,
  });

  return { ok: true, revision: written.revision };
}

function intakeProfileContributions(responses: Record<string, unknown>): Record<string, string | null> {
  return {
    emergency_contact_name: stringOrNull(responses.emergency_contact_name),
    emergency_contact_phone: stringOrNull(responses.emergency_contact_phone),
    date_of_birth: profileBirthDate(responses.date_of_birth),
    pronouns: stringOrNull(responses.pronouns),
    address: stringOrNull(responses.address),
    allergy_text: buildIntakeAllergyText(responses),
  };
}

function buildIntakeAllergyText(
  responses: Record<string, unknown>,
): string | null {
  const lines: string[] = [];
  const hasAllergies = responses.has_allergies === "yes";
  const requiresEpipen = responses.requires_epipen === "yes";
  const allergyNotes = stringOrNull(responses.has_allergies_notes);
  const metalAllergy = responses.metal_allergy === "yes";
  const metalTypes = Array.isArray(responses.metal_allergy_types)
    ? (responses.metal_allergy_types as unknown[]).filter(
        (v): v is string => typeof v === "string",
      )
    : [];
  const metalOther = stringOrNull(responses.metal_allergy_other_text);
  const latexAllergy = responses.latex_allergy === "yes";
  const anestheticAllergy = responses.anesthetic_allergy === "yes";

  if (requiresEpipen) {
    lines.push("EpiPen required.");
  }
  if (hasAllergies && allergyNotes) {
    lines.push(`Allergies: ${allergyNotes}`);
  } else if (hasAllergies) {
    lines.push("Allergies reported (no details provided).");
  }
  if (metalAllergy) {
    const detail: string[] = [];
    if (metalTypes.length > 0) detail.push(metalTypes.join(", "));
    if (metalOther) detail.push(metalOther);
    lines.push(
      detail.length > 0
        ? `Metal allergy: ${detail.join("; ")}`
        : "Metal allergy.",
    );
  }
  if (latexAllergy) lines.push("Latex allergy.");
  if (anestheticAllergy) lines.push("Topical anesthetic allergy.");

  if (lines.length === 0) return null;
  return lines.join("\n");
}

function profileBirthDate(value: unknown): string | null {
  const date = stringOrNull(value);
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const parsed = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) return null;
  return isValidIntakeDate(date, Date.now()) ? date : null;
}

function stringOrNull(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}
