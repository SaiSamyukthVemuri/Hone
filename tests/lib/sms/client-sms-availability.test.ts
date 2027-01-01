import { describe, expect, it, vi } from "vitest";
import {
  appointmentSmsConsentText, pilotConsentMask, smsConsentShown, smsConsentWording, WAITLIST_SMS_NOTICE_LINES,
} from "@/lib/sms/appointment-sms-copy";
import {
  bookingSmsOffer, consentPurposes, matchesPilotReceipt, matchingScopedText, readBookingSmsOffer, readClientAvailability, smsAvailabilityStillCurrent,
} from "@/lib/sms/client-sms-availability";
import { heldConsentText, HELD_WAITLIST_SMS_NOTICE_LINES } from "@/lib/sms/shared-number-hold";

const studioId = "22222222-2222-4222-8222-222222222222";
const name = "Test Studio";
const identity = (label: string | null) => {
  const chain = {
    select: () => chain,
    eq: () => chain,
    maybeSingle: async () => ({ data: label && { sms_display_name: label, sms_help_contact: "help@example.test" }, error: null }),
  };
  return () => chain;
};
const own = {
  consent: appointmentSmsConsentText(name), waitlistLines: WAITLIST_SMS_NOTICE_LINES, held: false, offered: true,
};
const shared = {
  consent: heldConsentText(name), waitlistLines: HELD_WAITLIST_SMS_NOTICE_LINES, held: true, offered: true,
};
const scope = (mask: number) => ({
  confirmations: Boolean(mask & 1), reminder_24h: Boolean(mask & 2), reminder_2h: Boolean(mask & 4),
});

describe("appointment text offers respect the current studio limits", () => {
  it.each([
    [1, "booking confirmations"],
    [2, "24-hour reminders"],
    [3, "booking confirmations and 24-hour reminders"],
    [4, "2-hour reminders"],
    [5, "booking confirmations and 2-hour reminders"],
    [6, "24-hour reminders and 2-hour reminders"],
    [7, "booking confirmations, 24-hour reminders, and 2-hour reminders"],
  ] as const)("shows exactly the available purposes for choice %i", async (mask, list) => {
    const rpc = vi.fn().mockResolvedValue({ data: scope(mask), error: null });
    const db = { rpc, from: identity(name) } as never;
    const current = await readClientAvailability(db, studioId);
    expect(rpc).toHaveBeenCalledExactlyOnceWith("client_sms_scope", { p_studio_id: studioId });
    const { consent, waitlistLines, offered } = bookingSmsOffer(own, current, name);
    expect(offered).toBe(true);
    expect(waitlistLines).toBeNull();
    expect(consent.availability).toBe(`This studio currently offers only ${list} by text. Changes, cancellations and waitlist texts aren’t included.`);
    const label = `I agree to receive only ${list} by text from Test Studio through Hone.`;
    const archive = [
      `This studio currently offers only ${list} by text. Changes, cancellations and waitlist texts aren’t included.`,
      label,
      "Message frequency varies. Message and data rates may apply. Reply STOP to opt out or HELP for help.",
      "Consent is optional and is not required to book.",
    ].join("\n");
    expect(consent.label).toBe(label);
    expect(consent.version).toBe(`appointment_sms_pilot_v1_${mask}`);
    expect(pilotConsentMask(consent.version)).toBe(mask);
    expect(consentPurposes(consent.version)).toEqual([
      ...(scope(mask).confirmations ? ["appointment_confirmations"] : []),
      ...(scope(mask).reminder_2h || scope(mask).reminder_24h ? ["appointment_reminders"] : []),
    ]);
    expect(smsConsentWording(consent)).toBe(archive);
    expect(matchesPilotReceipt(consent.version, archive)).toBe(true);
    expect(matchesPilotReceipt(consent.version, smsConsentWording(own.consent))).toBe(false);
    expect(matchesPilotReceipt(consent.version, archive + "\n")).toBe(false);
    const shown = smsConsentShown(consent);
    expect(matchingScopedText(current, shown, name)).toEqual(consent);
    expect(matchingScopedText(current, smsConsentShown(own.consent), name)).toBeNull();
    expect(matchingScopedText(current, smsConsentShown({ ...consent, lines: [] }), name)).toBeNull();
    expect(matchingScopedText(current, smsConsentShown({ ...consent, availability: undefined }), name)).toBeNull();
    expect(matchingScopedText(current, smsConsentShown({ ...consent, terms: { ...consent.terms, href: "/old" } }), name)).toBeNull();
    expect(matchingScopedText(current, shown, "Renamed Studio")).toBeNull();
    expect(await smsAvailabilityStillCurrent(db, studioId, consent)).toBe(true);
    for (const changed of [null, "Another Studio", "Test\nStudio"]) {
      const stale = { rpc, from: identity(changed) } as never;
      expect((await readBookingSmsOffer(stale, studioId, own, current)).offered).toBe(false);
      expect(await smsAvailabilityStillCurrent(stale, studioId, consent)).toBe(false);
    }
    rpc.mockResolvedValue({ data: scope(mask === 7 ? 1 : mask + 1), error: null });
    expect(await smsAvailabilityStillCurrent(db, studioId, consent)).toBe(false);
    rpc.mockResolvedValue({ data: "ordinary", error: null });
    expect(await smsAvailabilityStillCurrent(db, studioId, consent)).toBe(false);
    expect(bookingSmsOffer(shared, current, name).offered).toBe(false);
    expect(bookingSmsOffer({ ...own, offered: false }, current, name).offered).toBe(false);
  });

  it.each(["", "a\tb", "a\r\nb", "a\u007fb", "a\u0085b", "a\u2028b", "a\u2029b", "a".repeat(31)])(
    "refuses an unsafe or unresolved pilot sender name %j", (bad) => {
      const wording = { ...own, consent: appointmentSmsConsentText(bad) };
      expect(bookingSmsOffer(wording, scope(3), bad).offered).toBe(false);
      expect(matchingScopedText(scope(3), smsConsentShown(own.consent), bad)).toBeNull();
    },
  );
  it.each(["", "0", "8", "17", "01", " 1", "3 ", "5\n", "2x", "1.0", "4\0"])("refuses a malformed pilot version %j", suffix => {
    const version = "appointment_sms_pilot_v1_" + suffix;
    expect(pilotConsentMask(version)).toBeNull();
    expect(consentPurposes(version)).toEqual([]);
  });

  it("preserves ordinary wording and waitlist choices but never assumes them after incomplete reads", async () => {
    for (const wording of [own, shared]) {
      const current = bookingSmsOffer(wording, "ordinary", name);
      expect(pilotConsentMask(current.consent.version)).toBeNull();
      expect(consentPurposes(current.consent.version)).toEqual(["appointment_confirmations", "appointment_reminders"]);
      expect(smsConsentWording(current.consent)).toBe([wording.consent.label, ...wording.consent.lines].join("\n"));
      expect(current.consent).toBe(wording.consent);
      expect(current.waitlistLines).toBe(wording.waitlistLines);
      expect(smsConsentShown(current.consent)).toBe(`${wording.consent.version} ${wording.consent.label}`);
      for (const data of [null, "unknown", scope(0), { confirmations: true }, { ...scope(7), changes: true }]) {
        const db = { rpc: async () => ({ data, error: null }) } as never;
        const closed = await readClientAvailability(db, studioId);
        expect(bookingSmsOffer(wording, closed, name)).toMatchObject({ offered: false, waitlistLines: null });
        expect(await smsAvailabilityStillCurrent(db, studioId, current.consent)).toBe(false);
      }
    }
  });
});
