import { buildBookingConfirmationSms, build24hReminderSms, build2hReminderSms } from "./templates";
import { gsm7Units } from "./gsm7";

export const SMS_PREVIEW_SHORT_ID = "example-link-22-chars0";

export type SmsPreview = { title: string; body: string; units: number | null };

export function smsPreviewShortUrl(origin: string): string {
  return `${origin.replace(/\/+$/, "")}/i/${SMS_PREVIEW_SHORT_ID}`;
}

export function previewStartsAt(now: Date): Date {
  const at = new Date(now.getTime() + 2 * 86_400_000);
  at.setUTCMinutes(30, 0, 0);
  return at;
}

// Constraint: the preview calls the very builders the senders call, so the owner sees the exact text a client gets.
export function studioSmsPreviews(args: {
  studioName: string;
  timezone: string;
  startsAt: Date;
  shortUrl: string;
  manageLink?: boolean;
}): SmsPreview[] {
  const manage = args.manageLink !== false;
  const input = {
    studioName: args.studioName,
    startsAt: args.startsAt,
    timezone: args.timezone,
    intakeUrl: "intake",
    manageUrl: manage ? "manage" : null,
    shortUrl: args.shortUrl,
  };
  const manageOnly = { ...input, intakeUrl: null };
  return [
    { title: "Confirmation, with an intake form", body: buildBookingConfirmationSms(input) },
    ...(manage ? [{ title: "Confirmation, no intake form", body: buildBookingConfirmationSms(manageOnly) }] : []),
    { title: "Reminder, about 24 hours before", body: build24hReminderSms(input) },
    { title: "Reminder, a few hours before", body: build2hReminderSms(input) },
  ].map((p) => ({ ...p, units: gsm7Units(p.body) }));
}
