import { describe, expect, it } from "vitest";
import { emailNote } from "@/lib/sms/kappa-email-outcome";
import type { SmsSendResult } from "@/lib/sms/send-appointment";

const FALLBACK = {
  send_confirmation_emails: true, send_confirmation_sms: true, confirmation_email_fallback: true,
  send_24h_reminders: true, send_24h_sms_reminders: true, reminder_24h_email_fallback: true,
};
const BOTH = { ...FALLBACK, confirmation_email_fallback: false, reminder_24h_email_fallback: false };
const skipped = (reason: string): SmsSendResult => ({ ok: false, skipped: true, reason });
const SENT = { ok: true, messageSid: "SM1" } as SmsSendResult;
const base = { studio: FALLBACK, kind: "confirmation" as const, hasEmail: true, wantsEmail: true, outcome: SENT };

describe("what email a client still gets when a text is not sent", () => {
  it.each([
    [{ studio: BOTH, outcome: skipped("stopped") }, "still gets this one by email"],
    [{ outcome: SENT }, "only when the text can't go"],
    [{ outcome: skipped("destination_blocked") }, "by email instead"],
    [{ outcome: skipped("not_claimed") }, "does not switch"],
    [{ kind: "reminder_24h" as const, outcome: skipped("client_no_consent") }, "by email instead"],
    [{ kind: "reminder_24h" as const, outcome: skipped("destination_blocked") }, "by email instead"],
    [{ kind: "reminder_24h" as const, outcome: skipped("already_delivered") }, "does not switch"],
    [{ studio: { send_confirmation_sms: true }, outcome: skipped("stopped") }, "do not send this one by email"],
    [{ studio: BOTH, hasEmail: false }, "no email address"],
    [{ studio: BOTH, wantsEmail: false }, "turned this email off"],
  ])("%j", (over, words) => {
    expect(emailNote({ ...base, ...over })).toContain(words);
  });
});
