import { describe, expect, it, vi } from "vitest";
import {
  appointmentSmsConsentText, smsConsentShown, smsConsentWording, WAITLIST_SMS_NOTICE_LINES,
} from "@/lib/sms/appointment-sms-copy";
import {
  bookingSmsOffer, matchingScopedText, readClientAvailability, smsAvailabilityStillCurrent,
} from "@/lib/sms/client-sms-availability";
import { heldConsentText, HELD_WAITLIST_SMS_NOTICE_LINES } from "@/lib/sms/shared-number-hold";

const studioId = "22222222-2222-4222-8222-222222222222";
const name = "Test Studio";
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
    const db = { rpc } as never;
    const current = await readClientAvailability(db, studioId);
    expect(rpc).toHaveBeenCalledExactlyOnceWith("client_sms_scope", { p_studio_id: studioId });
    const { consent, waitlistLines, offered } = bookingSmsOffer(own, current);
    expect(offered).toBe(true);
    expect(waitlistLines).toBeNull();
    expect(consent.availability).toBe(`This studio currently offers only ${list} by text. Changes, cancellations and waitlist texts aren’t included.`);
    expect(smsConsentWording(consent)).toBe(smsConsentWording(own.consent));
    expect(consent.version).toBe(own.consent.version);
    const shown = smsConsentShown(consent);
    expect(matchingScopedText(current, shown, name)).toEqual(consent);
    expect(matchingScopedText(current, smsConsentShown(own.consent), name)).toBeNull();
    expect(matchingScopedText(current, shown, "Renamed Studio")).toBeNull();
    expect(await smsAvailabilityStillCurrent(db, studioId, consent)).toBe(true);
    rpc.mockResolvedValue({ data: "ordinary", error: null });
    expect(await smsAvailabilityStillCurrent(db, studioId, consent)).toBe(false);
    expect(bookingSmsOffer(shared, current).offered).toBe(false);
    expect(bookingSmsOffer({ ...own, offered: false }, current).offered).toBe(false);
  });

  it("preserves ordinary wording and waitlist choices but never assumes them after incomplete reads", async () => {
    for (const wording of [own, shared]) {
      const current = bookingSmsOffer(wording, "ordinary");
      expect(current.consent).toBe(wording.consent);
      expect(current.waitlistLines).toBe(wording.waitlistLines);
      expect(smsConsentShown(current.consent)).toBe(`${wording.consent.version} ${wording.consent.label}`);
      for (const data of [null, "unknown", scope(0), { confirmations: true }, { ...scope(7), changes: true }]) {
        const db = { rpc: async () => ({ data, error: null }) } as never;
        const closed = await readClientAvailability(db, studioId);
        expect(bookingSmsOffer(wording, closed)).toMatchObject({ offered: false, waitlistLines: null });
        expect(await smsAvailabilityStillCurrent(db, studioId, current.consent)).toBe(false);
      }
    }
  });
});
