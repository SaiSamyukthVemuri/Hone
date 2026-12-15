import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import {
  buildConsentTemplateSnapshot,
  withRenderedTemplateHash,
} from "@/lib/consent/template-snapshot";
import {
  PHOTO_CONSENT_ACCEPT_LABEL,
  PHOTO_CONSENT_DENY_LABEL,
} from "@/lib/consent/sign-consent-form";
import {
  INTAKE_CONSENT_COLLECTED_FORM_TYPES,
  INTAKE_CONSENT_RESPONSES,
  isIntakeConsentCollectedFormType,
  normalizeIntakeConsentClaims,
  retainedHistoricalConsentForms,
  type IntakeConsentFormClaim,
  type IntakeConsentFormRecord,
  type IntakeConsentFormType,
  type IntakeConsentResponsesRecord,
} from "@/lib/intake/consent-forms";
import { dbErrorCode } from "@/lib/logging/error-class";
import {
  effectiveBookingRequirement,
  type ConsentBookingRequirement,
} from "@/lib/booking/required-steps-rules";

type LiveConsentTemplateRow = {
  id: string;
  title: string;
  description: string | null;
  body: string;
  form_type: string;
  version: number;
  booking_requirement?: ConsentBookingRequirement | null;
};

export type IntakeConsentScope = "intake" | "booking";

// Constraint: a pre-booking intake collects only the treatment consents required to book.
function inScope(row: LiveConsentTemplateRow, scope: IntakeConsentScope): boolean {
  if (scope === "intake" || row.form_type !== "treatment_consent") return true;
  return effectiveBookingRequirement(row) === "before_booking";
}

async function loadLiveIntakeConsentTemplates(
  studioId: string,
  scope: IntakeConsentScope = "intake",
): Promise<LiveConsentTemplateRow[] | null> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("consent_form_templates")
    .select(
      scope === "booking"
        ? "id, title, description, body, form_type, version, booking_requirement"
        : "id, title, description, body, form_type, version",
    )
    .eq("studio_id", studioId)
    .eq("is_live", true)
    .eq("status", "active")
    .in("form_type", [...INTAKE_CONSENT_COLLECTED_FORM_TYPES])
    .order("created_at", { ascending: true })
    .order("id", { ascending: true });
  if (error) {
    console.error(
      JSON.stringify({
        event: "intake_consent_templates_load_failed",
        code: dbErrorCode(error),
        timestamp: new Date().toISOString(),
      }),
    );
    return null;
  }
  return ((data ?? []) as unknown as LiveConsentTemplateRow[]).filter(
    (row) => isIntakeConsentCollectedFormType(row.form_type) && inScope(row, scope),
  );
}

export type IntakeConsentPortalCompletion = {
  response: "accepted" | "denied";
  signedAtIso: string;
  templateVersion: number;
};

type SignatureRow = {
  template_id: string;
  template_hash: string;
  template_version: number;
  response: string;
  signed_at: string;
};

async function loadCurrentPortalCompletions(input: {
  studioId: string;
  clientId: string;
  rows: LiveConsentTemplateRow[];
}): Promise<Map<string, IntakeConsentPortalCompletion>> {
  const out = new Map<string, IntakeConsentPortalCompletion>();
  if (input.rows.length === 0) return out;

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("client_consent_signatures")
    .select("template_id, template_hash, template_version, response, signed_at")
    .eq("studio_id", input.studioId)
    .eq("client_id", input.clientId)
    .in(
      "template_id",
      input.rows.map((r) => r.id),
    )
    .order("signed_at", { ascending: false });
  if (error) {
    console.error(
      JSON.stringify({
        event: "intake_consent_portal_completions_load_failed",
        code: dbErrorCode(error),
        timestamp: new Date().toISOString(),
      }),
    );
    return out;
  }

  const sigs = (data ?? []) as SignatureRow[];
  for (const row of input.rows) {
    const canonical = buildConsentTemplateSnapshot({
      title: row.title,
      body: row.body,
      version: row.version,
    }).templateHash;
    const match = sigs.find(
      (s) => s.template_id === row.id && s.template_hash === canonical,
    );
    if (!match) continue;
    if (row.form_type === "photo_consent") {
      if (match.response !== "accepted" && match.response !== "denied") continue;
      out.set(row.id, {
        response: match.response,
        signedAtIso: match.signed_at,
        templateVersion: match.template_version,
      });
      continue;
    }
    if (match.response !== "accepted") continue;
    out.set(row.id, {
      response: "accepted",
      signedAtIso: match.signed_at,
      templateVersion: match.template_version,
    });
  }
  return out;
}

export type IntakeConsentFormForRender = {
  templateId: string;
  formType: IntakeConsentFormType;
  title: string;
  description: string | null;
  body: string;
  version: number;
  renderedTemplateHash: string;
  portalCompletion: IntakeConsentPortalCompletion | null;
};

export async function getIntakeConsentFormsForRender(
  studioId: string,
  clientId: string,
  scope: IntakeConsentScope = "intake",
): Promise<IntakeConsentFormForRender[]> {
  const rows = await loadLiveIntakeConsentTemplates(studioId, scope);
  if (!rows) return [];
  const portal = await loadCurrentPortalCompletions({
    studioId,
    clientId,
    rows,
  });
  return rows.map((row) => {
    const withHash = withRenderedTemplateHash({
      title: row.title,
      body: row.body,
      version: row.version,
    });
    return {
      templateId: row.id,
      formType: row.form_type as IntakeConsentFormType,
      title: row.title,
      description: row.description,
      body: row.body,
      version: row.version,
      renderedTemplateHash: withHash.renderedTemplateHash,
      portalCompletion: portal.get(row.id) ?? null,
    };
  });
}

export type IntakeConsentGateRejection =
  | "lookup_failed"
  | "missing_response"
  | "stale_template"
  | "treatment_not_accepted"
  | "photo_not_answered";

export type IntakeConsentGateResult =
  | { ok: true; record: IntakeConsentResponsesRecord | null }
  | { ok: false; error: string; reason: IntakeConsentGateRejection };

export const INTAKE_CONSENT_STALE_MESSAGE =
  "This form changed while you were reviewing it. Please refresh and review the current version before continuing.";

const ERR_TREATMENT =
  "Please confirm you have read and agree to each consent form before submitting.";
const ERR_PHOTO = "Please choose your photo consent response before submitting.";
const ERR_MISSING =
  "Please complete the consent forms before submitting your intake.";
const ERR_LOOKUP =
  "We couldn't load the studio's consent forms. Please refresh and try again.";

function reject(
  reason: IntakeConsentGateRejection,
  error: string,
): IntakeConsentGateResult {
  return { ok: false, error, reason };
}

function buildRecord(
  row: LiveConsentTemplateRow,
  response: "accepted" | "denied",
  respondedAtIso: string | null,
): IntakeConsentFormRecord {
  const snapshot = buildConsentTemplateSnapshot({
    title: row.title,
    body: row.body,
    version: row.version,
  });
  const isPhoto = row.form_type === "photo_consent";
  const record: IntakeConsentFormRecord = {
    template_id: row.id,
    form_type: row.form_type as IntakeConsentFormType,
    template_version: snapshot.templateVersion,
    title_snapshot: snapshot.templateTitleSnapshot,
    body_snapshot: snapshot.templateBodySnapshot,
    template_hash: snapshot.templateHash,
    response,
    response_label_snapshot: isPhoto
      ? response === "accepted"
        ? PHOTO_CONSENT_ACCEPT_LABEL
        : PHOTO_CONSENT_DENY_LABEL
      : null,
  };
  if (respondedAtIso) record.responded_at = respondedAtIso;
  return record;
}

function findClaim(
  claims: IntakeConsentFormClaim[],
  templateId: string,
): IntakeConsentFormClaim | undefined {
  return claims.find((c) => c.template_id === templateId);
}

export async function validateIntakeConsentResponses(input: {
  studioId: string;
  clientId: string;
  responses: Record<string, unknown>;
  respondedAtIso: string | null;
  storedResponses?: Record<string, unknown> | null;
  scope?: IntakeConsentScope;
}): Promise<IntakeConsentGateResult> {
  const rows = await loadLiveIntakeConsentTemplates(input.studioId, input.scope);
  if (!rows) return reject("lookup_failed", ERR_LOOKUP);

  const retained = retainedHistoricalConsentForms(input.storedResponses);

  if (rows.length === 0) {
    return retained.length > 0
      ? {
          ok: true,
          record: {
            version: INTAKE_CONSENT_RESPONSES.version,
            forms: retained,
          },
        }
      : { ok: true, record: null };
  }

  const claims =
    normalizeIntakeConsentClaims(input.responses[INTAKE_CONSENT_RESPONSES.id])
      ?.forms ?? [];

  const portal = await loadCurrentPortalCompletions({
    studioId: input.studioId,
    clientId: input.clientId,
    rows,
  });

  const records: IntakeConsentFormRecord[] = [];
  for (const row of rows) {
    if (portal.has(row.id)) continue;

    const claim = findClaim(claims, row.id);
    if (!claim) return reject("missing_response", ERR_MISSING);

    if (claim.form_type !== row.form_type) {
      return reject("stale_template", INTAKE_CONSENT_STALE_MESSAGE);
    }
    const canonical = buildConsentTemplateSnapshot({
      title: row.title,
      body: row.body,
      version: row.version,
    }).templateHash;
    if (claim.rendered_template_hash !== canonical) {
      return reject("stale_template", INTAKE_CONSENT_STALE_MESSAGE);
    }

    if (row.form_type === "treatment_consent") {
      if (claim.response !== "accepted") {
        return reject("treatment_not_accepted", ERR_TREATMENT);
      }
      records.push(buildRecord(row, "accepted", input.respondedAtIso));
      continue;
    }

    if (claim.response !== "accepted" && claim.response !== "denied") {
      return reject("photo_not_answered", ERR_PHOTO);
    }
    records.push(buildRecord(row, claim.response, input.respondedAtIso));
  }

  const forms = [...records, ...retained];

  if (forms.length === 0) return { ok: true, record: null };

  return {
    ok: true,
    record: { version: INTAKE_CONSENT_RESPONSES.version, forms },
  };
}

export async function buildIntakeConsentDraftRecord(input: {
  studioId: string;
  responses: Record<string, unknown>;
  storedResponses?: Record<string, unknown> | null;
}): Promise<IntakeConsentResponsesRecord | null> {
  const retained = retainedHistoricalConsentForms(input.storedResponses);
  const raw = input.responses[INTAKE_CONSENT_RESPONSES.id];
  if (raw === undefined || raw === null) {
    return retained.length > 0
      ? { version: INTAKE_CONSENT_RESPONSES.version, forms: retained }
      : null;
  }
  const claims = normalizeIntakeConsentClaims(raw)?.forms ?? [];
  if (claims.length === 0) {
    return { version: INTAKE_CONSENT_RESPONSES.version, forms: retained };
  }
  const rows = await loadLiveIntakeConsentTemplates(input.studioId);
  if (!rows || rows.length === 0) {
    return retained.length > 0
      ? { version: INTAKE_CONSENT_RESPONSES.version, forms: retained }
      : null;
  }

  const records: IntakeConsentFormRecord[] = [];
  for (const row of rows) {
    const claim = findClaim(claims, row.id);
    if (!claim) continue;
    if (claim.form_type !== row.form_type) continue;
    const canonical = buildConsentTemplateSnapshot({
      title: row.title,
      body: row.body,
      version: row.version,
    }).templateHash;
    if (claim.rendered_template_hash !== canonical) continue;
    records.push(buildRecord(row, claim.response, null));
  }
  return {
    version: INTAKE_CONSENT_RESPONSES.version,
    forms: [...records, ...retained],
  };
}
