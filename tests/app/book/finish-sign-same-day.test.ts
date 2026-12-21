// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FinishSign } from "@/app/book/[slug]/visit/finish/FinishSign";

const calls = vi.hoisted(() => ({ finish: vi.fn(), release: vi.fn(), push: vi.fn() }));
vi.mock("@/app/book/[slug]/visit/finish/actions", () => ({ finishBookingAction: calls.finish }));
vi.mock("@/app/intake/[token]/actions", () => ({ saveIntakeStepAction: vi.fn(), submitIntakeAction: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: calls.push }) }));
vi.mock("@/app/portal/rebook-actions", () => ({ releasePortalHoldAction: calls.release }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const WARNING = {
  ok: false,
  code: "same_day",
  error: "fallback",
  sameDay: {
    localDate: "2030-06-04",
    timezone: "America/Toronto",
    proposed: { startsAt: "2030-06-04T14:00:00.000Z", durationMinutes: 45 },
    existing: [{ startsAt: "2030-06-04T19:00:00.000Z", durationMinutes: 30 }],
    ack: "synthetic-ack",
  },
};

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const button = (text: string) => [...document.querySelectorAll("button")].filter((b) => b.textContent?.trim() === text).at(-1)!;
const confirmButton = () => button("Sign & confirm booking") ?? button("Confirm booking");

beforeEach(async () => {
  calls.finish.mockReset();
  calls.release.mockReset().mockResolvedValue({ ok: true });
  calls.push.mockReset();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(createElement(FinishSign, {
    holdId: "hold-1",
    hold: { slug: "synthetic-studio", title: "Synthetic treatment", when: "Tue, Jun 4", expiresAt: new Date(Date.now() + 600_000).toISOString() },
    intake: null,
    consents: [],
    policy: null,
    clientName: "Synthetic Client",
    reminders: null,
    dueLine: "Nothing due today.",
  })));
  const accuracy = host.querySelector<HTMLInputElement>("#finish-accuracy")!;
  await act(async () => accuracy.click());
  // Kappa compose: with #2299, a visit with no consent forms has no signature field and confirms as "Confirm booking".
  const signature = host.querySelector<HTMLInputElement>("#finish-signature");
  if (signature) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(signature, "Synthetic Client");
      signature.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it("HON-301: shows both appointments, and Keep both confirms with the acknowledgement", async () => {
  calls.finish.mockResolvedValueOnce(WARNING).mockResolvedValueOnce({ ok: true, appointmentId: "a", manageUrl: "/manage/x", startsAt: "2030-06-04T14:00:00.000Z", serviceName: "Synthetic treatment", confirmationEmail: null, confirmationEmailStatus: "sent", selfService: { cancellation: true, reschedule: true } });
  await act(async () => confirmButton().click());
  const warning = document.querySelector('[data-testid="same-day-warning"]')!;
  expect(warning.textContent).toContain("10:00 AM · 45 min");
  expect(warning.textContent).toContain("3:00 PM · 30 min");
  expect(host.textContent).not.toContain("fallback");
  await act(async () => button("Keep both appointments").click());
  expect((calls.finish.mock.calls[0][0] as FormData).get("same_day_ack")).toBeNull();
  expect((calls.finish.mock.calls[1][0] as FormData).get("same_day_ack")).toBe("synthetic-ack");
  expect(document.querySelector('[data-testid="same-day-warning"]')).toBeNull();
});

it("HON-301: Choose another time releases the hold and returns to the time picker", async () => {
  calls.finish.mockResolvedValueOnce(WARNING);
  await act(async () => confirmButton().click());
  await act(async () => button("Choose another time").click());
  expect((calls.release.mock.calls[0][0] as FormData).get("holdId")).toBe("hold-1");
  expect(calls.push).toHaveBeenCalledWith("/book/synthetic-studio/visit");
  expect(calls.finish).toHaveBeenCalledTimes(1);
});
