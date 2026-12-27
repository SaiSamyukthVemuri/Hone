import "server-only";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import type { Admin } from "@/lib/commercial/server";
import { resend } from "@/lib/email/client";
import type { MinimalEmailTransport } from "@/lib/email/e2e-fake-resend";
import { deliverStudioMessage, studioMailDeps, type InvitationMailResult } from "@/lib/email/send-studio-invitation";
import { WELCOME_PRODUCTION_ORIGIN } from "@/lib/email/send-studio-welcome";
import { wrongPlace } from "@/lib/legal/terms-notice";

const PAUSE_MS = 600;
const BUDGET_MS = 40_000;

export const currentWrongPlace = () => wrongPlace(process.env, getRequiredAppOrigin() === WELCOME_PRODUCTION_ORIGIN);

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

export async function sendQueuedNotices(admin: Admin, ids: readonly string[], { pauseMs = PAUSE_MS, budgetMs = BUDGET_MS } = {}): Promise<SendTally> {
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
export async function readNoticeDelivery(admin: Admin, sent: { id: string; provider_id: string | null }[], { read = readFromProvider, pauseMs = PAUSE_MS, budgetMs = BUDGET_MS } = {}): Promise<DeliveryTally> {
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
