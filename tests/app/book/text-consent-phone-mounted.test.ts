// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { PublicBookForm } from "@/app/book/[slug]/PublicBookForm";
import { NewClientWaitlistForm } from "@/app/book/[slug]/NewClientWaitlistForm";
import {
  SMS_CONSENT_ANSWER_FIELD,
  SMS_CONSENT_ANSWER_NO,
  SMS_CONSENT_ANSWER_YES,
} from "@/lib/waitlist/prospect-sms-consent";
import { NEW_CLIENT_WAITLIST_SMS_ANSWER_REQUIRED } from "@/lib/waitlist/signup-contact";
import type { Service } from "@/lib/types/database";

const calls = vi.hoisted(() => ({ join: vi.fn(), signup: vi.fn(), book: vi.fn() }));
vi.mock("@/app/book/[slug]/actions", () => ({
  fetchPublicSlotsAction: async () => ({ ok: true, slots: [{ start: "2026-12-13T10:00:00Z", end: "2026-12-13T10:30:00Z", startLabel: "10:00 AM" }] }),
  fetchNextAvailableDateAction: vi.fn(),
  publicBookAppointmentAction: calls.book,
}));
vi.mock("@/app/book/[slug]/signup-actions", () => ({ requestBookingSignupAction: calls.signup }));
vi.mock("@/app/book/[slug]/waitlist-actions", () => ({ submitNewClientBookingWaitlistAction: calls.join }));
vi.mock("@/app/portal/login/actions", () => ({ requestPortalMagicLinkAction: vi.fn() }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const services: Service[] = [{
  id: "consult", studio_id: "studio", name: "Consultation", modality: "consultation", description: null,
  default_duration_minutes: 30, price_cents: 0, active: true, sort_order: 0, pre_care_instructions: null,
  created_at: "2026-12-12T10:00:00Z", updated_at: "2026-12-12T10:00:00Z",
}];


const original = "+14165550156";
const other = "+16475550157";

async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(input.value).toBe(value);
}

async function submit(host: HTMLElement) {
  await act(async () => {
    host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

it.each([false, true])("booking drops an old opt-in and accepts a fresh one only if selected (reconfirmed: %s)", async (reconfirmed) => {
  calls.book.mockClear().mockResolvedValue({ ok: false, error: "Synthetic response" });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(PublicBookForm, {
      slug: "test-studio", studioName: "Test Studio", studioAddress: null, services, stepsFirst: false,
      defaultDate: "2026-12-13", minDate: "2026-12-13", maxDate: "2026-12-21",
    })));
    const buttons = () => [...host.querySelectorAll("button")];
    await act(async () => buttons().find((button) => button.textContent?.includes("I’m a new client"))!.click());
    await act(async () => buttons().find((button) => button.textContent?.trim() === "10:00 AM")!.click());
    const phone = host.querySelector<HTMLInputElement>('input[type="tel"]')!;
    const consent = host.querySelector<HTMLInputElement>('input[name="sms_consent_checkbox"]')!;
    await type(phone, original);
    expect(consent.checked).toBe(false);
    await act(async () => consent.click());
    await type(host.querySelector<HTMLInputElement>('input[type="email"]')!, "client@example.test");
    expect(consent.checked).toBe(true);
    await type(phone, other);
    expect(consent.checked).toBe(false);
    // Restoring the previous value must not restore the answer.
    await type(phone, original);
    expect(consent.checked).toBe(false);
    await type(phone, other);
    if (reconfirmed) await act(async () => consent.click());
    await submit(host);
    expect(calls.book).toHaveBeenCalledOnce();
    const sent: FormData = calls.book.mock.calls[0][0];
    expect(sent.get("phone")).toBe(other);
    expect(sent.get("sms_consent")).toBe(String(reconfirmed));
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it.each([SMS_CONSENT_ANSWER_YES, SMS_CONSENT_ANSWER_NO])("waitlist requires a fresh answer for the new destination after %s", async (initial) => {
  calls.join.mockClear().mockResolvedValue({ ok: false, error: "Synthetic response" });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(NewClientWaitlistForm, {
      slug: "test-studio", studioName: "Test Studio", onContinueAsExistingClient: vi.fn(),
    })));
    const phone = host.querySelector<HTMLInputElement>('input[type="tel"]')!;
    const answer = (value: string) => [...host.querySelectorAll<HTMLInputElement>('input[type="radio"]')]
      .find((input) => input.name === SMS_CONSENT_ANSWER_FIELD && input.value === value)!;
    await type(phone, original);
    await act(async () => answer(initial).click());
    await type(host.querySelector<HTMLInputElement>('input[type="email"]')!, "client@example.test");
    expect(answer(initial).checked).toBe(true);
    await type(phone, other);
    expect(answer(SMS_CONSENT_ANSWER_YES).checked).toBe(false);
    expect(answer(SMS_CONSENT_ANSWER_NO).checked).toBe(false);
    await submit(host);
    expect(calls.join).not.toHaveBeenCalled();
    expect(host.textContent).toContain(NEW_CLIENT_WAITLIST_SMS_ANSWER_REQUIRED);
    const fresh = initial === SMS_CONSENT_ANSWER_YES ? SMS_CONSENT_ANSWER_NO : SMS_CONSENT_ANSWER_YES;
    await act(async () => answer(fresh).click());
    await submit(host);
    expect(calls.join).toHaveBeenCalledOnce();
    const sent: FormData = calls.join.mock.calls[0][0];
    expect(sent.get("phone")).toBe(other);
    expect(sent.get(SMS_CONSENT_ANSWER_FIELD)).toBe(fresh);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
