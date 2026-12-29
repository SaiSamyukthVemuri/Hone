"use server";

import { studioAnswerError } from "@/lib/intake/studio-questions";

import { questionnaireForRow, QUESTIONNAIRE_UNAVAILABLE, type Questionnaire } from "@/lib/intake/questionnaire";
import { isDeepStrictEqual } from "node:util";

import { intakeRevision, INTAKE_CONFLICT } from "@/lib/intake/revision";
import { writeIntakeRevision } from "@/lib/intake/write-revision";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { limitPractitionerClientEmail } from "@/lib/rate-limit/public";
import {
  createIntakeRequestForClient,
  generateIntakeLinkUrl,
  stampIntakeLinkIssued,
} from "@/lib/intake/queries";
import { submissionId, SUBMISSION_CONFLICT, SUBMISSION_REQUIRED } from "@/lib/actions/submission";
import { intakeEmailDigest, sendIntakeUpdateRequestToClient } from "@/lib/email/send-appointment";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import {
  findInvalidChoiceAnswers,
} from "@/lib/intake/questions";
import {
  assistedKeysChanged,
  sanitizePractitionerAssistedAnswers,
} from "@/lib/intake/responses";
import {
  PRACTITIONER_ASSISTED_ENTRY,
  recordAssistedEntry,
  recordAssistedHandoff,
} from "@/lib/intake/entry-provenance";
import { safeLog } from "@/lib/logging/safe-log";
import { dbErrorCode, safeDbCode } from "@/lib/logging/error-class";

export type ReviewResult = { ok: true } | { ok: false; error: string };

const REVIEW_NOT_PERMITTED =
  "This intake can only be reviewed after this client submits it. Refresh and check the current intake status.";

const REVIEW_DB_FAILURE =
  "Could not mark this intake reviewed. Please try again.";

const NOTES_NOT_PERMITTED =
  "Could not save these notes. Refresh and check the current intake status.";

const NOTES_DB_FAILURE = "Could not save these notes. Please try again.";

const CLIENT_NOT_AVAILABLE = "Client not found.";
const INTAKE_NOT_AVAILABLE = "Intake not found.";
const STUDIO_NOT_AVAILABLE = "Could not load this studio. Please try again.";

const ASSISTED_NOT_PERMITTED =
  "This intake can no longer be completed with the client. Refresh and check the current intake status.";

const ASSISTED_DB_FAILURE = "Could not save these answers. Please try again.";

const ASSISTED_STALE =
  "This intake changed while you were recording answers. Refresh to load the latest before continuing.";

const ASSISTED_CLIENT_OWNED =
  "The final confirmations are completed by the client themselves. Use Hand to client to finish this intake.";

const ASSISTED_INVALID_CHOICE =
  "One of the answers is not one of the available options. Refresh and record that answer again.";

function logIntakeActionFailure(
  event: string,
  detail: { code?: string; note?: string },
): void {
  safeLog.error(
    JSON.stringify({
      event,
      code: safeDbCode(detail.code),
      message: detail.note ?? null,
      timestamp: new Date().toISOString(),
    }),
  );
}

function normaliseNotes(raw: FormDataEntryValue | null): string | null {
  return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : null;
}

export async function markIntakeReviewedAction(formData: FormData): Promise<ReviewResult> {
  const intakeId = formData.get("intake_id");
  const clientId = formData.get("client_id");
  const notesRaw = formData.get("practitioner_notes");

  if (typeof intakeId !== "string" || !intakeId) {
    return { ok: false, error: "Missing intake id." };
  }
  if (typeof clientId !== "string" || !clientId) {
    return { ok: false, error: "Missing client id." };
  }

  const notes = normaliseNotes(notesRaw);

  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (!practitioner.active) {
    return { ok: false, error: "Inactive practitioners cannot review intakes." };
  }

  const supabase = await createClient();

  try {
    const { data: intake, error: catalogueError } = await supabase
      .from("client_intake_forms")
      .select("id, questionnaire_snapshot")
      .eq("id", intakeId)
      .eq("studio_id", studio.id)
      .eq("client_id", clientId)
      .is("deleted_at", null)
      .maybeSingle();
    if (catalogueError) {
      logIntakeActionFailure("intake_review_catalogue_read_failed", {
        code: dbErrorCode(catalogueError),
      });
      return { ok: false, error: REVIEW_NOT_PERMITTED };
    }
    if (!intake || intake.id !== intakeId) return { ok: false, error: REVIEW_NOT_PERMITTED };
    if (questionnaireForRow(intake.questionnaire_snapshot).kind === "invalid") {
      logIntakeActionFailure("intake_review_catalogue_unavailable", { code: "catalogue_unavailable" });
      return { ok: false, error: QUESTIONNAIRE_UNAVAILABLE };
    }
  } catch {
    logIntakeActionFailure("intake_review_catalogue_read_failed", { code: "read_unavailable" });
    return { ok: false, error: REVIEW_NOT_PERMITTED };
  }

  const { data, error } = await supabase
    .from("client_intake_forms")
    .update({
      status: "reviewed",
      reviewed_at: new Date().toISOString(),
      reviewed_by: practitioner.id,
      practitioner_notes: notes,
    })
    .eq("id", intakeId)
    .eq("studio_id", studio.id)
    .eq("client_id", clientId)
    .is("deleted_at", null)
    .eq("status", "submitted")
    .not("submitted_at", "is", null)
    .select("id, client_id");

  if (error) {
    logIntakeActionFailure("intake_review_update_failed", {
      code: dbErrorCode(error),
    });
    return { ok: false, error: REVIEW_DB_FAILURE };
  }

  const rows = data ?? [];
  if (rows.length !== 1) {
    if (rows.length > 1) {
      logIntakeActionFailure("intake_review_multi_row", {
        note: `expected 1 affected row, got ${rows.length}`,
      });
    }
    return { ok: false, error: REVIEW_NOT_PERMITTED };
  }

  const reviewedClientId = rows[0].client_id;
  if (reviewedClientId !== clientId) {
    logIntakeActionFailure("intake_review_client_mismatch", {
      note: "affected row client_id did not match the constrained route",
    });
    return { ok: false, error: REVIEW_NOT_PERMITTED };
  }

  revalidatePath(`/clients/${reviewedClientId}`);
  revalidatePath(`/clients/${reviewedClientId}/intake`);
  return { ok: true };
}

export async function saveIntakeNotesAction(formData: FormData): Promise<ReviewResult> {
  const intakeId = formData.get("intake_id");
  const clientId = formData.get("client_id");
  const notesRaw = formData.get("practitioner_notes");
  if (typeof intakeId !== "string" || !intakeId) {
    return { ok: false, error: "Missing intake id." };
  }
  if (typeof clientId !== "string" || !clientId) {
    return { ok: false, error: "Missing client id." };
  }

  const notes = normaliseNotes(notesRaw);

  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (!practitioner.active) {
    return { ok: false, error: "Inactive practitioners cannot edit intakes." };
  }

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("client_intake_forms")
    .update({ practitioner_notes: notes })
    .eq("id", intakeId)
    .eq("studio_id", studio.id)
    .eq("client_id", clientId)
    .is("deleted_at", null)
    .select("id, client_id");

  if (error) {
    logIntakeActionFailure("intake_notes_update_failed", {
      code: dbErrorCode(error),
    });
    return { ok: false, error: NOTES_DB_FAILURE };
  }

  const rows = data ?? [];
  if (rows.length !== 1) {
    if (rows.length > 1) {
      logIntakeActionFailure("intake_notes_multi_row", {
        note: `expected 1 affected row, got ${rows.length}`,
      });
    }
    return { ok: false, error: NOTES_NOT_PERMITTED };
  }

  const notedClientId = rows[0].client_id;
  if (notedClientId !== clientId) {
    logIntakeActionFailure("intake_notes_client_mismatch", {
      note: "affected row client_id did not match the constrained route",
    });
    return { ok: false, error: NOTES_NOT_PERMITTED };
  }

  revalidatePath(`/clients/${notedClientId}/intake`);
  return { ok: true };
}

export type IntakeReissueResult =
  | { ok: true; intakeId: string; intakeUrl: string; emailSent: boolean }
  | { ok: false; error: string };

async function loadAuthorisedClient(
  clientId: string,
): Promise<
  | {
      ok: true;
      studioId: string;
      practitionerId: string;
      practitionerName: string;
      client: { id: string; name: string; email: string | null };
    }
  | { ok: false; error: string }
> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (!practitioner.active) {
    return { ok: false, error: "Inactive practitioners cannot manage intakes." };
  }
  const supabase = await createClient();
  const { data: client, error: clientErr } = await supabase
    .from("clients")
    .select("id, name, email")
    .eq("studio_id", studio.id)
    .eq("id", clientId)
    .maybeSingle();
  if (clientErr) {
    logIntakeActionFailure("intake_client_lookup_failed", {
      code: dbErrorCode(clientErr),
    });
    return { ok: false, error: CLIENT_NOT_AVAILABLE };
  }
  if (!client) return { ok: false, error: CLIENT_NOT_AVAILABLE };
  return {
    ok: true,
    studioId: studio.id,
    practitionerId: practitioner.id,
    practitionerName: practitioner.display_name?.trim()
      ? practitioner.display_name.trim()
      : practitioner.email,
    client: client as { id: string; name: string; email: string | null },
  };
}

async function loadStudioForReissue(studioId: string): Promise<
  | { ok: true; studio: { id: string; name: string } }
  | { ok: false; error: string }
> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("studios")
    .select("id, name")
    .eq("id", studioId)
    .maybeSingle();
  if (error) {
    logIntakeActionFailure("intake_studio_lookup_failed", {
      code: dbErrorCode(error),
    });
    return { ok: false, error: STUDIO_NOT_AVAILABLE };
  }
  if (!data) return { ok: false, error: STUDIO_NOT_AVAILABLE };
  return { ok: true, studio: data as { id: string; name: string } };
}

export async function requestIntakeUpdateAction(
  formData: FormData,
): Promise<IntakeReissueResult> {
  const clientId = formData.get("client_id");
  const sendEmail = formData.get("send_email") === "true";
  if (typeof clientId !== "string" || !clientId) {
    return { ok: false, error: "Missing client id." };
  }

  const auth = await loadAuthorisedClient(clientId);
  if (!auth.ok) return auth;
  const requestId = submissionId(formData, "intake-request", auth.studioId, auth.practitionerId);
  if (!requestId) return SUBMISSION_REQUIRED;
  if (sendEmail && !auth.client.email) return { ok: false, error: "This client has no email on file. Use Copy link instead." };
  if (sendEmail) {
    const reqRl = await limitPractitionerClientEmail({
      action: "intake_request",
      practitionerId: auth.practitionerId,
      clientId,
    });
    if (!reqRl.allowed) {
      return {
        ok: false,
        error: "Too many intake requests sent to this client recently. Please try again later.",
      };
    }
  }

  const created = await issueStaffIntake(auth, requestId, false, sendEmail);
  if (!created.ok) return created;
  if (sendEmail && auth.client.email) {
    const studioRes = await loadStudioForReissue(auth.studioId);
    if (!studioRes.ok) return studioRes;
    return deliverIntake(createAdminClient(), requestId, auth, created.intakeId, auth.client.email, studioRes.studio.name);
  }
  return created;
}

async function issueStaffIntake(
  auth: Extract<Awaited<ReturnType<typeof loadAuthorisedClient>>, { ok: true }>,
  requestId: string, assisted: boolean, sendEmail: boolean,
): Promise<IntakeReissueResult> {
  const clientId = auth.client.id;
  const created = await createIntakeRequestForClient({
    studioId: auth.studioId,
    clientId: auth.client.id,
    requestedBy: auth.practitionerId,
    request: { id: requestId, assisted, email: sendEmail ? auth.client.email : null },
    appOrigin: getRequiredAppOrigin(),
  });
  if (!created) {
    return { ok: false, error: "Could not create the new intake request." };
  }

  if (created.conflict) return SUBMISSION_CONFLICT;
  revalidatePath(`/clients/${clientId}`);
  revalidatePath(`/clients/${clientId}/intake`);
  return { ok: true, intakeId: created.id, intakeUrl: created.url, emailSent: false };
}

export async function getIntakeLinkAction(
  formData: FormData,
): Promise<IntakeReissueResult> {
  const intakeId = formData.get("intake_id");
  const clientId = formData.get("client_id");
  if (typeof intakeId !== "string" || !intakeId) {
    return { ok: false, error: "Missing intake id." };
  }
  if (typeof clientId !== "string" || !clientId) {
    return { ok: false, error: "Missing client id." };
  }

  const auth = await loadAuthorisedClient(clientId);
  if (!auth.ok) return auth;

  const supabase = await createClient();
  const { data: intake, error: intakeErr } = await supabase
    .from("client_intake_forms")
    .select("id, status")
    .eq("id", intakeId)
    .eq("studio_id", auth.studioId)
    .eq("client_id", auth.client.id)
    .is("deleted_at", null)
    .maybeSingle();
  if (intakeErr) {
    logIntakeActionFailure("intake_link_lookup_failed", {
      code: dbErrorCode(intakeErr),
    });
    return { ok: false, error: INTAKE_NOT_AVAILABLE };
  }
  if (!intake) return { ok: false, error: INTAKE_NOT_AVAILABLE };
  if (intake.status !== "in_progress") {
    return {
      ok: false,
      error: "Links can only be generated for in-progress intakes.",
    };
  }

  const url = generateIntakeLinkUrl(intake.id, getRequiredAppOrigin());
  await stampIntakeLinkIssued(createAdminClient(), intake.id, {
    emailed: false,
  });
  return {
    ok: true,
    intakeId: intake.id,
    intakeUrl: url,
    emailSent: false,
  };
}

export async function resendIntakeEmailAction(
  formData: FormData,
): Promise<IntakeReissueResult> {
  const intakeId = formData.get("intake_id");
  const clientId = formData.get("client_id");
  if (typeof intakeId !== "string" || !intakeId) {
    return { ok: false, error: "Missing intake id." };
  }
  if (typeof clientId !== "string" || !clientId) {
    return { ok: false, error: "Missing client id." };
  }

  const auth = await loadAuthorisedClient(clientId);
  if (!auth.ok) return auth;
  const requestId = submissionId(formData, "intake-resend", auth.studioId, auth.practitionerId);
  if (!requestId) return SUBMISSION_REQUIRED;
  const resendRl = await limitPractitionerClientEmail({
    action: "intake_resend",
    practitionerId: auth.practitionerId,
    clientId,
  });
  if (!resendRl.allowed) {
    return {
      ok: false,
      error: "Too many intake emails sent to this client recently. Please try again later.",
    };
  }
  if (!auth.client.email) {
    return {
      ok: false,
      error: "This client has no email on file. Use Copy link instead.",
    };
  }

  const supabase = await createClient();
  const { data: intake, error: intakeErr } = await supabase
    .from("client_intake_forms")
    .select("id, status")
    .eq("id", intakeId)
    .eq("studio_id", auth.studioId)
    .eq("client_id", auth.client.id)
    .is("deleted_at", null)
    .maybeSingle();
  if (intakeErr) {
    logIntakeActionFailure("intake_link_lookup_failed", {
      code: dbErrorCode(intakeErr),
    });
    return { ok: false, error: INTAKE_NOT_AVAILABLE };
  }
  if (!intake) return { ok: false, error: INTAKE_NOT_AVAILABLE };
  if (intake.status !== "in_progress") {
    return {
      ok: false,
      error: "This intake is already submitted; nothing to resend.",
    };
  }

  const studioRes = await loadStudioForReissue(auth.studioId);
  if (!studioRes.ok) return studioRes;

  return deliverIntake(createAdminClient(), requestId, auth, intake.id, auth.client.email, studioRes.studio.name);
}

async function deliverIntake(
  admin: ReturnType<typeof createAdminClient>,
  requestId: string, auth: { studioId: string; practitionerId: string; client: { id: string } },
  intakeId: string, clientEmail: string, studioName: string,
): Promise<IntakeReissueResult> {
  const origin = getRequiredAppOrigin();
  const scope = {
    p_studio_id: auth.studioId, p_actor_id: auth.practitionerId,
    p_client_id: auth.client.id, p_intake_id: intakeId, p_request_id: requestId,
  };
  const message = { intakeId, clientEmail, studioName };
  const render = (at: number) => ({ ...message, intakeUrl: generateIntakeLinkUrl(intakeId, origin, at) });
  const now = Date.now();
  const { data: receipt, error } = await admin.rpc("reserve_intake_resend", {
    ...scope, p_issued_at: new Date(now).toISOString(), p_payload_digest: intakeEmailDigest(render(now)),
  });
  const uncertain = {
    ok: false, error: "Could not confirm the send. Retry here to check the same request.",
  } as const;
  if (error?.code === "HN409") return SUBMISSION_CONFLICT;
  if (error || !receipt || !Number.isFinite(Date.parse(receipt.issued_at))) return uncertain;
  const email = render(Date.parse(receipt.issued_at));
  const digest = intakeEmailDigest(email);
  if (digest !== receipt.digest) return SUBMISSION_CONFLICT;
  const success = { ok: true, intakeId, intakeUrl: email.intakeUrl, emailSent: true } as const;
  if (receipt.settled === true) return success;
  if (receipt.expired !== false || receipt.settled !== false) {
    return { ok: false, error: "This send can no longer be retried safely. Check delivery before refreshing to start a new send." };
  }
  const result = await sendIntakeUpdateRequestToClient({ ...email, idempotencyKey: `intake-resend/${requestId}` });
  if (!result.ok || typeof result.messageId !== "string" || !result.messageId.trim()) {
    logIntakeActionFailure("intake_reissue_email_failed", {
      code: result.ok ? "missing_message_id" : result.error,
    });
    return uncertain;
  }

  const settled = await admin.rpc("settle_intake_resend", { ...scope, p_payload_digest: digest });
  if (settled.error || settled.data !== true) {
    logIntakeActionFailure("intake_resend_settlement_failed", {
      code: settled.error ? dbErrorCode(settled.error) : "unconfirmed",
    });
    return uncertain;
  }
  return success;
}

export type AssistedSaveResult =
  | { ok: true; revision: string }
  | { ok: false; error: string };

export type AssistedHandoffResult =
  | { ok: true; intakeUrl: string }
  | { ok: false; error: string };

async function loadAssistedIntake(
  intakeId: string,
  clientId: string,
): Promise<
  | {
      ok: true;
      studioId: string;
      actor: { practitioner_id: string; display_name: string };
      responses: Record<string, unknown>;
      revision: string;
      catalogue: Questionnaire;
    }
  | { ok: false; error: string }
> {
  const auth = await loadAuthorisedClient(clientId);
  if (!auth.ok) return { ok: false, error: ASSISTED_NOT_PERMITTED };

  const supabase = await createClient();
  const { data: intake, error: intakeErr } = await supabase
    .from("client_intake_forms")
    .select("id, status, responses, revision, questionnaire_snapshot")
    .eq("id", intakeId)
    .eq("studio_id", auth.studioId)
    .eq("client_id", auth.client.id)
    .is("deleted_at", null)
    .eq("status", "in_progress")
    .maybeSingle();
  if (intakeErr) {
    logIntakeActionFailure("assisted_intake_lookup_failed", {
      code: dbErrorCode(intakeErr),
    });
    return { ok: false, error: ASSISTED_DB_FAILURE };
  }
  if (!intake || intakeRevision(intake.revision) === null) return { ok: false, error: ASSISTED_NOT_PERMITTED };

  const catalogue = questionnaireForRow(intake.questionnaire_snapshot);
  if (catalogue.kind === "invalid") return { ok: false, error: QUESTIONNAIRE_UNAVAILABLE };

  return {
    ok: true,
    studioId: auth.studioId,
    actor: {
      practitioner_id: auth.practitionerId,
      display_name: auth.practitionerName,
    },
    responses: (intake.responses as Record<string, unknown>) ?? {},
    revision: intakeRevision(intake.revision)!,
    catalogue,
  };
}

export async function saveAssistedIntakeStepAction(payload: {
  intakeId: string;
  clientId: string;
  step: number;
  responses: Record<string, unknown>;
  expectedRevision?: unknown;
}): Promise<AssistedSaveResult> {
  const { intakeId, clientId } = payload;
  const expectedRevision = intakeRevision(payload.expectedRevision);
  if (typeof intakeId !== "string" || !intakeId) {
    return { ok: false, error: ASSISTED_NOT_PERMITTED };
  }
  if (typeof clientId !== "string" || !clientId) {
    return { ok: false, error: ASSISTED_NOT_PERMITTED };
  }
  if (expectedRevision === null) {
    return { ok: false, error: ASSISTED_STALE };
  }

  const step = Math.floor(Number(payload.step));

  const loaded = await loadAssistedIntake(intakeId, clientId);
  if (!loaded.ok) return loaded;
  if (loaded.revision !== expectedRevision) return { ok: false, error: INTAKE_CONFLICT };
  const enterable = loaded.catalogue.steps.slice(0, -1).some((s) => s.id === step);
  if (!enterable) return { ok: false, error: ASSISTED_CLIENT_OWNED };
  const answers = sanitizePractitionerAssistedAnswers(payload.responses, loaded.catalogue.steps, loaded.catalogue.clientOwnedKeys);

  const forbidden = assistedKeysChanged(payload.responses, loaded.responses, loaded.catalogue.clientOwnedKeys);
  if (forbidden.length > 0) {
    logIntakeActionFailure("assisted_client_owned_key_rejected", {
      note: `rejected ${forbidden.length} client-owned key change(s)`,
    });
    return { ok: false, error: ASSISTED_CLIENT_OWNED };
  }

  const merged: Record<string, unknown> = { ...loaded.responses, ...answers };

  const studioError = studioAnswerError(merged, loaded.catalogue.steps);
  if (studioError) return { ok: false, error: studioError };
  const invalidChoices = findInvalidChoiceAnswers(merged, loaded.catalogue.steps).filter(
    (key) => Object.hasOwn(answers, key) && !isDeepStrictEqual(answers[key], loaded.responses[key]),
  );
  if (invalidChoices.length > 0) {
    logIntakeActionFailure("assisted_invalid_choice_rejected", {
      note: `rejected ${invalidChoices.length} out-of-range choice answer(s)`,
    });
    return { ok: false, error: ASSISTED_INVALID_CHOICE };
  }

  merged[PRACTITIONER_ASSISTED_ENTRY.id] = recordAssistedEntry(
    loaded.responses[PRACTITIONER_ASSISTED_ENTRY.id],
    loaded.actor,
    new Date().toISOString(),
  );

  const written = await writeIntakeRevision(createAdminClient(), {
    intakeId, studioId: loaded.studioId, clientId, expectedRevision,
    responses: merged, step, operation: "save",
  });
  if (!written.ok) return written;
  revalidatePath(`/clients/${clientId}/intake`);
  return { ok: true, revision: written.revision };
}

export async function handOffAssistedIntakeAction(
  formData: FormData,
): Promise<AssistedHandoffResult> {
  const intakeId = formData.get("intake_id");
  const clientId = formData.get("client_id");
  if (typeof intakeId !== "string" || !intakeId) {
    return { ok: false, error: ASSISTED_NOT_PERMITTED };
  }
  if (typeof clientId !== "string" || !clientId) {
    return { ok: false, error: ASSISTED_NOT_PERMITTED };
  }

  const expectedRevision = intakeRevision(formData.get("expected_revision"));
  if (expectedRevision === null) return { ok: false, error: INTAKE_CONFLICT };
  const loaded = await loadAssistedIntake(intakeId, clientId);
  if (!loaded.ok) return { ok: false, error: loaded.error };
  if (loaded.revision !== expectedRevision) return { ok: false, error: INTAKE_CONFLICT };

  const lastStep = loaded.catalogue.steps[loaded.catalogue.steps.length - 1].id;
  const patch: Record<string, unknown> = { current_step: lastStep };

  const stamped = recordAssistedHandoff(
    loaded.responses[PRACTITIONER_ASSISTED_ENTRY.id],
    loaded.actor,
    new Date().toISOString(),
  );
  if (stamped) {
    patch.responses = {
      ...loaded.responses,
      [PRACTITIONER_ASSISTED_ENTRY.id]: stamped,
    };
  }

  const written = await writeIntakeRevision(createAdminClient(), {
    intakeId, studioId: loaded.studioId, clientId, expectedRevision,
    responses: (patch.responses ?? loaded.responses) as Record<string, unknown>,
    step: lastStep, operation: "handoff",
  });
  if (!written.ok) return written;

  const url = generateIntakeLinkUrl(intakeId, getRequiredAppOrigin());
  await stampIntakeLinkIssued(createAdminClient(), intakeId, { emailed: false });

  revalidatePath(`/clients/${clientId}/intake`);
  return { ok: true, intakeUrl: url };
}

export type StartAssistedIntakeResult =
  | { ok: true; intakeId: string }
  | { ok: false; error: string };

const START_NOT_PERMITTED =
  "This client's intake cannot be started from here. Refresh and try again.";

const START_DB_FAILURE =
  "Could not start an intake for this client. Please try again.";

export async function startAssistedIntakeAction(
  formData: FormData,
): Promise<StartAssistedIntakeResult> {
  const clientId = formData.get("client_id");
  if (typeof clientId !== "string" || !clientId) {
    return { ok: false, error: START_NOT_PERMITTED };
  }

  const auth = await loadAuthorisedClient(clientId);
  if (!auth.ok) return { ok: false, error: START_NOT_PERMITTED };

  const supabase = await createClient();
  const { data: existing, error: existingErr } = await supabase
    .from("client_intake_forms")
    .select("id")
    .eq("studio_id", auth.studioId)
    .eq("client_id", auth.client.id)
    .is("deleted_at", null)
    .eq("status", "in_progress")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (existingErr) {
    logIntakeActionFailure("start_assisted_intake_lookup_failed", {
      code: dbErrorCode(existingErr),
    });
    return { ok: false, error: START_DB_FAILURE };
  }
  if (existing) {
    return { ok: true, intakeId: existing.id as string };
  }

  const requestId = submissionId(formData, "intake-assisted", auth.studioId, auth.practitionerId);
  if (!requestId) return SUBMISSION_REQUIRED;
  const created = await issueStaffIntake(auth, requestId, true, false);
  if (!created.ok) {
    logIntakeActionFailure("start_assisted_intake_create_failed", {
      note: "delegated intake creation refused",
    });
    return { ok: false, error: START_DB_FAILURE };
  }

  return { ok: true, intakeId: created.intakeId };
}
