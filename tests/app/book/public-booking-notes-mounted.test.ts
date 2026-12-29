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

it.each([true, false])("collects appointment details only at the step that saves them (V6 enabled: %s)", async (stepsFirst) => {
  calls.signup.mockClear().mockResolvedValue({ ok: true, message: "Check your email" });
  calls.book.mockClear().mockResolvedValue({ ok: false, error: "Synthetic booking reply" });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(PublicBookForm, {
      slug: "test-studio", studioName: "Test Studio", studioAddress: null, services, stepsFirst,
      defaultDate: "2026-12-13", minDate: "2026-12-13", maxDate: "2026-12-21",
    })));
    const buttons = () => [...host.querySelectorAll("button")];
    await act(async () => buttons().find((button) => button.textContent?.includes("I’m a new client"))!.click());
    const fields = host.querySelectorAll("textarea");
    expect(fields).toHaveLength(stepsFirst ? 0 : 2);
    if (stepsFirst) {
      expect(host.textContent).toContain("You can add treatment areas and a note after verifying your email.");
    } else {
      expect(host.textContent).toContain("What areas are you wanting treated?");
      expect(host.textContent).toContain("Anything else?");
      const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      await act(async () => {
        for (const [field, value] of [[fields[0], "Chin"], [fields[1], "Synthetic note"]] as const) {
          setValue.call(field, value);
          field.dispatchEvent(new Event("input", { bubbles: true }));
        }
      });
    }
    await act(async () => {
      buttons().find((button) => button.textContent?.trim() === "10:00 AM")!.click();
    });
    await act(async () => host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    const [submission, otherAction] = stepsFirst ? [calls.signup, calls.book] : [calls.book, calls.signup];
    expect(submission).toHaveBeenCalledOnce();
    expect(otherAction).not.toHaveBeenCalled();
    const payload = submission.mock.calls[0][0] as FormData;
    expect(payload.get("notes")).toBe(stepsFirst ? null : "Areas: Chin\nNotes: Synthetic note");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("never commits another service’s previous availability result after the service changes", async () => {
  const { Profiler } = await import("react");
  const { fetchNextAvailableDateAction } = await import("@/app/book/[slug]/actions");
  vi.mocked(fetchNextAvailableDateAction).mockResolvedValueOnce({ ok: true, date: "2026-12-15" });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const backVisible = () => host.textContent?.includes("Back to previous result");
  const stale: string[] = [];
  const onRender = () => {
    const selected = host.querySelector("select")?.value;
    if (selected === "other" && backVisible()) stale.push(selected);
  };
  try {
    await act(async () => root.render(createElement(Profiler, { id: "services", onRender }, createElement(PublicBookForm, {
      slug: "test-studio", studioName: "Test Studio", studioAddress: null,
      services: [...services, { ...services[0], id: "other", name: "Other consultation" }],
      defaultDate: "2026-12-13", minDate: "2026-12-13", maxDate: "2026-12-21",
    }))));
    const click = async (text: string) => act(async () => {
      [...host.querySelectorAll("button")].find(button => button.textContent?.includes(text))!.click();
    });
    await click("I’m a new client");
    await click("Next available");
    expect(backVisible()).toBe(true);
    const select = host.querySelector("select")!;
    await act(async () => {
      select.value = "other";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(select.value).toBe("other");
    expect(backVisible()).toBe(false);
    expect(stale).toEqual([]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
