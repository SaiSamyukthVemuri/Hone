// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vitest";
import { NewClientWaitlistForm } from "@/app/book/[slug]/NewClientWaitlistForm";
import { PublicBookForm } from "@/app/book/[slug]/PublicBookForm";
import { HELD_WAITLIST_SMS_NOTICE_LINES, heldConsentText } from "@/lib/sms/shared-number-hold";
import { bookingSmsOffer } from "@/lib/sms/client-sms-availability";
import { appointmentSmsConsentText, smsConsentShown, WAITLIST_SMS_NOTICE_LINES } from "@/lib/sms/appointment-sms-copy";
import type { Service } from "@/lib/types/database";

const calls = vi.hoisted(() => ({ book: vi.fn(), join: vi.fn() }));
vi.mock("@/app/book/[slug]/actions", () => ({
  fetchPublicSlotsAction: async () => ({ ok: true, slots: [{ start: "2026-12-13T10:00:00Z", end: "2026-12-13T10:30:00Z", startLabel: "10:00 AM" }] }),
  fetchNextAvailableDateAction: vi.fn(),
  publicBookAppointmentAction: calls.book,
}));
vi.mock("@/app/book/[slug]/signup-actions", () => ({ requestBookingSignupAction: vi.fn() }));
vi.mock("@/app/book/[slug]/waitlist-actions", () => ({ submitNewClientBookingWaitlistAction: calls.join }));
vi.mock("@/app/portal/login/actions", () => ({ requestPortalMagicLinkAction: vi.fn() }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const services: Service[] = [{
  id: "consult", studio_id: "studio", name: "Consultation", modality: "consultation", description: null,
  default_duration_minutes: 30, price_cents: 0, active: true, sort_order: 0, pre_care_instructions: null,
  created_at: "2026-12-12T10:00:00Z", updated_at: "2026-12-12T10:00:00Z",
}];
const TEXT = heldConsentText("Test Studio");

async function mounted(element: React.ReactElement, run: (host: HTMLElement) => Promise<void>) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(element));
    await run(host);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
}
const type = (input: HTMLInputElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});
const press = (host: HTMLElement, name: string) => act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim().includes(name))!.click());
const submit = (host: HTMLElement) => act(async () => host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));

beforeEach(() => {
  calls.book.mockReset().mockResolvedValue({ ok: false, error: "Synthetic booking reply" });
  calls.join.mockReset().mockResolvedValue({ ok: true });
});

it.each([["that texts", TEXT], ["that can't text", null]] as const)("the booking form of a studio %s", async (_name, smsConsentText) => {
  await mounted(createElement(PublicBookForm, {
    slug: "test-studio", studioName: "Test Studio", studioAddress: null, services, stepsFirst: false, smsConsentText,
    defaultDate: "2026-12-13", minDate: "2026-12-13", maxDate: "2026-12-21",
  }), async (host) => {
    await press(host, "I’m a new client");
    await press(host, "10:00 AM");
    const box = host.querySelector<HTMLInputElement>("input[name=sms_consent_checkbox]");
    expect(box !== null).toBe(smsConsentText !== null);
    if (box) {
      expect(host.textContent).toContain(TEXT.label);
      await act(async () => box.click());
    } else expect(host.textContent).not.toMatch(/text me|text messag|STOP/i);
    await submit(host);
    const sent = calls.book.mock.calls[0]![0] as FormData;
    expect([sent.get("sms_consent"), sent.has("sms_consent_version")]).toEqual(smsConsentText ? ["true", true] : ["false", false]);
  });
});

it("shows only the current appointment offer and resets an earlier checkbox without losing booking progress", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const offer = (confirmations: boolean) => bookingSmsOffer({
    consent: appointmentSmsConsentText("Test Studio"), waitlistLines: WAITLIST_SMS_NOTICE_LINES, offered: true, held: false,
  }, { confirmations, reminder_24h: false, reminder_2h: !confirmations }, "Test Studio");
  const render = (confirmations: boolean) => act(async () => {
    const { consent, waitlistLines } = offer(confirmations);
    root.render(createElement(PublicBookForm, {
      slug: "test-studio", studioName: "Test Studio", studioAddress: null, services, stepsFirst: false,
      smsConsentText: consent, waitlistSmsLines: waitlistLines,
      defaultDate: "2026-12-13", minDate: "2026-12-13", maxDate: "2026-12-21",
    }));
  });
  try {
    await render(true);
    await press(host, "I’m a new client");
    await press(host, "10:00 AM");
    const box = () => host.querySelector<HTMLInputElement>("input[name=sms_consent_checkbox]")!;
    expect(host.textContent).toContain("only booking confirmations by text.");
    expect(host.textContent).toContain(offer(true).consent.label);
    expect(box().checked).toBe(false);
    await act(async () => box().click());
    expect(box().checked).toBe(true);
    await render(false);
    expect(box().checked).toBe(false);
    expect(host.textContent).toContain("only 2-hour reminders by text.");
    expect(host.textContent).toContain("I agree to receive only 2-hour reminders by text from Test Studio through Hone.");
    expect(host.textContent).not.toContain("requested waitlist notifications");
    await act(async () => box().click());
    await submit(host);
    expect(calls.book).toHaveBeenCalledOnce();
    const sent = calls.book.mock.calls[0]![0] as FormData;
    expect(sent.get("sms_consent")).toBe("true");
    expect(sent.get("sms_consent_version")).toBe(smsConsentShown(offer(false).consent));
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it.each([["that texts", HELD_WAITLIST_SMS_NOTICE_LINES], ["that can't text", null]] as const)("the waitlist form of a studio %s", async (_name, smsLines) => {
  await mounted(createElement(NewClientWaitlistForm, { slug: "test-studio", studioName: "Test Studio", smsLines, onContinueAsExistingClient: () => {} }), async (host) => {
    for (const [name, value] of [["name", "Synthetic Person"], ["email", "person@example.test"], ["phone", "416 555 0142"]] as const) await type(host.querySelector<HTMLInputElement>(`input[name=${name}]`)!, value);
    expect(host.querySelector("[data-testid=waitlist-sms-question]") !== null).toBe(smsLines !== null);
    await submit(host);
    if (smsLines) {
      expect(calls.join, "an unanswered question is never read as an answer").not.toHaveBeenCalled();
      expect(host.textContent).toContain("Please choose Yes or No for text messages.");
      await act(async () => host.querySelector<HTMLInputElement>("input[type=radio][value=yes]")!.click());
      await submit(host);
    } else expect(host.textContent).not.toMatch(/text messag|STOP/i);
    expect(calls.join).toHaveBeenCalledOnce();
    expect((calls.join.mock.calls[0]![0] as FormData).get("sms_consent_answer")).toBe(smsLines ? "yes" : "no");
  });
});
