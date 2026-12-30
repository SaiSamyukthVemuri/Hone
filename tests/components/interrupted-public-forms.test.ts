// @vitest-environment jsdom
import { act, createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DemoForm } from "@/app/_components/DemoForm";
import { WaitlistForm } from "@/app/_components/WaitlistForm";
import { PortalLoginForm } from "@/app/portal/login/LoginForm";
import { PortalReplyForm } from "@/app/portal/PortalReplyForm";
import { CancelForm } from "@/app/cancel/[token]/CancelForm";
import { RescheduleForm } from "@/app/reschedule/[token]/RescheduleForm";
import { NewClientWaitlistForm } from "@/app/book/[slug]/NewClientWaitlistForm";
import { field, leavePage, page, press, send, startAfter } from "@/tests/helpers/slow-page";

const submit = vi.hoisted(() => vi.fn());
const availability = vi.hoisted(() => ({ slots: vi.fn(), next: vi.fn() }));
vi.mock("@/lib/analytics/public-event", () => ({ trackPublicEvent: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/app/actions/demo", () => ({ submitDemoRequest: submit }));
vi.mock("@/app/actions/waitlist", () => ({ submitWaitlistEntry: submit }));
vi.mock("@/app/book/[slug]/waitlist-actions", () => ({ submitNewClientBookingWaitlistAction: submit }));
vi.mock("@/app/portal/login/actions", () => ({ requestPortalMagicLinkAction: submit }));
vi.mock("@/app/portal/portal-message-actions", () => ({ createPortalMessageReplyAction: submit }));
vi.mock("@/app/cancel/[token]/actions", () => ({ publicCancelAppointmentAction: submit }));
vi.mock("@/app/reschedule/[token]/actions", () => ({
  rescheduleAppointmentViaTokenAction: submit,
  fetchRescheduleSlotsAction: availability.slots,
  fetchNextAvailableDateForRescheduleAction: availability.next,
}));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Element.prototype.scrollIntoView ??= () => {};
  submit.mockReset();
  availability.next.mockReset();
  availability.slots.mockReset().mockResolvedValue({ ok: true, slots: [
    { start: "2030-01-07T15:00:00Z", end: "2030-01-07T15:30:00Z", startLabel: "10:00 am" },
  ] });
});
afterEach(async () => {
  await leavePage();
  vi.unstubAllGlobals();
});

async function fill(selector: string, value: string) {
  const box = field(selector);
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), "value")!.set!.call(box, value);
  await act(async () => { box.dispatchEvent(new Event("input", { bubbles: true })); });
}

const email = "client@example.test";
const policy = { token: "test", requiresAcknowledgement: false, presentedPolicyHash: "policy" };
const reschedule = () => createElement(RescheduleForm, {
  ...policy, durationMinutes: 30, studioTimezone: "America/Toronto", studioPublicBookingHorizonMonths: 3,
});

it.each([
  { reason: "connection lost", fail: () => availability.slots.mockRejectedValueOnce(new TypeError("Failed to fetch")) },
  { reason: "read refused", fail: () => availability.slots.mockResolvedValueOnce({ ok: false, error: "Could not read" }) },
])("never presents a failed reschedule read as no availability ($reason)", async ({ fail }) => {
  fail();
  await startAfter(reschedule());
  expect(field('[role="alert"]').textContent).toMatch(/connection|could not read/i);
  expect(page().textContent).not.toContain("No availability");
  expect(page().textContent).not.toContain("10:00 am");
  expect(page().textContent).not.toContain("Next available");
  await press("Retry times");
  expect(availability.slots).toHaveBeenCalledTimes(2);
  expect(availability.slots.mock.calls[0]).toEqual(availability.slots.mock.calls[1]);
  expect(page().querySelector('[role="alert"]')).toBeNull();
  expect(page().textContent).toContain("10:00 am");
  expect(submit).not.toHaveBeenCalled();
});

it("distinguishes an interrupted forward search from an exhausted booking window", async () => {
  availability.slots.mockResolvedValueOnce({ ok: true, slots: [] });
  availability.next.mockRejectedValueOnce(new Error("An unexpected response was received from the server."))
    .mockResolvedValueOnce({ ok: true, date: null });
  await startAfter(reschedule());
  await press("Next available");
  expect(field('[role="alert"]').textContent).toMatch(/connection/i);
  expect(page().textContent).not.toContain("No availability within");
  await press("Next available");
  expect(availability.next).toHaveBeenCalledTimes(2);
  expect(page().textContent).toContain("No availability within");
  expect(page().querySelector('[role="alert"]')).toBeNull();
  expect(submit).not.toHaveBeenCalled();
});

const cases = [
  ["walkthrough", createElement(DemoForm), async () => {
    await fill("#demo-name", "Avery");
    await fill("#demo-email", email);
    await fill("#demo-notes", "A long story. ".repeat(30000));
  }],
  ["early access", createElement(WaitlistForm), () => fill("input", email)],
  ["portal login", createElement(PortalLoginForm, {}), () => fill("input", email)],
  ["reply", createElement(PortalReplyForm, { messageId: "m", studioName: "Studio", replyCount: 0 }),
    () => fill("textarea", "Keep this draft")],
  ["cancellation", createElement(CancelForm, { ...policy, freeConsultationWaitlistOnly: false,
    waitlistBookingSlug: null, rescheduleEnabled: true, portalHref: null }), () => fill("textarea", "Away")],
  ["reschedule", createElement(RescheduleForm, { ...policy, durationMinutes: 30,
    studioTimezone: "America/Toronto", studioPublicBookingHorizonMonths: 3 }), () => press("10:00 am")],
  ["consultation waitlist", createElement(NewClientWaitlistForm, {
    slug: "studio", studioName: "Studio", onContinueAsExistingClient: vi.fn(),
  }), async () => {
    await fill("input[type=text]", "Avery");
    await fill("input[type=email]", email);
    await fill("input[type=tel]", "4165550100");
    await act(async () => field("input[type=radio]").click());
  }],
] as const;

it.each(cases)("%s keeps the draft after losing the response and sends it again only on request", async (_, form, prepare) => {
  submit.mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValueOnce({ ok: false, error: "Back online" });
  await startAfter(form);
  await prepare();
  await send();
  expect(submit).toHaveBeenCalledOnce();
  expect(field('[role="alert"]').textContent).toMatch(/connection/i);
  expect(page().querySelector('button[type=submit]:disabled')).toBeNull();
  await send();
  expect(submit).toHaveBeenCalledTimes(2);
  const payloads = submit.mock.calls.map(([value]) => value instanceof FormData ? Object.fromEntries(value) : value);
  expect(payloads[1]).toEqual(payloads[0]);
  expect(field('[role="alert"]').textContent).toBe("Back online");
});

it.each(cases)("%s ignores another submit before the controls are disabled", async (_, form, prepare) => {
  const request = Promise.withResolvers<{ ok: false; error: string }>();
  submit.mockReturnValue(request.promise);
  await startAfter(form);
  await prepare();
  const element = field<HTMLFormElement>("form");
  await act(async () => {
    element.requestSubmit();
    element.requestSubmit();
  });
  const count = submit.mock.calls.length;
  await act(async () => request.resolve({ ok: false, error: "Try again" }));
  expect(count).toBe(1);
});

it.each(cases)("%s ignores another submit while waiting for the first", async (_, form, prepare) => {
  const request = Promise.withResolvers<{ ok: false; error: string }>();
  submit.mockReturnValue(request.promise);
  await startAfter(form);
  await prepare();
  await send();
  await send();
  const count = submit.mock.calls.length;
  const editable = page().querySelector("textarea:not(:disabled):not([readonly]), input[type=email]:not(:disabled):not([readonly])");
  await act(async () => request.resolve({ ok: false, error: "Try again" }));
  expect(count).toBe(1);
  expect(editable).toBeNull();
});
