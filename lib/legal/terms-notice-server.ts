import "server-only";
import { parseAdminEmails } from "@/lib/admin";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { localDateString, todayInTz } from "@/lib/booking/tz";
import type { Admin } from "@/lib/commercial/server";
import { getResendTransport } from "@/lib/email/client";
import { isE2eFakeResendEnabled, isHarnessRecipient } from "@/lib/email/e2e-fake-resend";
import { invitationRecipientAllowed, studioMessagePayload } from "@/lib/email/send-studio-invitation";
import { WELCOME_PRODUCTION_ORIGIN } from "@/lib/email/send-studio-welcome";
import { readNoticeDelivery, type DeliveryTally } from "@/lib/email/studio-notices";
import { buildTermsNoticeEmail } from "@/lib/email/templates/terms-notice";
import { dbErrorCode } from "@/lib/logging/error-class";
import type { MessageState } from "@/lib/commercial/agreement";
import { POLICY_PUBLISHED_ON } from "./policy-dates";
import { isAgain, planTermsNotice, termsNoticeStop, type EarlierNotice, type StudioFact, type TermsNoticePlan, type TermsNoticeRecipient, type TermsNoticeStop } from "./terms-notice";

const MOST = 1000;

const isLive = () => getRequiredAppOrigin() === WELCOME_PRODUCTION_ORIGIN;

export function currentTermsNoticeStop(): TermsNoticeStop | null {
  return termsNoticeStop({ env: process.env, live: isLive(), hasMail: getResendTransport() !== null, today: todayInTz("America/Toronto") });
}

type Row = { id: string; terms_version: string; terms_user_id: string; recipient: string; state: MessageState; error_code: string | null; provider_id: string | null; last_attempt_at: string | null };

// Constraint: null means it could not be read whole. Then nothing is shown as a list and nothing is sent.
export async function loadTermsNotice(admin: Admin): Promise<TermsNoticePlan | null> {
  try {
    const origin = getRequiredAppOrigin();
    const [studios, earlier] = await Promise.all([
      admin.rpc("terms_notice_studios"),
      admin.from("hone_studio_messages").select("id, terms_version, terms_user_id, recipient, state, error_code, provider_id, last_attempt_at").eq("kind", "terms_notice").limit(MOST),
    ]);
    if (studios.error || earlier.error) throw new Error(`db_error:${dbErrorCode(studios.error ?? earlier.error)}`);
    const rows = (earlier.data ?? []) as Row[];
    // Constraint: without 0668 the database lists owners only, so its answer is not the whole list.
    if (!Array.isArray(studios.data) || !studios.data.every((studio: Partial<StudioFact>) => Array.isArray(studio?.people)) || rows.length >= MOST) throw new Error("not_whole");
    const notices = rows.map((row): EarlierNotice => ({ id: row.id, version: row.terms_version, userId: row.terms_user_id, recipient: row.recipient, state: row.state, errorCode: row.error_code, providerId: row.provider_id, sentOn: row.last_attempt_at ? localDateString(new Date(row.last_attempt_at), "America/Toronto") : null }));
    return planTermsNotice(studios.data as StudioFact[], notices, {
      live: isLive(),
      staff: parseAdminEmails(process.env.ADMIN_EMAILS),
      allowed: (email) => invitationRecipientAllowed(origin, email, process.env.HONE_INVITE_TEST_RECIPIENTS) || (isE2eFakeResendEnabled() && isHarnessRecipient(email)),
    }, todayInTz("America/Toronto"), POLICY_PUBLISHED_ON);
  } catch (error) {
    console.error(JSON.stringify({ event: "terms_notice_read_failed", reason: error instanceof Error ? error.message.slice(0, 80) : "unknown", timestamp: new Date().toISOString() }));
    return null;
  }
}

export const termsNoticeMessage = (recipient: TermsNoticeRecipient, appliesFrom: string) => ({
  studio_id: recipient.studioId,
  user_id: recipient.userId,
  again: isAgain(recipient),
  payload: studioMessagePayload(recipient.email, buildTermsNoticeEmail({ firstName: recipient.firstName, appliesFrom, isOwner: recipient.isOwner })),
});

export async function readTermsNoticeDelivery(admin: Admin, plan: TermsNoticePlan): Promise<DeliveryTally> {
  const { data, error } = await admin.from("hone_studio_messages").select("id, provider_id").eq("kind", "terms_notice").eq("terms_version", plan.version).eq("state", "sent").limit(MOST);
  if (error) throw new Error(`db_error:${dbErrorCode(error)}`);
  return readNoticeDelivery(admin, (data ?? []) as Pick<Row, "id" | "provider_id">[]);
}
