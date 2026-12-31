import { SMS_TERMS_UPDATED } from "./setup-consent";

// Constraint: the receipt records this version. Any change to the agreement needs a new one.
export const US_SMS_PILOT = {
  version: "us_sms_pilot_v1",
  kinds: [
    ["confirmations", "Booking confirmations"],
    ["reminder_24h", "24-hour reminders"],
    ["reminder_2h", "2-hour reminders"],
  ],
  lines: [
    "Hone covers the selected appointment texts up to the total limit or the expiry date, whichever comes first. One long text can use several parts.",
    "No subscription purchase is required. Accepting doesn’t change billing or email settings.",
    "Accepting doesn’t buy a number, submit a carrier application or turn on texting.",
    "Each text still needs an approved sender, the studio setting on and the client’s permission. Opt-outs always apply.",
    "Waitlist, cancellation and rescheduling texts aren’t covered.",
  ],
  agreement: "I accept these limits and the SMS Terms for this studio. I’ll only text clients who agreed, never for marketing.",
  termsUpdated: SMS_TERMS_UPDATED,
} as const;

export type PilotChoices = Record<typeof US_SMS_PILOT.kinds[number][0], boolean>;
export type PilotApplication = PilotChoices & { proof: string; agreed: boolean };
export type PilotReceipt = {
  state: "offered" | "accepted" | "revoked" | "expired";
  proof: string;
  termsVersion: typeof US_SMS_PILOT.version;
  maxParts: number;
  expiresAt: string;
  choices: PilotChoices;
};
