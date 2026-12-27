// @vitest-environment jsdom
import { act, createElement as h, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CASES, freezeNow, instant, actAsBrowser, actAsServer } from "../../helpers/browser-clock";
import type { Service } from "@/lib/types/database";

const server = vi.hoisted(() => ({ slots: [] as object[], summary: {} as Record<string, unknown>, book: vi.fn(), move: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));
vi.mock("@/app/book/[slug]/actions", () => ({
  fetchPublicSlotsAction: async () => ({ ok: true, slots: server.slots }), fetchNextAvailableDateAction: vi.fn(), publicBookAppointmentAction: server.book,
}));
vi.mock("@/app/book/[slug]/signup-actions", () => ({ requestBookingSignupAction: vi.fn() }));
vi.mock("@/app/book/[slug]/waitlist-actions", () => ({ submitNewClientBookingWaitlistAction: vi.fn() }));
vi.mock("@/app/portal/login/actions", () => ({ requestPortalMagicLinkAction: vi.fn() }));
vi.mock("@/app/reschedule/[token]/actions", () => ({
  fetchAppointmentForRescheduleAction: async () => ({ ok: true, summary: server.summary }),
  fetchRescheduleSlotsAction: async () => ({ ok: true, slots: server.slots }),
  fetchNextAvailableDateForRescheduleAction: vi.fn(),
  rescheduleAppointmentViaTokenAction: server.move,
}));
vi.mock("@/app/manage/[token]/actions", () => ({ fetchAppointmentForManageAction: async () => ({ ok: true, summary: server.summary }) }));
vi.mock("@/app/cancel/[token]/actions", () => ({
  fetchAppointmentForCancelAction: async () => ({ ok: true, summary: server.summary }), cancelAppointmentViaTokenAction: vi.fn(),
}));

const { PublicBookForm } = await import("@/app/book/[slug]/PublicBookForm");
const { default: ReschedulePage } = await import("@/app/reschedule/[token]/page");
const { default: ManagePage } = await import("@/app/manage/[token]/page");
const { default: CancelPage } = await import("@/app/cancel/[token]/page");

const services = [{ id: "consult", studio_id: "studio", name: "Consultation", modality: "consultation", default_duration_minutes: 45, price_cents: 0, active: true, sort_order: 0 }] as Service[];
let host: HTMLDivElement;
let root: Root;
const press = (label: string) => act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent?.includes(label))!.click());
const submit = () => act(async () => { host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  freezeNow();
  server.book.mockReset().mockResolvedValue({ ok: false, error: "Taken" });
  server.move.mockReset().mockResolvedValue({ ok: false, error: "Taken" });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  actAsServer();
  vi.useRealTimers();
});

describe.each(CASES)("a client in Tokyo books in $tz on $day, clock rules $browser", ({ tz, day, offset, believed }) => {
  const at = (time: string) => instant(day, time, offset);
  async function show(page: ReactElement) {
    actAsBrowser(tz, believed, "Asia/Tokyo");
    await act(async () => root.render(page));
  }
  beforeEach(() => {
    server.slots = [{ start: at("10:20"), end: at("11:05"), startLabel: "10:20 AM" }];
    server.summary = {
      serviceName: "Treatment", startsAt: at("14:10"), studioName: "Studio", studioTimezone: tz, status: "confirmed", durationMinutes: 45,
      cancellationPolicyText: null, noShowPolicyText: null, freeConsultationWaitlistOnly: false, rescheduleEnabled: true, cancellationEnabled: true,
      studioPublicBookingHorizonMonths: 12, presentedPolicyHash: null, portalHref: null, waitlistBookingSlug: null,
    };
  });
  const params = Promise.resolve({ token: "token" });

  it("sends the offered time that was pressed, from booking and from rescheduling", async () => {
    await show(h(PublicBookForm, { slug: "s", studioName: "Studio", studioAddress: null, services, defaultDate: day, minDate: "2026-12-22", maxDate: "2027-12-22" }));
    await press("I’m a new client");
    await press("10:20 AM");
    await submit();
    expect(server.book.mock.calls.map(([fd]) => fd.get("starts_at"))).toEqual([at("10:20")]);

    actAsServer();
    await show(await ReschedulePage({ params }));
    await press("10:20 AM");
    await submit();
    expect(server.move.mock.calls.map(([fd]) => fd.get("starts_at"))).toEqual([at("10:20")]);
  });

  it("shows the visit at the studio's hour on the manage, cancel and reschedule pages", async () => {
    for (const Page of [ManagePage, CancelPage, ReschedulePage]) {
      actAsServer();
      await show(await Page({ params }));
      expect(host.textContent).toContain("2:10 PM");
    }
  });
});
