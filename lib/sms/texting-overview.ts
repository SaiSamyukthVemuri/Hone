import { formatSmsSenderNumber } from "./sender-display";
import type { SenderApproval, SenderStatus } from "./sender-status";
import { ownNumberPath } from "./own-number-countries";
import { isTollFreeNumber } from "./sender-status";
import type { SharedTextingState } from "./shared-texting";
import type { TextingLimit } from "./texting-limit";

export const TEXTING_HREF = "/settings/integrations/text-messaging";

export type TextingRoute =
  | { kind: "own"; phone: string }
  | { kind: "shared"; phone: string }
  | { kind: "none" }
  | { kind: "no_plan" }
  | { kind: "unreadable" };

export type TextingDelivery = "live" | "held_on_this_site" | "not_connected";

export type TextingFacts = {
  country: "CA" | "US" | "missing" | "read_failed";
  sender: { status: SenderStatus; phoneNumber: string | null } | null | "unreadable";
  approval: SenderApproval;
  carrierReason: string | null;
  shared: SharedTextingState;
  route: TextingRoute;
  pause: "paused" | "not_paused" | "unknown";
  limit: TextingLimit | null;
  delivery: TextingDelivery;
  switches: TextSwitchRow;
};

type TextSwitchRow = { [K in "send_confirmation_sms" | "send_24h_sms_reminders" | "send_2h_sms_reminders" | "send_waitlist_invitation_sms"]?: boolean | null };

export type TextNumber = { kind: "own" | "shared"; phone: string };

export type TextingUnreadyState =
  | "not_set_up"
  | "setting_up"
  | "setup_stopped"
  | "details_needed"
  | "waiting_for_approval"
  | "changes_needed"
  | "can_turn_on"
  | "needs_plan"
  | "suspended"
  | "paused"
  | "unavailable";

type Standing =
  | { state: "active"; delivers: true; sendingFrom: TextNumber }
  | { state: "messages_off"; delivers: false; sendingFrom: TextNumber }
  | { state: "not_live_yet"; delivers: false; sendingFrom: TextNumber | null }
  | { state: TextingUnreadyState; delivers: false; sendingFrom: null };

export type TextingState = Standing["state"];

type OwnSender = { status: SenderStatus; phoneNumber: string | null };

const NOT_STARTED: ReadonlySet<SenderStatus> = new Set(["off", "selecting", "releasing", "released"]);

export function displayTextNumber(phone: string): string {
  return formatSmsSenderNumber(phone) ?? phone;
}

export function startedSender(facts: TextingFacts): OwnSender | null {
  const { sender } = facts;
  return sender === null || sender === "unreadable" || NOT_STARTED.has(sender.status) ? null : sender;
}

// Constraint: the resolver's answer counts only when the record behind it agrees; a mismatch is never "on".
function confirmedNumber(facts: TextingFacts): TextNumber | null | "mismatch" {
  const { route } = facts;
  if (route.kind === "none" || route.kind === "no_plan") return null;
  if (route.kind === "own") {
    const sender = startedSender(facts);
    const agrees = sender?.status === "active" && sender.phoneNumber === route.phone && facts.approval === "approved";
    return agrees ? { kind: "own", phone: route.phone } : "mismatch";
  }
  if (route.kind === "shared") {
    return facts.shared === "on" && facts.country === "CA" ? { kind: "shared", phone: route.phone } : "mismatch";
  }
  return "mismatch";
}

const unready = (state: TextingUnreadyState): Standing => ({ state, delivers: false, sendingFrom: null });
const APPROVED_NOT_SENDING: Standing = { state: "not_live_yet", delivers: false, sendingFrom: null };

function ownStanding(facts: TextingFacts, sender: OwnSender): Standing {
  switch (sender.status) {
    case "suspended":
      return unready("suspended");
    case "error":
      return unready("setup_stopped");
    case "awaiting_verification":
    case "active":
      break;
    default:
      return unready("setting_up");
  }
  switch (facts.approval) {
    case "approved":
      return facts.route.kind === "no_plan" ? unready("needs_plan") : APPROVED_NOT_SENDING;
    case "not_filed":
      return unready("details_needed");
    case "pending":
      return unready("waiting_for_approval");
    case "needs_changes":
    case "rejected":
      return unready("changes_needed");
    case "suspended":
      return unready("suspended");
    case "paused":
    case "unknown":
      return unready("unavailable");
  }
}

export function ownNumberState(facts: TextingFacts): TextingState | null {
  const own = startedSender(facts);
  return own ? ownStanding(facts, own).state : null;
}

function sharedStanding({ shared }: TextingFacts): Standing {
  switch (shared) {
    case "not_available":
    case "not_open":
    case "not_canadian":
    case "own_number":
    case "studio_closed":
      return unready("not_set_up");
    case "off":
      return unready("can_turn_on");
    case "no_plan":
      return unready("needs_plan");
    case "paused":
      return unready("paused");
    case "on":
      return APPROVED_NOT_SENDING;
    case "unreadable":
      return unready("unavailable");
  }
}

export function anyTextOn(switches: TextingFacts["switches"]): boolean {
  return [switches.send_confirmation_sms, switches.send_24h_sms_reminders, switches.send_2h_sms_reminders, switches.send_waitlist_invitation_sms].includes(true);
}

function readyStanding(facts: TextingFacts, sendingFrom: TextNumber): Standing {
  if (!anyTextOn(facts.switches)) return { state: "messages_off", delivers: false, sendingFrom };
  switch (facts.delivery) {
    case "live":
      return { state: "active", delivers: true, sendingFrom };
    case "held_on_this_site":
    case "not_connected":
      return { state: "not_live_yet", delivers: false, sendingFrom };
  }
}

// Constraint: every step of a toll-free set-up refuses Canada, so one begun there earlier can only be left behind.
export const leftOver = (facts: TextingFacts, own: OwnSender): boolean =>
  facts.country === "CA" && own.status !== "suspended" && facts.approval !== "approved" && isTollFreeNumber(own.phoneNumber) && ownNumberPath("CA") !== "toll_free";

export function textingOverview(facts: TextingFacts): Standing {
  if (facts.pause === "paused") return unready("paused");
  if (facts.sender === "unreadable" || facts.pause === "unknown") return unready("unavailable");
  const from = confirmedNumber(facts);
  if (from === "mismatch") return unready("unavailable");
  if (from) return readyStanding(facts, from);
  const own = startedSender(facts);
  return own && !leftOver(facts, own) ? ownStanding(facts, own) : sharedStanding(facts);
}
