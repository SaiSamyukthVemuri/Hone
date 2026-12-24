import { TEMPLATES, templateDesignIsUsed, type TemplateKey } from "@/lib/email/render/registry";
import type { Studio } from "@/lib/types/database";
import { CHANNEL_MODES, channelMode, columnsForMode, type ChannelMode, type ModeNotification } from "@/lib/messages/channel-mode";
import { mayTurnOnTexts } from "@/lib/sms/new-studio-texts";
import { build24hReminderSms, build2hReminderSms, buildBookingConfirmationSms } from "@/lib/sms/templates";
import { WAITLIST_PATH } from "@/lib/waitlist/paths";

export const EMAIL_SWITCH_KEYS = [
  "send_confirmation_emails",
  "send_24h_reminders",
  "send_2h_reminders",
  "send_intake_reminders",
] as const;
export type EmailSwitchKey = (typeof EMAIL_SWITCH_KEYS)[number];

export function isEmailSwitchKey(key: unknown): key is EmailSwitchKey {
  return typeof key === "string" && (EMAIL_SWITCH_KEYS as ReadonlyArray<string>).includes(key);
}

export type OverviewStudio = Pick<
  Studio,
  | "send_confirmation_emails"
  | "send_24h_reminders"
  | "send_2h_reminders"
  | "send_intake_reminders"
  | "send_confirmation_sms"
  | "send_24h_sms_reminders"
  | "send_2h_sms_reminders"
  | "send_waitlist_invitation_sms"
  | "postcare_delivery_mode"
  | "email_templates_activated_at"
  | "confirmation_email_fallback"
  | "reminder_24h_email_fallback"
  | "reminder_2h_email_fallback"
> & { created_at: string; name?: string | null; timezone?: string | null };

export type ModeChoice = { notification: ModeNotification; value: ChannelMode; modes: ChannelMode[]; sampleText: string };

export function emailTemplatesActive(studio: Pick<Studio, "email_templates_activated_at">): boolean {
  return Boolean(studio.email_templates_activated_at);
}

export type ChannelStatus = "on" | "off" | "always" | "not_available";

export type EmailChannel = { status: ChannelStatus; switchKey?: EmailSwitchKey };
export type TextChannel = { status: ChannelStatus; manageHref: string };

export type Requirement = "required" | "optional";

export type MessageRow = {
  id: string;
  name: string;
  requirement: Requirement;
  when: string;
  email: EmailChannel | null;
  text: TextChannel | null;
  templateKey: TemplateKey | null;
  note: string | null;
  manage: { href: string; label: string } | null;
  mode?: ModeChoice;
};

export type ReminderTiming = {
  id: "24h" | "2h";
  label: string;
  email: EmailChannel;
  text: TextChannel;
  outcome: string;
  mode: ModeChoice;
};

export type MessagesOverview = {
  templatesActive: boolean;
  timings: ReminderTiming[];
  intakeReminder: MessageRow;
  reminderTemplate: TemplateKey;
  required: MessageRow[];
  optional: MessageRow[];
};

const TEXT_PREFERENCES_HREF = "/settings/studio/text-messages";
const POSTCARE_HREF = "/settings/forms/postcare";

const onOff = (value: boolean | null | undefined): ChannelStatus => (value === true ? "on" : "off");

function templateRow(
  key: TemplateKey,
  extra: Partial<Omit<MessageRow, "id" | "name" | "requirement" | "when" | "templateKey">> = {},
): MessageRow {
  const def = TEMPLATES[key];
  const row: MessageRow = {
    id: key,
    name: def.label,
    requirement: def.requirement,
    when: def.trigger,
    email: { status: "always" },
    text: null,
    templateKey: key,
    note: null,
    manage: null,
    ...extra,
  };
  return row.email?.switchKey ? { ...row, requirement: "optional" } : row;
}

const INTAKE_STILL_SENT = " Clients with an unfinished intake form still get the intake reminder email.";

export function reminderOutcome(mode: ChannelMode, intakeOn = false): string {
  const intake = intakeOn ? INTAKE_STILL_SENT : "";
  switch (mode) {
    case "both":
      return "Clients who agreed to texts get an email and a text. Everyone else gets the email.";
    case "sms_email_fallback":
      return "Clients who agreed to texts get a text. Everyone else, and anyone the text can't reach, gets the email.";
    case "email":
      return "Every client with an email address gets the email.";
    case "sms":
      return `Only clients who agreed to texts are reminded, by text.${intake}`;
    case "off":
      return intakeOn ? `No appointment reminder is sent at this time.${intake}` : "No reminder is sent at this time.";
  }
}

// Constraint: the text test is simulated. It shows the message a client would get and never calls the provider.
export function sampleTexts(studioName: string, timezone: string, now: Date = new Date()): Record<ModeNotification, string> {
  const startsAt = new Date(now.getTime() + 2 * 24 * 60 * 60 * 1000);
  const base = { studioName, startsAt, timezone, manageUrl: "https://example.com/manage", intakeUrl: null };
  return {
    confirmation: buildBookingConfirmationSms(base),
    reminder_24h: build24hReminderSms(base),
    reminder_2h: build2hReminderSms(base),
  };
}

function modeChoice(studio: OverviewStudio, notification: ModeNotification, sampleText: string): ModeChoice {
  const modes = CHANNEL_MODES.filter((mode) => mayTurnOnTexts(studio, columnsForMode(notification, mode)));
  return { notification, value: channelMode(studio, notification), modes, sampleText };
}

const TEAM_MOVES = "Sent when your team moves an appointment.";

function movedEmail(confirmation: ChannelMode): Partial<MessageRow> {
  if (confirmation === "email" || confirmation === "both") return {};
  const self =
    confirmation === "sms_email_fallback"
      ? "A client who moves their own appointment gets a text, or this email if the text can't be sent."
      : "A client who moves their own appointment gets no email while the booking confirmation is off.";
  return { email: { status: "on" }, note: `${TEAM_MOVES} ${self}` };
}

export function buildMessagesOverview(studio: OverviewStudio): MessagesOverview {
  const email24 = studio.send_24h_reminders === true;
  const email2 = studio.send_2h_reminders === true;
  const text24 = studio.send_24h_sms_reminders === true;
  const text2 = studio.send_2h_sms_reminders === true;
  const mode24 = channelMode(studio, "reminder_24h");
  const mode2 = channelMode(studio, "reminder_2h");
  const samples = sampleTexts(studio.name?.trim() || "Your studio", studio.timezone || "America/New_York");
  const intakeOn = studio.send_intake_reminders !== false;
  const templatesActive = emailTemplatesActive(studio);
  const waitlistTexts: TextChannel = { status: onOff(studio.send_waitlist_invitation_sms), manageHref: WAITLIST_PATH };

  const timings: ReminderTiming[] = [
    {
      id: "24h",
      label: "About 24 hours before",
      email: { status: onOff(email24), switchKey: "send_24h_reminders" },
      text: { status: onOff(text24), manageHref: TEXT_PREFERENCES_HREF },
      outcome: reminderOutcome(mode24, intakeOn),
      mode: modeChoice(studio, "reminder_24h", samples.reminder_24h),
    },
    {
      id: "2h",
      label: "About 2 hours before",
      email: { status: onOff(email2), switchKey: "send_2h_reminders" },
      text: { status: onOff(text2), manageHref: TEXT_PREFERENCES_HREF },
      outcome: reminderOutcome(mode2, intakeOn),
      mode: modeChoice(studio, "reminder_2h", samples.reminder_2h),
    },
  ];

  const intakeReminder = templateRow("intake_reminder", {
    email: { status: onOff(intakeOn), switchKey: "send_intake_reminders" },
    note: "Goes with the reminders above, or alone when they are off. Stops once the form is submitted.",
  });

  const confirmationOn = studio.send_confirmation_emails === true;
  const templated: MessageRow[] = [
    templateRow("booking_confirmation", {
      email: { status: onOff(confirmationOn), switchKey: "send_confirmation_emails" },
      text: { status: onOff(studio.send_confirmation_sms), manageHref: TEXT_PREFERENCES_HREF },
      note: confirmationOn ? null : "Turned off for your studio, so clients get no confirmation email.",
      mode: modeChoice(studio, "confirmation", samples.confirmation),
    }),
    templateRow("appointment_rescheduled", movedEmail(channelMode(studio, "confirmation"))),
    templateRow("appointment_cancelled"),
    templateRow("intake_request"),
    templateRow("portal_message"),
    templateRow("waitlist_confirmation", {
      text: waitlistTexts,
      note: templatesActive && !templateDesignIsUsed("waitlist_confirmation") ? "Clients still get Hone's own wording for this email. What you publish for it isn't used yet." : null,
    }),
    templateRow("waitlist_invitation", { text: waitlistTexts }),
    templateRow("appointment_missed", {
      email: { status: "not_available" },
      note: "Not available yet. When it is, it starts off and only follows a no-show your team marks.",
    }),
  ];

  const untemplated: MessageRow[] = [
    {
      id: "payment_receipt",
      name: "Payment receipt",
      requirement: "required",
      when: "After a payment is taken",
      email: { status: "always" },
      text: null,
      templateKey: null,
      note: null,
      manage: null,
    },
    {
      id: "portal_sign_in",
      name: "Client portal sign-in link",
      requirement: "required",
      when: "When a client asks to sign in to their portal",
      email: { status: "always" },
      text: null,
      templateKey: null,
      note: null,
      manage: null,
    },
    {
      id: "postcare",
      name: "Postcare",
      requirement: "optional",
      when:
        studio.postcare_delivery_mode === "auto_on_complete"
          ? "Automatically when an appointment is marked complete"
          : "When your team sends it from the appointment",
      email: { status: studio.postcare_delivery_mode === "auto_on_complete" ? "on" : "off" },
      text: null,
      templateKey: null,
      note:
        studio.postcare_delivery_mode === "auto_on_complete"
          ? "Studio default: sent automatically. A service set to manual waits for your team to send it."
          : "Studio default: your team sends it. A service set to send postcare automatically still sends it on completion.",
      manage: { href: POSTCARE_HREF, label: "Change postcare" },
    },
  ];

  const all = [...templated, ...untemplated];
  return {
    timings,
    intakeReminder,
    templatesActive,
    reminderTemplate: "appointment_reminder",
    required: all.filter((row) => row.requirement === "required"),
    optional: all.filter((row) => row.requirement === "optional"),
  };
}
