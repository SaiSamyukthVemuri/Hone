// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { PublicBookForm } from "@/app/book/[slug]/PublicBookForm";
import type { Service } from "@/lib/types/database";

const calls = vi.hoisted(() => ({ signup: vi.fn(), book: vi.fn() }));
vi.mock("@/app/book/[slug]/actions", () => ({
  fetchPublicSlotsAction: async () => ({ ok: true, slots: [{ start: "2026-12-13T10:00:00Z", end: "2026-12-13T10:30:00Z", startLabel: "10:00 AM" }] }),
  fetchNextAvailableDateAction: vi.fn(),
  publicBookAppointmentAction: calls.book,
}));
vi.mock("@/app/book/[slug]/signup-actions", () => ({ requestBookingSignupAction: calls.signup }));
vi.mock("@/app/book/[slug]/waitlist-actions", () => ({ submitNewClientBookingWaitlistAction: vi.fn() }));
vi.mock("@/app/portal/login/actions", () => ({ requestPortalMagicLinkAction: vi.fn() }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const services: Service[] = [{
  id: "consult", studio_id: "studio", name: "Consultation", modality: "consultation", description: null,
  default_duration_minutes: 30, price_cents: 0, active: true, sort_order: 0, pre_care_instructions: null,
  created_at: "2026-12-12T10:00:00Z", updated_at: "2026-12-12T10:00:00Z",
}];

const SIGNUP_LINK_FIELDS = ["submission_id", "slug", "email", "name", "phone", "service_id", "starts_at"];

it("the V6 sign-up step asks only for what the sign-up link keeps (QA-P8-02)", async () => {
  calls.signup.mockClear().mockResolvedValue({ ok: true, message: "Check your email" });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(PublicBookForm, {
      slug: "test-studio", studioName: "Test Studio", studioAddress: null, services, stepsFirst: true,
      defaultDate: "2026-12-13", minDate: "2026-12-13", maxDate: "2026-12-21",
    })));
    const buttons = () => [...host.querySelectorAll("button")];
    await act(async () => buttons().find((b) => b.textContent?.includes("I’m a new client"))!.click());

    const checkboxes = [...host.querySelectorAll<HTMLInputElement>("input[type=checkbox]")];
    const referral = host.querySelector("select[name=referral_source]");
    const shown = {
      textReminderConsent: checkboxes.some((c) => c.name === "sms_consent_checkbox"),
      adMeasurementConsent: host.textContent?.includes("help this studio measure ad performance") ?? false,
      referralSource: referral != null,
    };
    expect(shown, "choices the client makes here are discarded by the sign-up link").toEqual({
      textReminderConsent: false,
      adMeasurementConsent: false,
      referralSource: false,
    });

    await act(async () => buttons().find((b) => b.textContent?.trim() === "10:00 AM")!.click());
    await act(async () => host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(calls.signup).toHaveBeenCalledOnce();
    const payload = calls.signup.mock.calls[0][0] as FormData;
    expect(payload.get("submission_id")).toEqual(expect.any(String));
    const extra = [...payload.keys()].filter((k) => !SIGNUP_LINK_FIELDS.includes(k) && k !== "client_type");
    expect(extra, "fields sent to the sign-up action that it never stores").toEqual([]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
