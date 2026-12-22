import { describe, expect, it } from "vitest";
import { BOOKING_PATHS } from "@/lib/message-preview/choices";
import { describeJourney, type StepView } from "@/lib/message-preview/copy";
import { buildJourney, type JourneyInput } from "@/lib/message-preview/journey";
import { inputFor, type Case } from "./harness";

const view = (input: JourneyInput) => describeJourney(buildJourney(input), input.path, { timezone: input.studio.timezone, timeFormat: "12h" });
function steps(c: Case): Record<string, StepView> {
  const v = view(inputFor(c));
  if (!v.open) throw new Error(v.title);
  return Object.fromEntries(v.groups.flatMap((g) => g.steps).map((s) => [s.id, s]));
}
const NO_EMAIL = "If the text cannot go, no email takes its place.";
const EMAIL_TOO = "If the text cannot go, the email still goes on its own.";

describe("what the preview says", () => {
  it("says what happens when a text cannot go, and never promises an email that is off", () => {
    const both = steps({}).confirmation!;
    expect(both.needs).toContain(EMAIL_TOO);
    expect(both.gap).toBeNull();
    const textOnly = steps({ studio: { send_confirmation_emails: false } }).confirmation!;
    expect(textOnly.needs).toContain(NO_EMAIL);
    expect(textOnly.gap).toBe("If the text cannot go, the client gets nothing.");
  });

  it("shows the email as a backup when the studio chose that, and only where the text can go", () => {
    const backup = { confirmation_email_fallback: true };
    const s = steps({ studio: backup }).confirmation!;
    expect(s.channels[0]).toEqual({ label: "Email", status: "Backup", detail: "Goes only if Hone cannot send the text.", link: null });
    expect(s.gap).toBeNull();
    expect(s.needs).toContain("If Hone cannot send the text, the email goes in its place. If the phone company refuses the text, no email goes.");
    expect(steps({ studio: backup, agreedToTexts: false }).confirmation!.channels[0]!.status).toBe("Sent");
  });

  it("shows the declined card email only where the studio has it, and what the owner can ask for only where it is on", () => {
    expect(steps({}).card_declined!.channels[0]).toMatchObject({ status: "Not sent", detail: "Not available in your studio yet." });
    expect(steps({ studio: { send_card_declined_email: true } }).card_declined!.channels[0]!.status).toBe("Sent");
    const none = steps({ canAsk: { toSign: false, recordedReceipt: false } });
    expect([none.consent_request, none.recorded_receipt]).toEqual([undefined, undefined]);
    expect([steps({}).consent_request, steps({}).recorded_receipt].map((s) => s!.channels[0]!.status)).toEqual(["You send it", "You send it"]);
  });

  it("names the consent each channel needs", () => {
    const s = steps({ path: "waitlist_invited" });
    expect(s.confirmation!.needs.join(" ")).toMatch(/Email needs an email address on file\..*Text needs a mobile number, the client's agreement to texts, and no STOP reply\./);
    expect(s.waitlist_invitation!.needs.join(" ")).toContain("a yes to texts on the waitlist form");
    expect(steps({ agreedToTexts: false }).confirmation!.channels[1]).toMatchObject({ status: "Not sent", detail: "The client did not agree to texts." });
  });

  it("says a switch is off and where to change it", () => {
    expect(steps({ intake: "finished", studio: { send_24h_reminders: false } }).reminder_24h!.channels[0]).toEqual({ label: "Email", status: "Off", detail: "Turned off in your settings.", link: { href: "/settings/studio/email", label: "Email settings" } });
  });

  it("lists the card receipt, and says a missed visit can still lead to one", () => {
    const s = steps({});
    expect(s.card_receipt!.channels).toEqual([
      { label: "Email", status: "Sent", detail: "Each time a card charge goes through, also for a missed or cancelled visit.", link: null },
      { label: "Text", status: "Not sent", detail: "This message goes by email only.", link: null },
    ]);
    expect(s.no_show!.channels[0]!.detail).toBe("The client gets nothing. If you then charge the card, a receipt goes.");
  });

  it("asks for a later time in place of the messages when the time has passed", () => {
    const nowMs = Date.parse("2027-01-12T17:10:00.000Z");
    expect(view(inputFor({ nowMs, startsAtMs: nowMs - 4 * 3_600_000 }))).toMatchObject({ open: false, title: "Choose a time that has not passed." });
  });

  it("says when only the intake form reminder still goes", () => {
    expect(steps({ intake: "none", studio: { send_24h_reminders: false } }).reminder_24h!.channels[0]!.detail).toContain("Intake form reminder only, because this reminder email is off.");
  });

  it("gives reminder times on the studio's clock", () => {
    const detail = steps({}).reminder_24h!.channels[0]!.detail;
    expect(detail).toMatch(/^About \w{3}, \w{3} \d+ at \d+:\d{2} [AP]M\./);
  });

  it("uses plain words everywhere: no long dashes, no money, no blanks", () => {
    const words: string[] = [];
    for (const path of BOOKING_PATHS)
      for (const admission of ["open", "waitlist", "closed", "unknown"] as const)
        for (const on of [true, false])
          for (const agreedToTexts of [true, false])
            for (const textsHeld of [true, false])
              words.push(JSON.stringify(view({ ...inputFor({ path, admission, agreedToTexts, studio: { send_confirmation_emails: on, send_24h_sms_reminders: on, postcare_aftercare_text: on ? "Synthetic" : null, client_cancellation_enabled: on, client_reschedule_enabled: on, postcare_delivery_mode: on ? "manual" : "auto_on_complete" } }), textsHeld })));
    const all = words.join("\n");
    expect(all).not.toMatch(/[–—]|\$|undefined|NaN|Invalid Date|\b(price|fee|paid|owed)\b/i);
  });
});
