import "server-only";
import { parseAdminEmails } from "@/lib/admin";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { todayInTz } from "@/lib/booking/tz";
import type { Admin } from "@/lib/commercial/server";
import { getResendTransport, resend } from "@/lib/email/client";
import { isE2eFakeResendEnabled, isHarnessRecipient, type MinimalEmailTransport } from "@/lib/email/e2e-fake-resend";
import { deliverStudioMessage, invitationRecipientAllowed, studioMailDeps, studioMessagePayload, type InvitationMailResult } from "@/lib/email/send-studio-invitation";
import { WELCOME_PRODUCTION_ORIGIN } from "@/lib/email/send-studio-welcome";
import { buildTermsNoticeEmail } from "@/lib/email/templates/terms-notice";
import { dbErrorCode } from "@/lib/logging/error-class";
import type { MessageState } from "@/lib/commercial/agreement";
import { POLICY_PUBLISHED_ON } from "./policy-dates";
import { isAgain, planTermsNotice, termsNoticeStop, wrongPlace, type EarlierNotice, type StudioFact, type TermsNoticePlan, type TermsNoticeRecipient, type TermsNoticeStop } from "./terms-notice";

const MOST = 1000;
const PAUSE_MS = 600;
const BUDGET_MS = 40_000;

const isLive = () => getRequiredAppOrigin() === WELCOME_PRODUCTION_ORIGIN;
export const currentWrongPlace = () => wrongPlace(process.env, isLive());

export function currentTermsNoticeStop(): TermsNoticeStop | null {
  return termsNoticeStop({ env: process.env, live: isLive(), hasMail: getResendTransport() !== null, today: todayInTz("America/Toronto") });
}

type Row = { id: string; terms_version: string; terms_user_id: string; recipient: string; state: MessageState; error_code: string | null; provider_id: string | null };

// Constraint: null means it could not be read whole. Then nothing is shown as a list and nothing is sent.
export async function loadTermsNotice(admin: Admin): Promise<TermsNoticePlan | null> {
  try {
    const origin = getRequiredAppOrigin();
    const [studios, earlier] = await Promise.all([
      admin.rpc("terms_notice_studios"),
      admin.from("hone_studio_messages").select("id, terms_version, terms_user_id, recipient, state, error_code, provider_id").eq("kind", "terms_notice").limit(MOST),
    ]);
    if (studios.error || earlier.error) throw new Error(`db_error:${dbErrorCode(studios.error ?? earlier.error)}`);
    const rows = (earlier.data ?? []) as Row[];
    if (!Array.isArray(studios.data) || rows.length >= MOST) throw new Error("not_whole");
    const notices = rows.map((row): EarlierNotice => ({ id: row.id, version: row.terms_version, userId: row.terms_user_id, recipient: row.recipient, state: row.state, errorCode: row.error_code, providerId: row.provider_id }));
    return planTermsNotice(studios.data as StudioFact[], notices, {
      live: isLive(),
      staff: parseAdminEmails(process.env.ADMIN_EMAILS),
      allowed: (email) => invitationRecipientAllowed(origin, email, process.env.HONE_INVITE_TEST_RECIPIENTS) || (isE2eFakeResendEnabled() && isHarnessRecipient(email)),
    }, POLICY_PUBLISHED_ON);
  } catch (error) {
    console.error(JSON.stringify({ event: "terms_notice_read_failed", reason: error instanceof Error ? error.message.slice(0, 80) : "unknown", timestamp: new Date().toISOString() }));
    return null;
  }
}

export const termsNoticeMessage = (recipient: TermsNoticeRecipient, appliesFrom: string) => ({
  studio_id: recipient.studioId,
  user_id: recipient.userId,
  again: isAgain(recipient),
  payload: studioMessagePayload(recipient.email, buildTermsNoticeEmail({ firstName: recipient.firstName, appliesFrom })),
});

// Constraint: a server error of the provider is no clear answer. It counts as unknown, so it is never sent again.
export function strictTransport(transport: MinimalEmailTransport | null): MinimalEmailTransport | null {
  return transport && {
    emails: {
      send: async (message, options) => {
        const answer = await transport.emails.send(message, options);
        const { error } = answer;
        return error && !(error.statusCode && error.statusCode >= 400 && error.statusCode < 500) ? { data: null, error: { name: "application_error", statusCode: error.statusCode ?? undefined, message: "" } } : answer;
      },
    },
  };
}

export type SendTally = Record<"sent" | "failed" | "uncertain" | "pending" | "untouched", number>;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function sendQueuedTermsNotices(admin: Admin, ids: readonly string[], { pauseMs = PAUSE_MS, budgetMs = BUDGET_MS } = {}): Promise<SendTally> {
  const mail = studioMailDeps(admin, getRequiredAppOrigin());
  const deps = { ...mail, transport: strictTransport(mail.transport) };
  const tally: SendTally = { sent: 0, failed: 0, uncertain: 0, pending: 0, untouched: 0 };
  const until = Date.now() + budgetMs;
  for (const [index, id] of ids.entries()) {
    if (Date.now() >= until) {
      tally.untouched += ids.length - index;
      break;
    }
    if (index > 0) await pause(pauseMs);
    const result: InvitationMailResult = await deliverStudioMessage(id, deps);
    tally[result === "none" || result === "unavailable" ? "untouched" : result]++;
  }
  return tally;
}

const BOUNCED: ReadonlySet<string> = new Set(["bounced", "failed", "suppressed"]);
const ARRIVED: ReadonlySet<string> = new Set(["delivered", "opened", "clicked", "complained"]);
type ReadEvent = (providerId: string) => Promise<string | null>;
const readFromProvider: ReadEvent = async (providerId) => {
  const { data, error } = (await resend?.emails.get(providerId)) ?? { data: null, error: true };
  return error ? null : (data?.last_event ?? null);
};

export type DeliveryTally = Record<"delivered" | "bounced" | "waiting" | "unread", number>;
export async function readTermsNoticeDelivery(admin: Admin, plan: TermsNoticePlan, { read = readFromProvider, pauseMs = PAUSE_MS, budgetMs = BUDGET_MS } = {}): Promise<DeliveryTally> {
  const { data, error: unread } = await admin.from("hone_studio_messages").select("id, provider_id").eq("kind", "terms_notice").eq("terms_version", plan.version).eq("state", "sent").limit(MOST);
  if (unread) throw new Error(`db_error:${dbErrorCode(unread)}`);
  const sent = (data ?? []) as Pick<Row, "id" | "provider_id">[];
  const tally: DeliveryTally = { delivered: 0, bounced: 0, waiting: 0, unread: 0 };
  const until = Date.now() + budgetMs;
  for (const [index, row] of sent.entries()) {
    if (Date.now() >= until) {
      tally.unread += sent.length - index;
      break;
    }
    if (index > 0) await pause(pauseMs);
    const event = row.provider_id ? await read(row.provider_id).catch(() => null) : null;
    const state = event === null ? null : BOUNCED.has(event) ? "bounced" : ARRIVED.has(event) ? "delivered" : null;
    if (!state) {
      tally[event === null ? "unread" : "waiting"]++;
      continue;
    }
    const { data: saved, error } = await admin.rpc("record_terms_notice_delivery", { p_message: row.id, p_provider_id: row.provider_id, p_state: state, p_code: state === "bounced" ? event : null });
    tally[!error && saved === true ? state : "unread"]++;
  }
  return tally;
}
