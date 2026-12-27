import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import type {
  ClientConsentSignature,
  ClientConsentSignatureResponse,
  ConsentFormTemplate,
} from "@/lib/types/database";
import { consentRowState, type ConsentRowState } from "./signature-status";
import { dbErrorCode, thrownErrorClass } from "@/lib/logging/error-class";

export type ConsentFormTemplateForPractitioner = ConsentFormTemplate;

export type CardAuthorizationScope = { includeCardAuthorization: boolean };
type SummaryScope = CardAuthorizationScope & { summaryOnly: true };
type DetailScope = CardAuthorizationScope & { summaryOnly?: false };

export type ProfileConsentTemplate = Pick<
  ConsentFormTemplate,
  "id" | "title" | "form_type" | "version" | "status" | "is_live"
>;

const NON_FINANCE_FORM_TYPES = [
  "general",
  "treatment_consent",
  "policy_acknowledgement",
  "photo_consent",
] as const;

export type ConsentTemplatesCheck<T> = { status: "ok"; templates: T[] } | { status: "unavailable" };

export function checkConsentTemplatesForStudio(
  studioId: string,
  scope: DetailScope,
): Promise<ConsentTemplatesCheck<ConsentFormTemplateForPractitioner>>;
export function checkConsentTemplatesForStudio(
  studioId: string,
  scope: SummaryScope,
): Promise<ConsentTemplatesCheck<ProfileConsentTemplate>>;
export async function checkConsentTemplatesForStudio(
  studioId: string,
  scope: SummaryScope | DetailScope,
): Promise<ConsentTemplatesCheck<ProfileConsentTemplate>> {
  const admin = createAdminClient();
  const templates = admin.from("consent_form_templates");
  const selection = scope.summaryOnly
    ? templates.select("id, title, form_type, version, status, is_live")
    : templates.select("*");
  let query = selection.eq("studio_id", studioId);
  if (scope.includeCardAuthorization !== true) {
    query = query.in("form_type", [...NON_FINANCE_FORM_TYPES]);
  }
  const { data, error } = await query
    .order("status", { ascending: true })
    .order("created_at", { ascending: false });
  if (error) {
    console.error(
      JSON.stringify({
        event: "consent_templates_for_studio_failed",
        code: dbErrorCode(error),
        timestamp: new Date().toISOString(),
      }),
    );
    return { status: "unavailable" };
  }
  return { status: "ok", templates: data ?? [] };
}

export async function getConsentTemplatesForStudio(
  studioId: string,
  scope: DetailScope,
): Promise<ConsentFormTemplateForPractitioner[]> {
  const r = await checkConsentTemplatesForStudio(studioId, scope);
  return r.status === "ok" ? r.templates : [];
}

export type ConsentFormTemplateForPortal = Pick<
  ConsentFormTemplate,
  "id" | "title" | "description" | "body" | "form_type" | "version"
>;

export async function checkActiveConsentTemplatesForPortal(
  studioId: string,
): Promise<ConsentTemplatesCheck<ConsentFormTemplateForPortal>> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("consent_form_templates")
    .select("id, title, description, body, form_type, version")
    .eq("studio_id", studioId)
    .eq("is_live", true)
    .eq("status", "active")
    .order("created_at", { ascending: true });
  if (error || !Array.isArray(data)) {
    console.error(
      JSON.stringify({
        event: "consent_templates_for_portal_failed",
        code: dbErrorCode(error),
        timestamp: new Date().toISOString(),
      }),
    );
    return { status: "unavailable" };
  }
  return { status: "ok", templates: data as ConsentFormTemplateForPortal[] };
}

export async function getActiveConsentTemplatesForPortal(
  studioId: string,
): Promise<ConsentFormTemplateForPortal[]> {
  const r = await checkActiveConsentTemplatesForPortal(studioId);
  return r.status === "ok" ? r.templates : [];
}

export type PortalSignatureSummary = {
  template_id: string;
  signed_at: string;
  signature_name: string;
  template_version: number;
  template_hash: string;
  response: ClientConsentSignatureResponse;
};

export async function getLatestSignaturesByTemplateForPortal(
  studioId: string,
  clientId: string,
): Promise<Map<string, PortalSignatureSummary> | null> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("client_consent_signatures")
    .select(
      "template_id, signed_at, signature_name, template_version, template_hash, response",
    )
    .eq("studio_id", studioId)
    .eq("client_id", clientId)
    .order("signed_at", { ascending: false });
  if (error || !Array.isArray(data)) {
    console.error(
      JSON.stringify({
        event: "consent_signatures_for_portal_failed",
        code: dbErrorCode(error),
        timestamp: new Date().toISOString(),
      }),
    );
    return null;
  }
  const map = new Map<string, PortalSignatureSummary>();
  for (const row of data) {
    const r = row as PortalSignatureSummary;
    if (!map.has(r.template_id)) map.set(r.template_id, r);
  }
  return map;
}

export async function getLatestIntakeResponsesForPortal(studioId: string, clientId: string): Promise<{ responses: unknown } | null> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("client_intake_forms")
    .select("responses")
    .eq("studio_id", studioId)
    .eq("client_id", clientId)
    .in("status", ["submitted", "reviewed"])
    .is("deleted_at", null)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) {
    console.error(
      JSON.stringify({ event: "intake_responses_for_portal_failed", code: dbErrorCode(error), timestamp: new Date().toISOString() }),
    );
    return null;
  }
  return { responses: data?.responses ?? null };
}

export type PractitionerSignatureSummary = Pick<
  ClientConsentSignature,
  | "id"
  | "template_id"
  | "template_title_snapshot"
  | "template_version"
  | "signature_name"
  | "signed_at"
  | "response"
  | "template_body_snapshot"
  | "response_label_snapshot"
  | "template_hash"
  | "created_at"
>;

export type ProfileConsentSignature = Pick<
  PractitionerSignatureSummary,
  "template_id" | "template_version" | "response" | "signed_at"
>;

export function getLatestSignaturesForPractitionerView(
  studioId: string,
  clientId: string,
  scope: DetailScope,
): Promise<PractitionerSignatureSummary[]>;
export function getLatestSignaturesForPractitionerView(
  studioId: string,
  clientId: string,
  scope: SummaryScope,
): Promise<ProfileConsentSignature[]>;
export async function getLatestSignaturesForPractitionerView(
  studioId: string,
  clientId: string,
  scope: SummaryScope | DetailScope,
): Promise<ProfileConsentSignature[]> {
  const admin = createAdminClient();
  let allowedTemplateIds: string[] | null = null;
  let authorizedSignatureIds: string[] = [];
  if (scope.includeCardAuthorization !== true) {
    const [templates, cards] = await Promise.all([
      admin
        .from("consent_form_templates")
        .select("id")
        .eq("studio_id", studioId)
        .in("form_type", [...NON_FINANCE_FORM_TYPES]),
      admin
        .from("client_payment_methods")
        .select("card_authorization_signature_id")
        .eq("studio_id", studioId)
        .eq("client_id", clientId)
        .not("card_authorization_signature_id", "is", null),
    ]);
    const classifyError = templates.error ?? cards.error;
    if (classifyError) {
      console.error(
        JSON.stringify({
          event: "consent_signatures_for_practitioner_failed",
          code: dbErrorCode(classifyError),
          timestamp: new Date().toISOString(),
        }),
      );
      return [];
    }
    allowedTemplateIds = (templates.data ?? []).map((t) => (t as { id: string }).id);
    authorizedSignatureIds = (cards.data ?? []).map(
      (c) => (c as { card_authorization_signature_id: string }).card_authorization_signature_id,
    );
    if (allowedTemplateIds.length === 0) return [];
  }
  const signatures = admin.from("client_consent_signatures");
  const selection = scope.summaryOnly
    ? signatures.select("template_id, template_version, response, signed_at")
    : signatures.select(
        "id, template_id, template_title_snapshot, template_version, signature_name, signed_at, response, template_body_snapshot, response_label_snapshot, template_hash, created_at",
      );
  let query = selection
    .eq("studio_id", studioId)
    .eq("client_id", clientId);
  if (allowedTemplateIds) {
    query = query.in("template_id", allowedTemplateIds);
  }
  if (authorizedSignatureIds.length > 0) {
    query = query.not("id", "in", `(${authorizedSignatureIds.join(",")})`);
  }
  const { data, error } = await query.order("signed_at", { ascending: false });
  if (error) {
    console.error(
      JSON.stringify({
        event: "consent_signatures_for_practitioner_failed",
        code: dbErrorCode(error),
        timestamp: new Date().toISOString(),
      }),
    );
    return [];
  }
  const seen = new Set<string>();
  const result: ProfileConsentSignature[] = [];
  for (const row of data ?? []) {
    if (seen.has(row.template_id)) continue;
    seen.add(row.template_id);
    result.push(row);
  }
  return result;
}

export async function getPhotoConsentStateForClient(
  studioId: string,
  clientId: string,
): Promise<ConsentRowState | null> {
  const admin = createAdminClient();
  const { data: template } = await admin
    .from("consent_form_templates")
    .select("id, form_type, version")
    .eq("studio_id", studioId)
    .eq("form_type", "photo_consent")
    .eq("is_live", true)
    .eq("status", "active")
    .order("version", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!template) return null;

  const { data: sig } = await admin
    .from("client_consent_signatures")
    .select("template_version, response")
    .eq("studio_id", studioId)
    .eq("client_id", clientId)
    .eq("template_id", template.id as string)
    .order("signed_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  return consentRowState(
    { form_type: template.form_type as string, version: template.version as number },
    sig
      ? {
          template_version: sig.template_version as number,
          response: sig.response as string | null,
        }
      : undefined,
  );
}

export type PortalPhotoConsentView = {
  templateId: string;
  state: ConsentRowState;
  templateTitle: string;
  currentVersion: number;
  record: PractitionerSignatureSummary | null;
};

export async function getPortalPhotoConsentsForPractitionerView(
  studioId: string,
  clientId: string,
): Promise<PortalPhotoConsentView[]> {
  const admin = createAdminClient();

  const { data: templates, error: templatesError } = await admin
    .from("consent_form_templates")
    .select("id, title, version")
    .eq("studio_id", studioId)
    .eq("form_type", "photo_consent")
    .eq("is_live", true)
    .eq("status", "active")
    .order("created_at", { ascending: true });
  if (templatesError) {
    console.error(
      JSON.stringify({
        event: "portal_photo_consent_templates_failed",
        code: dbErrorCode(templatesError),
        timestamp: new Date().toISOString(),
      }),
    );
    return [];
  }
  const rows = (templates ?? []) as Array<{
    id: string;
    title: string | null;
    version: number;
  }>;
  if (rows.length === 0) return [];

  const { data: sigs, error: sigsError } = await admin
    .from("client_consent_signatures")
    .select(
      "id, template_id, template_title_snapshot, template_version, signature_name, signed_at, response, template_body_snapshot, response_label_snapshot, template_hash, created_at",
    )
    .eq("studio_id", studioId)
    .eq("client_id", clientId)
    .in(
      "template_id",
      rows.map((r) => r.id),
    )
    .order("signed_at", { ascending: false });
  if (sigsError) {
    console.error(
      JSON.stringify({
        event: "portal_photo_consent_signatures_failed",
        code: dbErrorCode(sigsError),
        timestamp: new Date().toISOString(),
      }),
    );
    return [];
  }

  const latestByTemplate = new Map<string, PractitionerSignatureSummary>();
  for (const row of sigs ?? []) {
    const r = row as PractitionerSignatureSummary;
    if (!latestByTemplate.has(r.template_id)) {
      latestByTemplate.set(r.template_id, r);
    }
  }

  return rows.map((t) => {
    const record = latestByTemplate.get(t.id) ?? null;
    return {
      templateId: t.id,
      state: consentRowState(
        { form_type: "photo_consent", version: t.version },
        record
          ? {
              template_version: record.template_version,
              response: record.response,
            }
          : undefined,
      ),
      templateTitle: t.title ?? "Photo consent",
      currentVersion: t.version,
      record,
    };
  });
}

export type CardAuthorizationCapability =
  | { ok: true; enabled: boolean }
  | { ok: false };

export async function getCardAuthorizationCapability(
  studioId: string,
): Promise<CardAuthorizationCapability> {
  try {
    const admin = createAdminClient();
    const { data, error } = await admin
      .from("consent_form_templates")
      .select("id")
      .eq("studio_id", studioId)
      .eq("form_type", "card_authorization")
      .eq("is_live", true)
      .eq("status", "active")
      .limit(1);
    if (error) {
      console.error(
        JSON.stringify({
          event: "card_authorization_capability_failed",
          code: dbErrorCode(error),
          timestamp: new Date().toISOString(),
        }),
      );
      return { ok: false };
    }
    return { ok: true, enabled: (data ?? []).length > 0 };
  } catch (thrown) {
    console.error(
      JSON.stringify({
        event: "card_authorization_capability_unavailable",
        errorClass: thrownErrorClass(thrown),
        timestamp: new Date().toISOString(),
      }),
    );
    return { ok: false };
  }
}
