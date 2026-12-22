import { formatClockLabel, formatTimeForStudio, minutesToHHMM, type TimeFormat } from "@/lib/booking/tz";
import type { BookingPath } from "@/lib/message-preview/choices";
import type { Channel, ClosedPath, Journey, JourneyStep, NotSentReason, StepId } from "@/lib/message-preview/journey";
import { ALLOWED_FROM_MINUTE, ALLOWED_UNTIL_MINUTE } from "@/lib/sms/reminder-quiet-hours";
import { WAITLIST_PATH } from "@/lib/waitlist/paths";

export type ChannelView = {
  label: "Email" | "Text" | "Email and text";
  status: "Sent" | "Backup" | "You send it" | "Off" | "Not sent";
  detail: string;
  link: { href: string; label: string } | null;
};

export type StepView = {
  id: StepId;
  title: string;
  when: string | null;
  channels: ChannelView[];
  includes: string | null;
  gap: string | null;
  needs: string[];
};

export type GroupView = { id: string; title: string; steps: StepView[] };

export type JourneyView =
  | { open: false; title: string; description: string; link: { href: string; label: string } | null }
  | { open: true; groups: GroupView[] };

const EMAIL_SETTINGS = { href: "/settings/studio/email", label: "Email settings" };
const TEXT_SETTINGS = { href: "/settings/studio/text-messages", label: "Text settings" };
const WAITLIST_SETTINGS = { href: WAITLIST_PATH, label: "Waitlist settings" };
const AFTERCARE_SETTINGS = { href: "/settings/forms/postcare", label: "Aftercare settings" };
const BOOKING_SETTINGS = { href: "/settings/booking", label: "Booking settings" };
const SELF_SERVICE_SETTINGS = { href: "/settings/studio/client-self-service", label: "Client choices" };

const TITLE: Record<StepId, string> = {
  waitlist_join: "Waitlist confirmation",
  waitlist_invitation: "Invitation to book",
  confirmation: "Booking confirmation",
  reminder_24h: "First reminder",
  reminder_2h: "Second reminder",
  aftercare: "Aftercare",
  card_receipt: "Card receipt",
  card_declined: "Card declined",
  studio_moves: "You move the visit",
  client_moves: "The client picks a new time",
  studio_cancels: "You cancel the visit",
  client_cancels: "The client cancels online",
  no_show: "The client does not come",
  intake_request: "Request for an updated intake form",
  consent_request: "Request to sign consent forms",
  recorded_receipt: "Receipt for a payment you recorded",
};

const WHEN: Record<StepId, string> = {
  waitlist_join: "Right after they join the waitlist",
  waitlist_invitation: "When you invite them",
  confirmation: "Right after booking",
  reminder_24h: "About a day before",
  reminder_2h: "About 2 hours before",
  aftercare: "When you mark the visit complete",
  card_receipt: "Each time a card charge goes through, also for a missed or cancelled visit",
  card_declined: "When the card is declined for a late cancel or a missed visit",
  studio_moves: "Right away",
  client_moves: "Right away, as a new confirmation",
  studio_cancels: "Right away",
  client_cancels: "Only your studio is told",
  no_show: "Nobody is told",
  intake_request: "When you ask for one on the client's page",
  consent_request: "When you ask for it on the client's page",
  recorded_receipt: "When you email it from the receipt",
};

const CLOSED: Record<ClosedPath, { title: string; description: string; link: { href: string; label: string } | null }> = {
  studio_managed: { title: "Clients cannot book this way now.", description: "Your studio makes all bookings. Choose \"You book the visit\" to see those messages.", link: SELF_SERVICE_SETTINGS },
  new_clients_waitlist: { title: "New clients join your waitlist first.", description: "Choose \"Client invited from the waitlist\" to see those messages.", link: WAITLIST_SETTINGS },
  new_clients_closed: { title: "New clients cannot book online now.", description: "Online booking is closed to new clients, so no messages go out.", link: BOOKING_SETTINGS },
  admission_unknown: { title: "This could not be checked.", description: "Hone could not read whether new clients can book online. Try again in a moment.", link: null },
  consultation_first: { title: "New clients book a consultation first.", description: "Choose a consultation, or choose another way of booking.", link: null },
  time_passed: { title: "Choose a time that has not passed.", description: "Hone does not book a visit in the past, so no messages go out.", link: null },
  portal_off: { title: "The client portal is off.", description: "Clients cannot book in the portal, so no messages go out.", link: { href: "/settings/studio/client-portal", label: "Client portal settings" } },
};

export type CopyContext = { timezone: string; timeFormat: TimeFormat };

function moment(ms: number, c: CopyContext): string {
  const d = new Date(ms);
  const day = new Intl.DateTimeFormat("en-US", { timeZone: c.timezone, weekday: "short", month: "short", day: "numeric" }).format(d);
  return `${day} at ${formatTimeForStudio(d, c.timezone, c.timeFormat)}`;
}

function textHours(c: CopyContext): string {
  const label = (m: number) => formatClockLabel(minutesToHHMM(m), c.timeFormat);
  return `${label(ALLOWED_FROM_MINUTE)} to ${label(ALLOWED_UNTIL_MINUTE)}`;
}

function notSent(reason: NotSentReason, step: JourneyStep, label: "Email" | "Text", c: CopyContext): Omit<ChannelView, "label"> {
  const no = (detail: string, link: ChannelView["link"] = null) => ({ status: "Not sent" as const, detail, link });
  switch (reason) {
    case "switch_off":
      return { status: "Off", detail: "Turned off in your settings.", link: label === "Email" ? EMAIL_SETTINGS : step.id.startsWith("waitlist_") ? WAITLIST_SETTINGS : TEXT_SETTINGS };
    case "no_consent": return no("The client did not agree to texts.");
    case "texts_held": return no("Texts are turned off on this test copy of Hone.");
    case "never_by_text": return no("This message goes by email only.");
    case "nobody_told": return no("The client gets nothing. If you then charge the card, a receipt goes.");
    case "quiet_hours": return no(`Reminder texts go from ${textHours(c)}. No good time is left before this visit.`);
    case "time_zone": return no("Your studio's time zone could not be read.", { href: "/settings/studio/details", label: "Studio details" });
    case "too_late": return no("The time for this has already passed.");
    case "no_aftercare_text": return no("Write your aftercare text first.", AFTERCARE_SETTINGS);
    case "not_offered": return no("Not available in your studio yet.");
    case "waitlist_not_open": return no("Your booking page does not offer the waitlist now.", WAITLIST_SETTINGS);
    case "client_cannot_move": return no("Clients cannot change the time online.", SELF_SERVICE_SETTINGS);
    case "client_cannot_cancel": return no("Clients cannot cancel online.", SELF_SERVICE_SETTINGS);
  }
}

function channelView(channel: Channel, step: JourneyStep, label: "Email" | "Text", c: CopyContext): ChannelView {
  if (channel.kind === "not_sent") return { label, ...notSent(channel.reason, step, label, c) };
  if (channel.kind === "backup") return { label, status: "Backup", detail: "Goes only if Hone cannot send the text.", link: null };
  if (channel.kind === "press") {
    return {
      label,
      status: "You send it",
      detail: channel.reason === "consultation" ? "Never automatic after a consultation. Send it if you treated the client." : "Goes only when you press send.",
      link: step.id === "aftercare" ? AFTERCARE_SETTINGS : null,
    };
  }
  const time = channel.window ? `About ${moment(channel.window.firstMs, c)}.` : `${WHEN[step.id]}.`;
  const moved = channel.moved ? ` Moved ${channel.moved} to stay within ${textHours(c)}.` : "";
  const only = label === "Email" && step.emailIsIntakeOnly ? " Intake form reminder only, because this reminder email is off." : "";
  return { label, status: "Sent", detail: `${time}${moved}${only}`, link: null };
}

function includes(step: JourneyStep): string | null {
  const sent = step.email.kind === "goes" || step.text.kind === "goes";
  if (!sent) return null;
  if (step.formDoneFirst) return "No intake form link, because clients finish the form before they confirm.";
  const parts = [
    step.carriesIntake && "the intake form link",
    step.carriesPreCare && step.email.kind === "goes" && !step.emailIsIntakeOnly && "your pre-care text (email only)",
  ].filter(Boolean);
  return parts.length ? `Includes ${parts.join(" and ")}.` : null;
}

function tries(step: JourneyStep): string {
  if (step.id === "reminder_24h" || step.id === "reminder_2h") return `Hone tries the text up to ${step.textTries} times while there is still time.`;
  return step.textTries === 2 ? "Hone tries the text once more if the first try is refused for a short-term reason." : "Hone tries the text once.";
}

function needs(step: JourneyStep, c: CopyContext): string[] {
  const out: string[] = [];
  if (step.email.kind !== "not_sent") out.push("Email needs an email address on file. Hone does not ask for a separate agreement.");
  if (step.text.kind === "goes") {
    out.push(
      step.id.startsWith("waitlist_")
        ? "Text needs a mobile number, a yes to texts on the waitlist form, and no STOP reply."
        : "Text needs a mobile number, the client's agreement to texts, and no STOP reply.",
      `${tries(step)} If it is not clear whether the text went, Hone does not try again, so nobody is texted twice.`,
      step.email.kind === "goes" ? "If the text cannot go, the email still goes on its own."
        : step.email.kind === "backup" ? "If Hone cannot send the text, the email goes in its place. If the phone company refuses the text, no email goes."
          : "If the text cannot go, no email takes its place.",
    );
  }
  if (step.clientCanTurnOff && (step.email.kind === "goes" || step.text.kind === "goes")) out.push("The client can turn this reminder off.");
  for (const [label, ch] of [["email", step.email], ["text", step.text]] as const) {
    if (ch.kind === "goes" && ch.window) out.push(`No ${label} goes if the visit is booked after ${moment(ch.window.lastMs, c)}.`);
  }
  return out;
}

function stepView(step: JourneyStep, c: CopyContext): StepView {
  const same = step.email.kind === "not_sent" && step.text.kind === "not_sent" && step.email.reason === step.text.reason && step.email.reason !== "switch_off";
  const email = channelView(step.email, step, "Email", c);
  const saidBelow =
    step.id === "no_show" || (step.id === "aftercare" && step.email.kind === "press") || (step.id === "client_moves" && same) ||
    [step.email, step.text].some((ch) => ch.kind === "goes" && !ch.window);
  return {
    id: step.id,
    title: TITLE[step.id],
    when: saidBelow ? null : WHEN[step.id],
    channels: same ? [{ ...email, label: "Email and text" }] : [email, channelView(step.text, step, "Text", c)],
    includes: includes(step),
    gap: step.text.kind === "goes" && step.email.kind === "not_sent" ? "If the text cannot go, the client gets nothing." : null,
    needs: needs(step, c),
  };
}

export function describeJourney(journey: Journey, path: BookingPath, c: CopyContext): JourneyView {
  if (!journey.open) return { open: false, ...CLOSED[journey.reason] };
  const view = (steps: JourneyStep[]) => steps.map((s) => stepView(s, c));
  return {
    open: true,
    groups: [
      { id: "before", title: path === "waitlist_invited" ? "From the waitlist to the visit" : "From booking to the visit", steps: view(journey.before) },
      { id: "after", title: "After the visit", steps: view(journey.after) },
      { id: "changes", title: "If plans change", steps: view(journey.changes) },
      { id: "request", title: "Only when you ask", steps: view(journey.onRequest) },
    ],
  };
}
