import "server-only";
import { matchesSubmission, SUBMISSION_CONFLICT } from "@/lib/actions/submission";
import type { SupabaseClient } from "@supabase/supabase-js";
import { buildConsentTemplateSnapshot } from "./template-snapshot";
import { dbErrorCode } from "@/lib/logging/error-class";

export type ConsentSignatureIdentity = {
  studioId: string;
  clientId: string;
};

export type ConsentSignatureInteraction = {
  templateId: string;
  typedName: string;
  agreed: boolean;
  response: string | null;
  renderedTemplateHash: string;
  renderedFormType: string;
};

export type RecordConsentSignatureInput = {
  signatureId: string;
  admin: SupabaseClient;
  identity: ConsentSignatureIdentity;
  interaction: ConsentSignatureInteraction;
  allowedFormTypes?: ReadonlyArray<string>;
  ipHash: string | null;
  userAgentHash: string | null;
};

export type RecordConsentSignatureResult =
  | {
      ok: true;
      signatureId: string;
      superseded?: boolean;
      templateId: string;
      formType: string;
      templateVersion: number;
    }
  | { ok: false; error: string; reason: ConsentSignatureRejection };

export type ConsentSignatureRejection =
  | "missing_template"
  | "name_missing"
  | "name_too_long"
  | "not_agreed"
  | "missing_rendered_hash"
  | "client_lookup_failed"
  | "client_unavailable"
  | "template_lookup_failed"
  | "template_unavailable"
  | "form_type_not_allowed"
  | "photo_response_missing"
  | "stale_template"
  | "stale_form_type"
  | "submission_conflict"
  | "insert_failed";

const NAME_MIN = 1;
const NAME_MAX = 200;

export const PHOTO_CONSENT_ACCEPT_LABEL =
  "I consent to photo use as described above.";
export const PHOTO_CONSENT_DENY_LABEL = "I do not consent to photo use.";

export const STALE_CONSENT_FORM_MESSAGE =
  "This form changed while you were reviewing it. Please refresh and review the current version before signing.";

const ERR_MISSING_TEMPLATE = "Missing form reference.";
const ERR_NAME_MISSING = "Type your full name to sign.";
const ERR_NAME_TOO_LONG = `Name must be ${NAME_MAX} characters or fewer.`;
const ERR_NOT_AGREED = "Please confirm you have read and agree to this form.";
const ERR_UNAVAILABLE = "This form is no longer available to sign.";
const ERR_GENERIC = "Couldn't sign this form. Please try again.";
const ERR_PHOTO_RESPONSE = "Please choose your photo consent response.";
const ERR_INSERT = "Couldn't save your signature. Please try again.";

function reject(
  reason: ConsentSignatureRejection,
  error: string,
): RecordConsentSignatureResult {
  return { ok: false, error, reason };
}

export async function recordConsentSignature(
  input: RecordConsentSignatureInput,
): Promise<RecordConsentSignatureResult> {
  const { admin, identity, interaction, allowedFormTypes } = input;

  const templateId = interaction.templateId.trim();
  const signatureName = interaction.typedName.trim();
  const renderedTemplateHash = interaction.renderedTemplateHash.trim();
  const renderedFormType = interaction.renderedFormType.trim();

  if (!templateId) return reject("missing_template", ERR_MISSING_TEMPLATE);
  if (signatureName.length < NAME_MIN) {
    return reject("name_missing", ERR_NAME_MISSING);
  }
  if (signatureName.length > NAME_MAX) {
    return reject("name_too_long", ERR_NAME_TOO_LONG);
  }
  if (!interaction.agreed) return reject("not_agreed", ERR_NOT_AGREED);

  if (!renderedTemplateHash || !renderedFormType) {
    return reject("missing_rendered_hash", STALE_CONSENT_FORM_MESSAGE);
  }

  const { data: client, error: clientErr } = await admin
    .from("clients")
    .select("id, archived_at")
    .eq("id", identity.clientId)
    .eq("studio_id", identity.studioId)
    .maybeSingle();
  if (clientErr) {
    console.error(
      JSON.stringify({
        event: "consent_sign_client_lookup_failed",
        code: dbErrorCode(clientErr),
        timestamp: new Date().toISOString(),
      }),
    );
    return reject("client_lookup_failed", ERR_GENERIC);
  }
  if (!client || client.archived_at != null) {
    return reject("client_unavailable", ERR_UNAVAILABLE);
  }

  const { data: template, error: templateErr } = await admin
    .from("consent_form_templates")
    .select("id, title, body, version, status, studio_id, form_type")
    .eq("id", templateId)
    .eq("studio_id", identity.studioId)
    .eq("is_live", true)
    .eq("status", "active")
    .maybeSingle();
  if (templateErr) {
    console.error(
      JSON.stringify({
        event: "consent_sign_template_lookup_failed",
        code: dbErrorCode(templateErr),
        timestamp: new Date().toISOString(),
      }),
    );
    return reject("template_lookup_failed", ERR_GENERIC);
  }
  if (!template) return reject("template_unavailable", ERR_UNAVAILABLE);

  if (allowedFormTypes && !allowedFormTypes.includes(template.form_type)) {
    return reject("form_type_not_allowed", ERR_UNAVAILABLE);
  }

  const snapshot = buildConsentTemplateSnapshot({
    title: template.title,
    body: template.body,
    version: template.version,
  });

  if (snapshot.templateHash !== renderedTemplateHash) {
    return reject("stale_template", STALE_CONSENT_FORM_MESSAGE);
  }

  if (template.form_type !== renderedFormType) {
    return reject("stale_form_type", STALE_CONSENT_FORM_MESSAGE);
  }

  let response: "accepted" | "denied";
  let responseLabelSnapshot: string | null;
  if (template.form_type === "photo_consent") {
    const raw = (interaction.response ?? "").trim();
    if (raw !== "accepted" && raw !== "denied") {
      return reject("photo_response_missing", ERR_PHOTO_RESPONSE);
    }
    response = raw;
    responseLabelSnapshot =
      response === "accepted"
        ? PHOTO_CONSENT_ACCEPT_LABEL
        : PHOTO_CONSENT_DENY_LABEL;
  } else {
    response = "accepted";
    responseLabelSnapshot = null;
  }

  const signature = {
    id: input.signatureId,
    studio_id: identity.studioId,
    client_id: identity.clientId,
    template_id: template.id,
    template_title_snapshot: snapshot.templateTitleSnapshot,
    template_body_snapshot: snapshot.templateBodySnapshot,
    template_version: snapshot.templateVersion,
    template_hash: snapshot.templateHash,
    signature_name: signatureName,
    response,
    response_label_snapshot: responseLabelSnapshot,
  };
  const { data: created, error: insertErr } = await admin
    .from("client_consent_signatures")
    .insert({ ...signature, ip_hash: input.ipHash, user_agent_hash: input.userAgentHash })
    .select("id")
    .single();
  if (insertErr?.code === "23505") {
    // Security: A retry from another device must preserve the original signing evidence.
    const { data: saved, error } = await admin.from("client_consent_signatures")
      .select("id, studio_id, client_id, template_id, template_title_snapshot, template_body_snapshot, template_version, template_hash, signature_name, response, response_label_snapshot")
      .eq("studio_id", identity.studioId)
      .eq("client_id", identity.clientId)
      .eq("id", input.signatureId)
      .maybeSingle();
    if (error || !saved) return reject("insert_failed", ERR_INSERT);
    if (!matchesSubmission(saved, signature)) return reject("submission_conflict", SUBMISSION_CONFLICT.error);
    let superseded = false;
    if (template.form_type === "card_authorization") {
      // Constraint: Repair a missed pointer refresh only for the most recent signature.
      const { data: latest, error: latestError } = await admin.from("client_consent_signatures")
        .select("id")
        .eq("studio_id", identity.studioId)
        .eq("client_id", identity.clientId)
        .eq("template_id", template.id)
        .order("signed_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (latestError || !latest) return reject("insert_failed", ERR_GENERIC);
      superseded = latest.id !== saved.id;
    }
    return {
      ok: true, superseded, signatureId: saved.id, templateId: template.id,
      formType: template.form_type, templateVersion: snapshot.templateVersion,
    };
  }
  if (insertErr || !created) {
    console.error(
      JSON.stringify({
        event: "consent_sign_insert_failed",
        code: dbErrorCode(insertErr),
        templateId: template.id,
        timestamp: new Date().toISOString(),
      }),
    );
    return reject("insert_failed", ERR_INSERT);
  }

  return {
    ok: true,
    signatureId: created.id,
    templateId: template.id,
    formType: template.form_type,
    templateVersion: snapshot.templateVersion,
  };
}
