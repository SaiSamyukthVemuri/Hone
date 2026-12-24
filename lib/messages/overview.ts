import { TEMPLATES, templateDesignIsUsed, type TemplateKey } from "@/lib/email/render/registry";
import type { Studio } from "@/lib/types/database";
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
>;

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
};

export type ReminderTiming = {
  id: "24h" | "2h";
  label: string;
  email: EmailChannel;
  text: TextChannel;
  outcome: string;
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

export function reminderOutcome(emailOn: boolean, textOn: boolean, intakeOn = false): string {
  if (emailOn && textOn) return "Clients who agreed to texts get an email and a text. Everyone else gets the email.";
  if (emailOn) return "Every client with an email address gets the email.";
  const intake = intakeOn ? INTAKE_STILL_SENT : "";
  if (textOn) return `Only clients who agreed to texts are reminded, by text.${intake}`;
  return intakeOn ? `No appointment reminder is sent at this time.${intake}` : "No reminder is sent at this time.";
}

export function buildMessagesOverview(studio: OverviewStudio): MessagesOverview {
  const email24 = studio.send_24h_reminders === true;
  const email2 = studio.send_2h_reminders === true;
  const text24 = studio.send_24h_sms_reminders === true;
  const text2 = studio.send_2h_sms_reminders === true;
  const intakeOn = studio.send_intake_reminders !== false;
  const templatesActive = emailTemplatesActive(studio);
  const waitlistTexts: TextChannel = { status: onOff(studio.send_waitlist_invitation_sms), manageHref: WAITLIST_PATH };

  const timings: ReminderTiming[] = [
    {
      id: "24h",
      label: "About 24 hours before",
      email: { status: onOff(email24), switchKey: "send_24h_reminders" },
      text: { status: onOff(text24), manageHref: TEXT_PREFERENCES_HREF },
      outcome: reminderOutcome(email24, text24, intakeOn),
    },
    {
      id: "2h",
      label: "About 2 hours before",
      email: { status: onOff(email2), switchKey: "send_2h_reminders" },
      text: { status: onOff(text2), manageHref: TEXT_PREFERENCES_HREF },
      outcome: reminderOutcome(email2, text2, intakeOn),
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
    }),
    templateRow(
      "appointment_rescheduled",
      confirmationOn
        ? {}
        : {
            email: { status: "on" },
            note: "Sent when your team moves an appointment. A client who moves their own appointment gets no email while the booking confirmation is off.",
          },
    ),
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
