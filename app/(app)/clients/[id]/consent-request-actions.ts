"use server";

import { getRequiredAppOrigin } from "@/lib/app-origin";
import {
  requestConsentSignatures,
  type ConsentRequestDeps,
  type ConsentRequestResult,
} from "@/lib/consent/consent-request-email";
import { consentRequestEmailEnabled } from "@/lib/consent/consent-request-gate";
import { sendEmailSafely } from "@/lib/email/send-appointment";
import { generateIntakeLinkUrl, stampIntakeLinkIssued } from "@/lib/intake/queries";
import { limitPractitionerClientEmail } from "@/lib/rate-limit/public";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";

export type AskToSignResult = { ok: true; message: string } | { ok: false; error: string };

const MESSAGES: Record<Exclude<ConsentRequestResult["outcome"], "sent">, string> = {
  not_enabled: "Asking clients to sign by email is not turned on.",
  not_permitted: "Only the studio owner can ask a client to sign.",
  client_not_found: "Client not found in your studio.",
  client_archived: "This client is archived.",
  no_email: "This client has no email on file. Add one to ask them to sign.",
  nothing_to_sign: "No live consent form needs this client's signature. Nothing was sent.",
  no_link:
    "Nothing was sent: this client has no open intake and the client portal is off, so the email would have nowhere to link.",
  not_signable:
    "Nothing was sent: none of these forms can be signed from the client's open intake or portal yet. A form the client signed on an older version can only be signed again in an intake.",
  rate_limited: "Too many emails sent to this client recently. Please try again later.",
  duplicate: "This client was already asked to sign these forms. Nothing was sent.",
  suppressed: "This client was already asked to sign these forms. Nothing was sent.",
  claim_failed: "Could not send the email. Please try again.",
  read_failed: "Couldn’t check this client’s consent forms. Nothing was sent. Please try again.",
  send_failed: "Could not send the email. Please try again.",
};

export async function askClientToSignAction(formData: FormData): Promise<AskToSignResult> {
  const clientId = String(formData.get("client_id") ?? "").trim();
  if (!clientId) return { ok: false, error: "Missing client." };
  if (!consentRequestEmailEnabled()) return { ok: false, error: MESSAGES.not_enabled };

  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner" || !practitioner.active) return { ok: false, error: MESSAGES.not_permitted };
  const actor = { role: practitioner.role, active: practitioner.active };
  const admin = createAdminClient();
  const appOrigin = getRequiredAppOrigin();
  const deps: ConsentRequestDeps = {
    enabled: true,
    admin: admin as unknown as ConsentRequestDeps["admin"],
    appOrigin,
    now: () => new Date(),
    intakeUrl: (intakeId) => generateIntakeLinkUrl(intakeId, appOrigin),
    stampIntake: (intakeId) => stampIntakeLinkIssued(admin, intakeId, { emailed: true }),
    rateLimit: () => limitPractitionerClientEmail({ action: "consent_request", practitionerId: practitioner.id, clientId }),
    send: sendEmailSafely,
  };
  const result = await requestConsentSignatures({ studioId: studio.id, clientId, actor }, deps);
  if (result.outcome === "sent") {
    const forms = result.formCount === 1 ? "1 form" : `${result.formCount} forms`;
    const where = result.link === "intake" ? "their open intake" : "their client portal";
    const rest = result.leftOut === 0
      ? ""
      : ` ${result.leftOut === 1 ? "1 other form" : `${result.leftOut} other forms`} can't be signed from that link yet, so the email leaves ${result.leftOut === 1 ? "it" : "them"} out.`;
    return { ok: true, message: `Email sent with a link to ${where} (${forms} to sign).${rest}` };
  }
  return { ok: false, error: MESSAGES[result.outcome] };
}
