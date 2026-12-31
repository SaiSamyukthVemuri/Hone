// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { PublicBookForm } from "@/app/book/[slug]/PublicBookForm";
import type { Service } from "@/lib/types/database";

const calls = vi.hoisted(() => ({ book: vi.fn(), slots: vi.fn(), signup: vi.fn(), link: vi.fn() }));
vi.mock("@/app/book/[slug]/actions", () => ({
  publicBookAppointmentAction: calls.book,
  fetchPublicSlotsAction: calls.slots,
  fetchNextAvailableDateAction: vi.fn(),
}));
vi.mock("@/app/book/[slug]/waitlist-actions", () => ({ submitNewClientBookingWaitlistAction: vi.fn() }));
vi.mock("@/app/portal/login/actions", () => ({ requestPortalMagicLinkAction: calls.link }));
vi.mock("@/app/book/[slug]/signup-actions", () => ({ requestBookingSignupAction: calls.signup }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const service: Service = {
  id: "consult", studio_id: "studio", name: "Consultation", modality: "consultation", description: null,
  default_duration_minutes: 30, price_cents: 0, active: true, sort_order: 0, pre_care_instructions: null,
  created_at: "2026-12-12T10:00:00Z", updated_at: "2026-12-12T10:00:00Z",
};

it.each([
  { stepsFirst: false, kind: "booking", failure: new TypeError("Failed to fetch") },
  { stepsFirst: true, kind: "signup link", failure: new Error("An unexpected response was received from the server.") },
])("makes an interrupted $kind explicit, preserves details and never resends automatically", async ({ stepsFirst, failure }) => {
  vi.resetAllMocks();
  const action = stepsFirst ? calls.signup : calls.book;
  const other = stepsFirst ? calls.book : calls.signup;
  action.mockRejectedValueOnce(failure).mockResolvedValueOnce({ ok: false, error: "Synthetic refusal" });
  calls.slots.mockResolvedValue({
    ok: true, slots: [{ start: "2026-12-13T10:00:00Z", end: "2026-12-13T10:30:00Z", startLabel: "10:00 AM" }],
  });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const render = (services: Service[]) => root.render(createElement(PublicBookForm, {
    slug: "test-studio", studioName: "Test Studio", studioAddress: null, services, stepsFirst,
    defaultDate: "2026-12-13", minDate: "2026-12-13", maxDate: "2026-12-21",
  }));
  const button = (label: RegExp) => [...host.querySelectorAll("button")].find((item) => label.test(item.textContent ?? ""))!;
  try {
    await act(async () => render([service]));
    await act(async () => button(/new client/i).click());
    await act(async () => button(/^10:00 AM$/).click());
    await act(async () => {
      for (const [selector, value] of [["input[required]:not([type])", "Test Client"], ["input[type=email]", "client@example.test"], ["input[type=tel]", "4165550142"]]) {
        const input = host.querySelector<HTMLInputElement>(selector)!;
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    const submit = button(stepsFirst ? /continue with email/i : /book appointment/i);
    await act(async () => { submit.click(); submit.click(); });
    expect(action).toHaveBeenCalledTimes(1);
    expect(other).not.toHaveBeenCalled();
    const alert = host.querySelector('[data-testid="booking-error"]');
    expect(alert?.textContent).toMatch(stepsFirst ? /check your inbox/i : /check your appointment/i);
    expect(alert?.textContent).not.toMatch(/failed to fetch|unexpected response/i);
    expect(host.querySelector<HTMLInputElement>("input[type=email]")?.value).toBe("client@example.test");
    expect(host.textContent).not.toContain("Your appointment is booked");
    await act(async () => render([{ ...service }]));
    expect(action).toHaveBeenCalledTimes(1);
    expect(alert?.textContent).toMatch(stepsFirst ? /check your inbox/i : /check your appointment/i);
    await act(async () => submit.click());
    expect(action).toHaveBeenCalledTimes(1);
    expect(alert?.textContent).toMatch(/pick a time first/i);
    await act(async () => button(/^10:00 AM$/).click());
    await act(async () => submit.click());
    expect(action).toHaveBeenCalledTimes(2);
    expect(alert?.textContent).toContain("Synthetic refusal");
    if (stepsFirst) expect(alert?.textContent).toBe("Synthetic refusal");
    else expect(alert?.textContent).toMatch(/earlier attempt may have gone through.*before choosing another time/i);
    const payload = (index: number) => Array.from((action.mock.calls[index]![0] as FormData).entries());
    expect(payload(1)).toEqual(payload(0));
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("double pressing and refreshing the service props sends one booking and no new availability read", async () => {
  vi.resetAllMocks();
  calls.slots.mockResolvedValue({
    ok: true, slots: [{ start: "2026-12-13T10:00:00Z", end: "2026-12-13T10:30:00Z", startLabel: "10:00 AM" }],
  });
  let resolveBooking!: (value: unknown) => void;
  calls.book.mockReturnValue(new Promise((resolve) => { resolveBooking = resolve; }));
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const render = (services: Service[]) => root.render(createElement(PublicBookForm, {
    slug: "test-studio", studioName: "Test Studio", studioAddress: null, services,
    defaultDate: "2026-12-13", minDate: "2026-12-13", maxDate: "2026-12-21",
  }));
  const button = (label: RegExp) => [...host.querySelectorAll("button")].find((item) => label.test(item.textContent ?? ""))!;
  try {
    await act(async () => render([service]));
    await act(async () => button(/new client/i).click());
    await act(async () => button(/^10:00 AM$/).click());
    await act(async () => {
      for (const [selector, value] of [["input[required]:not([type])", "Test Client"], ["input[type=email]", "client@example.test"], ["input[type=tel]", "4165550142"]]) {
        const input = host.querySelector<HTMLInputElement>(selector)!;
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    const availableReads = calls.slots.mock.calls.length;
    await act(async () => {
      const submit = button(/book appointment/i);
      submit.click();
      submit.click();
    });
    expect(calls.book).toHaveBeenCalledOnce();
    expect(host.querySelector("input[type=email]")?.matches(":disabled")).toBe(true);
    await act(async () => {
      resolveBooking({ ok: true, manageUrl: "/manage/test", confirmationEmailStatus: "sent", selfService: { cancellation: true, reschedule: true } });
      render([{ ...service }]);
    });
    expect(host.textContent).toContain("Your appointment is booked");
    expect(calls.book).toHaveBeenCalledOnce();
    expect(calls.slots).toHaveBeenCalledTimes(availableReads);
    calls.link.mockResolvedValue({ ok: true, message: "Link requested" });
    await act(async () => {
      const link = button(/email me a secure portal link/i);
      link.click();
      link.click();
    });
    expect(calls.link).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain("Link requested");
    expect(calls.book).toHaveBeenCalledOnce();
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
