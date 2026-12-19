import "server-only";
import { questionnaireForRow, QUESTIONNAIRE_UNAVAILABLE } from "@/lib/intake/questionnaire";
import { intakeRevision } from "@/lib/intake/revision";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { verifyIntakeToken } from "@/lib/intake/tokens";
import { getIntakeConsentFormsForRender, type IntakeConsentScope } from "@/lib/intake/consent-gate";
import type { RenderedConsentForm } from "@/app/intake/[token]/IntakeConsentForms";
import { dbErrorCode } from "@/lib/logging/error-class";
import { resolveStudioSmsName } from "@/lib/sms/studio-display-name";

export type IntakeLoadResult =
  | {
      ok: true;
      token: string;
      studioName: string;
      studioDisplayName: string;
      initialStep: number;
      initialResponses: Record<string, unknown>;
      initialRevision: string | null;
      questionnaireSnapshot: unknown;
      alreadySubmitted: boolean;
      consentForms: RenderedConsentForm[];
    }
  | { ok: false; error: string };

export async function loadIntakeForToken(token: string, scope: IntakeConsentScope = "intake"): Promise<IntakeLoadResult> {
  const v = verifyIntakeToken(token);
  if (!v.ok) {
    return {
      ok: false,
      error:
        v.error === "expired"
          ? "This intake link has expired. Contact the studio for a new one."
          : "This intake link is no longer valid.",
    };
  }
  const admin = createAdminClient();

  const { data: header, error: headerErr } = await admin
    .from("client_intake_forms")
    .select("id, status, current_step, studio_id, client_id, studio:studios(name)")
    .eq("id", v.intake_id)
    .is("deleted_at", null)
    .maybeSingle();
  if (headerErr) {
    console.error(
      JSON.stringify({
        event: "intake_load_header_error",
        code: dbErrorCode(headerErr),
        timestamp: new Date().toISOString(),
      }),
    );
    return { ok: false, error: "This intake link is no longer valid." };
  }
  if (!header) return { ok: false, error: "This intake link is no longer valid." };

  type JoinedHeader = {
    id: string;
    status: string;
    current_step: number;
    studio_id: string;
    client_id: string;
    studio: { name: string } | { name: string }[] | null;
  };
  const headerRow = header as unknown as JoinedHeader;
  const studio = Array.isArray(headerRow.studio) ? headerRow.studio[0] : headerRow.studio;

  const alreadySubmitted =
    headerRow.status === "submitted" || headerRow.status === "reviewed";

  let initialResponses: Record<string, unknown> = {};
  let initialRevision: string | null = null;
  let questionnaireSnapshot: unknown = null;
  let initialStep = headerRow.current_step;
  if (!alreadySubmitted) {
    const { data: row, error: respErr } = await admin
      .from("client_intake_forms")
      .select("responses, revision, current_step, questionnaire_snapshot")
      .eq("status", "in_progress")
      .eq("id", v.intake_id)
      .is("deleted_at", null)
      .maybeSingle();
    if (respErr) {
      console.error(
        JSON.stringify({
          event: "intake_load_responses_error",
          code: dbErrorCode(respErr),
          timestamp: new Date().toISOString(),
        }),
      );
      return { ok: false, error: "This intake link is no longer valid." };
    }
    if (!row || intakeRevision(row.revision) === null) return { ok: false, error: "This intake could not be loaded. Please contact the studio." };
    if (questionnaireForRow(row.questionnaire_snapshot).kind === "invalid") return { ok: false, error: QUESTIONNAIRE_UNAVAILABLE };
    questionnaireSnapshot = row.questionnaire_snapshot;
    initialRevision = intakeRevision(row.revision);
    initialStep = row.current_step;
    initialResponses = (row?.responses as Record<string, unknown> | null) ?? {};
  }

  const consentForms: RenderedConsentForm[] = alreadySubmitted
    ? []
    : await getIntakeConsentFormsForRender(
        headerRow.studio_id,
        headerRow.client_id,
        scope,
      );

  return {
    ok: true,
    token,
    studioName: studio?.name ?? "your studio",
    studioDisplayName: await resolveStudioSmsName(admin, { id: headerRow.studio_id, name: studio?.name ?? null }),
    initialStep,
    initialResponses,
    initialRevision,
    questionnaireSnapshot,
    alreadySubmitted,
    consentForms,
  };
}
