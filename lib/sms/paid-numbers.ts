import type { SupabaseClient } from "@supabase/supabase-js";
import { readOwnNumberPlan, type OwnNumberPlan } from "./own-number-plan";
import { campaignStatusForSender, isTollFreeNumber, verificationForSender } from "./sender-status";

// Constraint: Twilio's price for a US toll-free number, 26 December 2026; its invoice decides.
export const TOLL_FREE_MONTH_USD = 2.15;
const AT_ONCE = 10;

export type NumberStanding =
  | "approved"
  | "waiting"
  | "request_not_sent"
  | "changes_needed"
  | "refused"
  | "suspended"
  | "being_given_back"
  | "setup_unfinished"
  | "no_record"
  | "studio_deleted"
  | "unreadable";

export type PaidNumber = {
  account: string;
  studioId: string | null;
  phone: string | null;
  boughtAt: string | null;
  monthUsd: number | null;
  standing: NumberStanding;
  plan: OwnNumberPlan;
  billedThisMonthUsd: number | null;
};

type Account = { studio_id: string | null; reference: string; account_state: string; numbers_usd: number | string | null };
type Sender = { status?: unknown; phone_number?: unknown; provisioned_at?: unknown };

const BY_VERIFICATION: Record<string, NumberStanding> = {
  not_filed: "request_not_sent", pending: "waiting", requires_information: "changes_needed", approved: "approved", rejected: "refused", suspended: "suspended",
};
const BY_CAMPAIGN: Record<string, NumberStanding> = { verified: "approved", pending: "waiting", in_progress: "waiting", failed: "refused", suspended: "suspended", none: "request_not_sent" };
const UNFINISHED: ReadonlySet<unknown> = new Set(["provisioning", "error"]);

function standingOf(state: unknown, status: unknown, phone: string | null): NumberStanding {
  if (status === "suspended") return "suspended";
  if (status === "releasing") return "being_given_back";
  if (!phone || UNFINISHED.has(status)) return "setup_unfinished";
  const answer = isTollFreeNumber(phone) ? BY_VERIFICATION[verificationForSender(state, phone)?.status ?? ""] : BY_CAMPAIGN[campaignStatusForSender(state, phone) ?? ""];
  return answer ?? "unreadable";
}

// Constraint: null is an account without a number; whatever could not be read stays in the list and says so.
async function numberOf(admin: SupabaseClient, account: Account): Promise<PaidNumber | null> {
  const billed = account.numbers_usd === null ? null : Number(account.numbers_usd);
  const known = { account: account.reference, studioId: account.studio_id, phone: null, boughtAt: null, monthUsd: null, billedThisMonthUsd: billed };
  if (account.studio_id === null) return { ...known, standing: "studio_deleted", plan: "no_plan" };
  const [read, plan] = await Promise.all([
    admin.rpc("get_live_studio_sms_sender_registration_state", { p_studio_id: account.studio_id }),
    readOwnNumberPlan(admin, account.studio_id),
  ]);
  const senders = (read.data as { senders?: unknown } | null)?.senders;
  if (read.error || !Array.isArray(senders) || senders.length > 1) return { ...known, standing: "unreadable", plan };
  const [sender] = senders as Sender[];
  const phone = typeof sender?.phone_number === "string" ? sender.phone_number : null;
  // Constraint: a purchase Twilio reported late may have no record at Hone; its bill still shows it.
  if (!sender || (!phone && !UNFINISHED.has(sender.status))) return (billed ?? 0) > 0 ? { ...known, standing: "no_record", plan } : null;
  return {
    ...known,
    phone,
    boughtAt: typeof sender.provisioned_at === "string" ? sender.provisioned_at : null,
    monthUsd: isTollFreeNumber(phone) ? TOLL_FREE_MONTH_USD : null,
    standing: standingOf(read.data, sender.status, phone),
    plan,
  };
}

// Constraint: an account exists before its first purchase, so a number is listed from the minute it is bought.
export async function readPaidNumbers(admin: SupabaseClient): Promise<PaidNumber[] | null> {
  try {
    const { data, error } = await admin.rpc("texting_cost_overview");
    if (error || !Array.isArray(data)) return null;
    // Constraint: Hone lets an account be closed only after its number was given back.
    const accounts = (data as Account[]).filter((account) => account.account_state !== "closed");
    const numbers: (PaidNumber | null)[] = [];
    for (let i = 0; i < accounts.length; i += AT_ONCE) numbers.push(...(await Promise.all(accounts.slice(i, i + AT_ONCE).map((account) => numberOf(admin, account)))));
    return numbers.filter((number) => number !== null);
  } catch {
    return null;
  }
}

// Constraint: a deleted studio's account never closes by itself, so only what Twilio billed counts there.
export const costsWithoutPlan = (number: PaidNumber): boolean =>
  number.standing === "studio_deleted" ? (number.billedThisMonthUsd ?? 0) > 0 : number.plan === "no_plan";
