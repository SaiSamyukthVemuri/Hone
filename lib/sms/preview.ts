import {
  buildBookingConfirmationSms,
  build24hReminderSms,
  build2hReminderSms,
  buildWaitlistInvitationSms,
  buildWaitlistJoinAckSms,
} from "./templates";
import { gsm7Units } from "./gsm7";
import { invitationExpiryLabel } from "@/lib/waitlist/delivery/policy";
import { invitationSmsDeadlineLabel } from "@/lib/waitlist/invitation-deadline";

export const SMS_PREVIEW_SHORT_ID = "example-link-22-chars0";
const MANAGE_TOKEN_LENGTH = 174;
const INTAKE_TOKEN_LENGTH = 167;
const INVITATION_TOKEN_LENGTH = 64;

export type SmsPreviewText = { body: string; units: number | null };
export type SmsPreview = { title: string; now: SmsPreviewText; after: SmsPreviewText | null };

export type SmsPreviewLinks = {
  intakeUrl: string;
  manageUrl: string | null;
  invitationUrl: string;
  shortUrl: string;
};

function example(origin: string, path: string, length: number): string {
  return `${origin}/${path}/${"example".padEnd(length, "0")}`;
}

export function smsPreviewLinks(origin: string, manageLink: boolean): SmsPreviewLinks {
  const o = origin.replace(/\/+$/, "");
  return {
    intakeUrl: example(o, "intake", INTAKE_TOKEN_LENGTH),
    manageUrl: manageLink ? example(o, "manage", MANAGE_TOKEN_LENGTH) : null,
    invitationUrl: example(o, "invitation", INVITATION_TOKEN_LENGTH),
    shortUrl: `${o}/i/${SMS_PREVIEW_SHORT_ID}`,
  };
}

export function previewStartsAt(now: Date): Date {
  const at = new Date(now.getTime() + 2 * 86_400_000);
  at.setUTCMinutes(30, 0, 0);
  return at;
}

function text(body: string): SmsPreviewText {
  return { body, units: gsm7Units(body) };
}

// Constraint: "now" is sent until 0448 is applied, and whenever a short link cannot be issued.
export function studioSmsPreviews(args: {
  studioName: string;
  timezone: string;
  startsAt: Date;
  invitationExpiresAt: Date;
  links: SmsPreviewLinks;
  intakeReminders: boolean;
}): SmsPreview[] {
  const { links } = args;
  const base = { studioName: args.studioName, startsAt: args.startsAt, timezone: args.timezone };
  const withIntake = { ...base, intakeUrl: links.intakeUrl, manageUrl: links.manageUrl };
  // Constraint: with no destination behind it the sender issues no short link, so the "after" text has none either.
  const pair = (title: string, build: (shortUrl: string | null) => string, linked = true): SmsPreview => ({
    title,
    now: text(build(null)),
    after: text(build(linked ? links.shortUrl : null)),
  });
  const appointment: SmsPreview[] = [
    pair("Confirmation, with an intake form", (shortUrl) => buildBookingConfirmationSms({ ...withIntake, shortUrl })),
    ...(links.manageUrl
      ? [pair("Confirmation, no intake form", (shortUrl) => buildBookingConfirmationSms({ ...withIntake, intakeUrl: null, shortUrl }))]
      : []),
    ...(args.intakeReminders
      ? [
          pair("Reminder, about 24 hours before, intake form still open", (shortUrl) => build24hReminderSms({ ...withIntake, shortUrl })),
          pair("Reminder, a few hours before, intake form still open", (shortUrl) => build2hReminderSms({ ...withIntake, shortUrl })),
        ]
      : []),
    pair("Reminder, about 24 hours before", (shortUrl) => build24hReminderSms({ ...withIntake, intakeUrl: null, shortUrl }), links.manageUrl !== null),
    pair("Reminder, a few hours before", (shortUrl) => build2hReminderSms({ ...withIntake, intakeUrl: null, shortUrl }), links.manageUrl !== null),
  ];
  const invitation = pair("Waitlist invitation to book", (shortUrl) =>
    buildWaitlistInvitationSms({
      studioName: args.studioName,
      invitationUrl: links.invitationUrl,
      expiresAtLabel: invitationExpiryLabel(args.invitationExpiresAt, args.timezone),
      shortUrl,
      shortExpiresAtLabel: invitationSmsDeadlineLabel(args.invitationExpiresAt, args.timezone),
    }),
  );
  const joinAck: SmsPreview = {
    title: "Waitlist: acknowledgement when someone joins",
    now: text(buildWaitlistJoinAckSms({ studioName: args.studioName })),
    after: null,
  };
  return [...appointment, invitation, joinAck];
}
