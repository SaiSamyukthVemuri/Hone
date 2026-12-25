import { PLANS, parsePlanKey, type PlanKey } from "@/lib/subscriptions/plans";
import type { StatusTone } from "@/components/ui/status-pill";
import { ARRANGEMENT_KEYS, isPaid, type Arrangement, type Offer } from "./offer";
import type { EndingState } from "./access-ending";
import { longDate, readStatement, type Statement } from "./statement";

export type AgreementState = "draft" | "sent" | "accepted" | "superseded" | "ended";
export type Agreement = Offer & {
  id: string;
  version: number;
  state: AgreementState;
  freeEndsAt: string | null;
  graceDays: number;
  statement: Statement;
  basis: "owner_accepted" | "improved_by_hone" | null;
  sentAt: string | null;
  acceptedAt: string | null;
  acceptedEmail: string | null;
  termsVersion: string | null;
  privacyVersion: string | null;
  reason: string | null;
  createdAt: string;
  createdByEmail: string;
};

export type MessageState = "pending" | "sending" | "sent" | "delivered" | "failed" | "bounced" | "uncertain";
export type StudioMessage = {
  id: string;
  recipient: string;
  state: MessageState;
  errorCode: string | null;
  attempts: number;
  lastAttemptAt: string | null;
  settledAt: string | null;
  createdAt: string;
};

export const AGREEMENT_COLUMNS =
  "id, studio_id, version, state, plan, practitioner_limit, receptionist_limit, arrangement, offer_months, free_through, free_ends_at, grace_days, statement, basis, sent_at, accepted_at, accepted_email, terms_version, privacy_version, reason, created_at, created_by_email";
export const MESSAGE_COLUMNS = "id, studio_id, recipient, state, error_code, attempts, last_attempt_at, settled_at, created_at";

type Row = Record<string, unknown>;
const text = (value: unknown) => (typeof value === "string" ? value : null);

export function agreementFromRow(row: Row): Agreement | null {
  const plan = parsePlanKey(row.plan);
  const arrangement = ARRANGEMENT_KEYS.find((key) => key === row.arrangement) as Arrangement | undefined;
  const statement = readStatement(row.statement);
  if (!plan || !arrangement || !statement || typeof row.id !== "string") return null;
  return {
    id: row.id, version: Number(row.version), state: row.state as AgreementState, plan, arrangement, statement,
    practitioners: Number(row.practitioner_limit), receptionists: Number(row.receptionist_limit), freeThrough: text(row.free_through), months: row.offer_months === 1 || row.offer_months === 3 ? row.offer_months : null,
    freeEndsAt: text(row.free_ends_at), graceDays: Number(row.grace_days), basis: row.basis as Agreement["basis"], sentAt: text(row.sent_at),
    acceptedAt: text(row.accepted_at), acceptedEmail: text(row.accepted_email), termsVersion: text(row.terms_version),
    privacyVersion: text(row.privacy_version), reason: text(row.reason), createdAt: String(row.created_at), createdByEmail: String(row.created_by_email),
  };
}

export const messageFromRow = (row: Row): StudioMessage => ({
  id: String(row.id), recipient: String(row.recipient), state: row.state as MessageState,
  errorCode: text(row.error_code), attempts: Number(row.attempts), lastAttemptAt: text(row.last_attempt_at), settledAt: text(row.settled_at), createdAt: String(row.created_at),
});

type Label = { label: string; tone: StatusTone; detail: string | null };

const FAILED: Record<string, string> = {
  withdrawn: "It was withdrawn before this email went out.",
  no_longer_valid: "It was too late to give the owner 90 days.",
  replaced: "The offer was changed before this email went out.",
  recipient_not_allowed: "This site only sends to approved test addresses.",
  not_configured: "Email is not set up on this site.",
};
export function messageLabel(message: Pick<StudioMessage, "state" | "errorCode">): Label {
  switch (message.state) {
    case "pending": return { label: "Waiting to be sent", tone: "info", detail: "It goes out within five minutes." };
    case "sending": return { label: "Sending", tone: "info", detail: null };
    case "sent": return { label: "Sent", tone: "success", detail: "The email provider accepted it. Delivery is not confirmed." };
    case "delivered": return { label: "Delivered", tone: "success", detail: null };
    case "bounced": return { label: "Bounced", tone: "danger", detail: "The address did not accept the email. Check it with the owner." };
    case "uncertain": return { label: "Delivery uncertain", tone: "warning", detail: "The email provider did not answer. It may have arrived. Hone does not send it again by itself." };
    case "failed": return { label: "Not sent", tone: "danger", detail: FAILED[message.errorCode ?? ""] ?? "The email provider refused it. Check the address and send it again." };
  }
}

export type StudioClass = Label & { plan?: PlanKey; dollar?: boolean; key: "paid" | "canceled" | "ending" | Arrangement | "offer" | "none" | "unreadable" };
type Ending = { lastDay: string; state: EndingState } | null;

export type Canceled = { plan: PlanKey; at: string } | null;

function dollarRuns(a: { plan: PlanKey; arrangement: Arrangement; months?: number | null; acceptedAt?: string | null } | null, paying: PlanKey): boolean {
  if (a?.arrangement !== "one_dollar" || a.plan !== paying) return false;
  if (!a.months) return true;
  const ends = new Date(a.acceptedAt ?? 0);
  ends.setUTCMonth(ends.getUTCMonth() + a.months);
  return Date.now() < ends.getTime();
}

// Constraint: a failed read is never shown as no subscription.
export function studioClass(input: { paidPlan: PlanKey | null; canceled?: Canceled; inForce: (Pick<Agreement, "plan" | "arrangement" | "freeThrough"> & Partial<Pick<Agreement, "months" | "acceptedAt">>) | null; open: { state: AgreementState } | null; ending?: Ending } | null): StudioClass {
  if (!input) return { key: "unreadable", label: "Could not read", tone: "warning", detail: null };
  if (input.paidPlan) {
    const dollar = dollarRuns(input.inForce, input.paidPlan);
    return { key: "paid", plan: input.paidPlan, label: `${PLANS[input.paidPlan].label}, ${dollar ? "$1 per month" : "paid"}`, tone: "success", detail: null, ...(dollar ? { dollar } : {}) };
  }
  if (input.canceled) return { key: "canceled", label: `${PLANS[input.canceled.plan].label}, canceled`, tone: "warning", detail: null };
  if (input.ending?.state === "announced") return { key: "ending", label: `Complimentary through ${longDate(input.ending.lastDay)}`, tone: "info", detail: null };
  if (input.ending?.state === "ended") return { key: "ending", label: "Complimentary access ended", tone: "neutral", detail: null };
  if (input.inForce) {
    const { plan, arrangement, freeThrough } = input.inForce;
    const name = PLANS[plan].label;
    if (arrangement === "free_until" && freeThrough) return { key: arrangement, plan, label: `${name}, free through ${longDate(freeThrough)}`, tone: "info", detail: null };
    if (isPaid(arrangement)) return { key: arrangement, plan, label: `${name}, waiting for payment`, tone: "warning", detail: null };
    const label = { complimentary: "complimentary", grandfathered: "grandfathered", internal: "internal", free_until: "free" }[arrangement];
    return { key: arrangement, plan, label: `${name}, ${label}`, tone: "neutral", detail: null };
  }
  if (input.open) return { key: "offer", label: input.open.state === "sent" ? "Waiting for the owner" : "Not sent yet", tone: "info", detail: null };
  return { key: "none", label: "Existing studio, no subscription", tone: "neutral", detail: null };
}
