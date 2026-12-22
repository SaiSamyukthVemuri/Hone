import { channelMode, type ModeNotification, type ModeRow } from "@/lib/messages/channel-mode";
import { WAITLIST_PATH } from "@/lib/waitlist/paths";
import { formatSmsSenderNumber } from "./sender-display";
import type { SenderApproval, SenderStatus } from "./sender-status";
import type { SharedNumberState } from "./shared-number-setup";

export const TEXT_NUMBER_HREF = "/settings/integrations/text-messaging";
export const TEXT_MESSAGES_HREF = "/settings/studio/text-messages";
const CLIENT_MESSAGES_HREF = "/settings/messages";
const COUNTRY_HREF = "/settings/payments/country";

export type TextingRoute =
  | { kind: "own"; phone: string }
  | { kind: "shared"; phone: string }
  | { kind: "none" }
  | { kind: "unreadable" };

export type TextingDelivery = "live" | "practice" | "held_on_this_site" | "not_connected";

export type TextingFacts = {
  country: "CA" | "US" | "missing" | "read_failed";
  sender: { status: SenderStatus; phoneNumber: string | null } | null | "unreadable";
  approval: SenderApproval;
  registrationForm: boolean;
  shared: SharedNumberState;
  route: TextingRoute;
  pause: "paused" | "not_paused" | "unknown";
  delivery: TextingDelivery;
  switches: ModeRow & { send_waitlist_invitation_sms?: boolean | null; send_intake_reminders?: boolean | null };
};

export type TextNumber = { kind: "own" | "shared"; phone: string };
export type TextingLink = { href: string; label: string };
export type TextingStep = { who: "you" | "hone" | "carrier"; text: string; link: TextingLink | null };
export type TextMessageId = ModeNotification | "waitlist";
export type TextMessageLine = {
  id: TextMessageId;
  label: string;
  when: string;
  textOn: boolean;
  email: string;
  manage: TextingLink | null;
};
export type TextingApproval = { label: string; confirmed: boolean };

export type TextingUnreadyState =
  | "not_set_up"
  | "setting_up"
  | "setup_stopped"
  | "details_needed"
  | "waiting_for_approval"
  | "changes_needed"
  | "declined"
  | "suspended"
  | "paused"
  | "unavailable";

type Standing =
  | { state: "active"; delivers: true; sendingFrom: TextNumber }
  | { state: "practice" | "messages_off"; delivers: false; sendingFrom: TextNumber }
  | { state: "not_live_yet"; delivers: false; sendingFrom: TextNumber | null }
  | { state: TextingUnreadyState; delivers: false; sendingFrom: null };

export type TextingState = Standing["state"];

export type TextingOverview = Standing & {
  headline: string;
  summary: string;
  number: { kind: "own" | "shared" | "none"; phone: string | null };
  approval: TextingApproval;
  steps: TextingStep[];
  messages: TextMessageLine[];
};

type Verdict = { standing: Standing; headline: string; summary: string; steps: TextingStep[] };
type OwnSender = { status: SenderStatus; phoneNumber: string | null };

const HEADLINE: Record<TextingState, string> = {
  active: "Texting is on",
  practice: "Ready on this test site",
  messages_off: "Your number is ready, but every text is off",
  not_live_yet: "Approved, but not sending yet",
  not_set_up: "Texting is not set up",
  setting_up: "Your number is being set up",
  setup_stopped: "Setup did not finish",
  details_needed: "Your business details are needed",
  waiting_for_approval: "Waiting for approval",
  changes_needed: "Your registration needs changes",
  declined: "The shared number was not approved",
  suspended: "Your number is suspended",
  paused: "Hone has paused your texts",
  unavailable: "Texting status could not be checked",
};

const NO_TEXTS = "No texts go to clients until this is done.";
const OPEN_NUMBER: TextingLink = { href: TEXT_NUMBER_HREF, label: "Open your number" };
const CHOOSE_NUMBER: TextingLink = { href: TEXT_NUMBER_HREF, label: "Choose a number" };
const CHOOSE_MESSAGES: TextingLink = { href: TEXT_MESSAGES_HREF, label: "Choose what gets sent" };

const NOT_STARTED: ReadonlySet<SenderStatus> = new Set(["off", "selecting", "releasing", "released"]);

const you = (text: string, link: TextingLink | null = null): TextingStep => ({ who: "you", text, link });
const hone = (text: string): TextingStep => ({ who: "hone", text, link: null });
const carrier = (text: string): TextingStep => ({ who: "carrier", text, link: null });

export function displayTextNumber(phone: string): string {
  return formatSmsSenderNumber(phone) ?? phone;
}

function startedSender(facts: TextingFacts): OwnSender | null {
  const { sender } = facts;
  return sender === null || sender === "unreadable" || NOT_STARTED.has(sender.status) ? null : sender;
}

// Constraint: the resolver's answer counts only when the record behind it agrees; a mismatch is never "on".
function confirmedNumber(facts: TextingFacts): TextNumber | null | "mismatch" {
  const { route } = facts;
  if (route.kind === "none") return null;
  if (route.kind === "own") {
    const sender = startedSender(facts);
    const agrees = sender?.status === "active" && sender.phoneNumber === route.phone && facts.approval === "approved";
    return agrees ? { kind: "own", phone: route.phone } : "mismatch";
  }
  if (route.kind === "shared") {
    return facts.shared.kind === "approved" && facts.country === "CA" ? { kind: "shared", phone: route.phone } : "mismatch";
  }
  return "mismatch";
}

function unready(state: TextingUnreadyState, summary: string, steps: TextingStep[]): Verdict {
  return { standing: { state, delivers: false, sendingFrom: null }, headline: HEADLINE[state], summary, steps };
}

const COULD_NOT_CHECK = () =>
  unready("unavailable", "Hone could not read everything it needs, so it makes no claim that texts are going out.", [
    you("Reload this page to check again."),
  ]);

function approvedNotSending(): Verdict {
  return {
    standing: { state: "not_live_yet", delivers: false, sendingFrom: null },
    headline: HEADLINE.not_live_yet,
    summary: NO_TEXTS,
    steps: [hone("Hone is finishing the setup. Contact Hone support if this does not change.")],
  };
}

function ownVerdict(facts: TextingFacts, sender: OwnSender): Verdict {
  switch (sender.status) {
    case "suspended":
      return unready("suspended", "No texts leave from this number.", [you("Contact Hone support to have the number reviewed.")]);
    case "error":
      return unready("setup_stopped", NO_TEXTS, [you("Open your number to finish setup, or contact Hone support.", OPEN_NUMBER)]);
    case "awaiting_verification":
    case "active":
      break;
    default:
      return unready("setting_up", NO_TEXTS, [you("Check your number to see whether setup has finished.", OPEN_NUMBER)]);
  }
  const fix = (text: string) => (facts.registrationForm ? you(text, OPEN_NUMBER) : you("Contact Hone support to finish the registration."));
  switch (facts.approval) {
    case "approved":
      return approvedNotSending();
    case "not_filed":
      return unready("details_needed", NO_TEXTS, [fix("Send your business details for review.")]);
    case "pending":
      return unready("waiting_for_approval", "The phone carrier is reviewing your number. No texts go to clients until it is approved.", [
        carrier("The phone carrier has to approve your number."),
      ]);
    case "needs_changes":
      return unready("changes_needed", "The phone carrier asked for changes. No texts go to clients until it approves your number.", [
        fix("Correct the details and send them again."),
      ]);
    case "rejected":
      return unready("changes_needed", "The phone carrier did not approve your number, so no texts go to clients.", [
        fix("Correct the details and send them again."),
      ]);
    case "suspended":
      return unready("suspended", "The phone carrier suspended your number, so no texts leave from it.", [
        you("Contact Hone support to have the number reviewed."),
      ]);
    case "paused":
    case "unknown":
      return COULD_NOT_CHECK();
  }
}

function startStep(country: TextingFacts["country"]): TextingStep {
  switch (country) {
    case "CA":
      return you("Choose Hone's shared number, or a number of your own.", CHOOSE_NUMBER);
    case "US":
      return you("Choose a toll-free number for your studio.", CHOOSE_NUMBER);
    case "missing":
      return you("Set your studio's country, then choose a number.", { href: COUNTRY_HREF, label: "Set your country" });
    case "read_failed":
      return you("Choose a number for your studio.", CHOOSE_NUMBER);
  }
}

const HONE_APPROVES = hone("Hone has to approve your studio for the shared number.");

function sharedVerdict(facts: TextingFacts): Verdict {
  const { shared } = facts;
  switch (shared.kind) {
    case "not_requested":
      return unready("not_set_up", NO_TEXTS, [startStep(facts.country)]);
    case "awaiting_approval":
      return unready("waiting_for_approval", "Hone is reviewing your request to use the shared number. No texts go to clients until it is approved.", [
        HONE_APPROVES,
      ]);
    case "declined":
      return unready("declined", shared.reason ? `Reason given: ${shared.reason}` : NO_TEXTS, [
        you("Choose a number of your own, or contact Hone support about the shared number.", CHOOSE_NUMBER),
      ]);
    case "approved":
      return approvedNotSending();
    case "unreadable":
      return COULD_NOT_CHECK();
  }
}

function readyVerdict(facts: TextingFacts, from: TextNumber, anyOn: boolean): Verdict {
  const own = from.kind === "shared" ? startedSender(facts) : null;
  const steps = own ? ownVerdict(facts, own).steps : [];
  const goLive = hone("Hone has to switch on live texting for this site.");
  const live = facts.delivery === "live" || facts.delivery === "practice";
  if (!anyOn) {
    return {
      standing: { state: "messages_off", delivers: false, sendingFrom: from },
      headline: HEADLINE.messages_off,
      summary: "No texts go to clients until you turn at least one on.",
      steps: [you("Turn on the texts you want clients to get.", CHOOSE_MESSAGES), ...(live ? [] : [goLive]), ...steps],
    };
  }
  switch (facts.delivery) {
    case "live":
      return {
        standing: { state: "active", delivers: true, sendingFrom: from },
        headline: HEADLINE.active,
        summary: `Clients who agreed to texts get them from ${displayTextNumber(from.phone)}.`,
        steps,
      };
    case "practice":
      return {
        standing: { state: "practice", delivers: false, sendingFrom: from },
        headline: HEADLINE.practice,
        summary: "Setup is complete. Texts here are simulated, so no client receives one.",
        steps,
      };
    case "held_on_this_site":
    case "not_connected":
      return {
        standing: { state: "not_live_yet", delivers: false, sendingFrom: from },
        headline: HEADLINE.not_live_yet,
        summary: NO_TEXTS,
        steps: [goLive, ...steps],
      };
  }
}

function decide(facts: TextingFacts, anyOn: boolean): Verdict {
  if (facts.pause === "paused") {
    return unready("paused", "No texts go to clients until Hone resumes them.", [you("Contact Hone support to have this reviewed.")]);
  }
  if (facts.sender === "unreadable" || facts.pause === "unknown") return COULD_NOT_CHECK();
  const from = confirmedNumber(facts);
  if (from === "mismatch") return COULD_NOT_CHECK();
  if (from) return readyVerdict(facts, from, anyOn);
  const own = startedSender(facts);
  const verdict = own ? ownVerdict(facts, own) : sharedVerdict(facts);
  const steps = [...verdict.steps];
  if (own && facts.shared.kind === "awaiting_approval") steps.push(HONE_APPROVES);
  if (!anyOn && verdict.standing.state !== "unavailable") steps.push(you("Turn on the texts you want clients to get.", CHOOSE_MESSAGES));
  return { ...verdict, steps };
}

const OWN_APPROVAL: Record<SenderApproval, TextingApproval> = {
  approved: { label: "Approved by the phone carrier", confirmed: true },
  pending: { label: "With the phone carrier for review", confirmed: false },
  not_filed: { label: "Not sent for review yet", confirmed: false },
  needs_changes: { label: "The phone carrier asked for changes", confirmed: false },
  rejected: { label: "Not approved by the phone carrier", confirmed: false },
  suspended: { label: "Suspended by the phone carrier", confirmed: false },
  paused: { label: "On hold while Hone's pause lasts", confirmed: false },
  unknown: { label: "Could not be checked just now", confirmed: false },
};

const SHARED_APPROVAL: Record<SharedNumberState["kind"], TextingApproval> = {
  not_requested: { label: "Nothing to approve yet", confirmed: false },
  awaiting_approval: { label: "Waiting for Hone to approve", confirmed: false },
  declined: { label: "Not approved by Hone", confirmed: false },
  approved: { label: "Approved by Hone", confirmed: true },
  unreadable: { label: "Could not be checked just now", confirmed: false },
};

function numberAndApproval(facts: TextingFacts, from: TextNumber | null): Pick<TextingOverview, "number" | "approval"> {
  if (from?.kind === "shared") return { number: from, approval: SHARED_APPROVAL.approved };
  if (facts.sender === "unreadable") {
    return { number: { kind: "none", phone: null }, approval: OWN_APPROVAL.unknown };
  }
  const own = startedSender(facts);
  if (own) {
    const reviewable = own.status === "active" || own.status === "awaiting_verification";
    return {
      number: { kind: "own", phone: own.phoneNumber },
      approval: reviewable ? OWN_APPROVAL[facts.approval] : { label: "Starts once your number is ready", confirmed: false },
    };
  }
  return {
    number: { kind: facts.shared.kind === "not_requested" || facts.shared.kind === "unreadable" ? "none" : "shared", phone: null },
    approval: SHARED_APPROVAL[facts.shared.kind],
  };
}

const MESSAGE_COPY: Record<ModeNotification, { label: string; when: string; emailName: string }> = {
  confirmation: {
    label: "Booking confirmation",
    when: "Sent when an appointment is booked, and when a client moves their own appointment.",
    emailName: "Confirmation",
  },
  reminder_24h: {
    label: "24-hour reminder",
    when: "Sent about 24 hours before the appointment, between 8 am and 9 pm.",
    emailName: "24-hour reminder",
  },
  reminder_2h: {
    label: "2-hour reminder",
    when: "Sent about 2 hours before the appointment, between 8 am and 9 pm.",
    emailName: "2-hour reminder",
  },
};

// Constraint: with no sending number the reminder job holds the fallback email for clients who agreed to texts.
function reminderEmailHeld(facts: TextingFacts, id: ModeNotification): boolean {
  const noNumber = facts.route.kind === "none" || facts.route.kind === "unreadable";
  const reachesNumberCheck = facts.delivery === "live" || facts.delivery === "not_connected";
  return id !== "confirmation" && noNumber && reachesNumberCheck && channelMode(facts.switches, id) === "sms_email_fallback";
}

function emailLine(facts: TextingFacts, id: ModeNotification, delivers: boolean): string {
  const { emailName } = MESSAGE_COPY[id];
  switch (channelMode(facts.switches, id)) {
    case "off":
    case "sms": {
      const intake = id !== "confirmation" && facts.switches.send_intake_reminders !== false;
      return `${emailName} emails are off.${intake ? " Clients with an unfinished intake form still get the intake email." : ""}`;
    }
    case "email":
    case "both":
      return "The email goes to every client with an email address.";
    case "sms_email_fallback":
      if (reminderEmailHeld(facts, id)) return "Clients who agreed to texts get no reminder right now. Other clients get the email.";
      if (!delivers) return "The email goes out instead.";
      return id === "confirmation"
        ? "The email goes out only when the text can't be sent."
        : "Clients who have not agreed to texts get the email instead.";
  }
}

function messageLines(facts: TextingFacts, delivers: boolean): TextMessageLine[] {
  const appointment = (Object.keys(MESSAGE_COPY) as ModeNotification[]).map((id): TextMessageLine => {
    const mode = channelMode(facts.switches, id);
    return {
      id,
      label: MESSAGE_COPY[id].label,
      when: MESSAGE_COPY[id].when,
      textOn: mode === "sms" || mode === "both" || mode === "sms_email_fallback",
      email: emailLine(facts, id, delivers),
      manage: null,
    };
  });
  return [
    ...appointment,
    {
      id: "waitlist",
      label: "Waitlist texts",
      when: "Sent when you invite someone from your waitlist, and when someone joins it online.",
      textOn: facts.switches.send_waitlist_invitation_sms === true,
      email: "The waitlist email goes out either way.",
      manage: { href: WAITLIST_PATH, label: "Change on the Waitlist page" },
    },
  ];
}

export function textingOverview(facts: TextingFacts): TextingOverview {
  const anyOn = messageLines(facts, false).some((message) => message.textOn);
  const { standing, headline, summary, steps } = decide(facts, anyOn);
  const held = (Object.keys(MESSAGE_COPY) as ModeNotification[]).some((id) => reminderEmailHeld(facts, id));
  return {
    ...standing,
    headline,
    summary,
    ...numberAndApproval(facts, standing.sendingFrom),
    steps: held
      ? [
          ...steps,
          you("Set your reminders to Email and text, so every client is still reminded by email.", {
            href: CLIENT_MESSAGES_HREF,
            label: "Open Client messages",
          }),
        ]
      : steps,
    messages: messageLines(facts, standing.delivers),
  };
}
