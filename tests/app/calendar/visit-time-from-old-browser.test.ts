// @vitest-environment jsdom
import { act, createElement as h, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CASES, freezeNow, instant, onServer, actAsBrowser, actAsServer } from "../../helpers/browser-clock";
import type { DashboardRebook } from "@/lib/calendar/dashboard-rebook";
import type { Service } from "@/lib/types/database";

type Act = (...args: never[]) => Promise<unknown>;
const server = vi.hoisted(() => ({
  studio: { id: "studio", timezone: "", default_appointment_duration_minutes: 45, buffer_minutes: 0, practitioner_capacity_enabled: false, booking_all_card_mode: null },
  appt: null as Record<string, unknown> | null,
  slots: [] as { start: string; end: string; startLabel: string }[],
  saved: [] as { name: string; args: Record<string, unknown> }[],
  actions: {} as Record<string, (...args: never[]) => Promise<unknown>>,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/clients/person",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({ practitioner: { id: "owner", role: "owner", active: true }, studio: server.studio }),
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => {
    const q: Record<string, unknown> = {};
    q.select = q.eq = () => q;
    q.maybeSingle = async () => ({ data: server.appt, error: null });
    return {
      from: () => q,
      rpc: async (name: string, args: Record<string, unknown>) => {
        server.saved.push({ name, args });
        return { data: null, error: { code: "23P01" } };
      },
    };
  },
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      const q: Record<string, unknown> = {};
      q.select = q.eq = q.or = () => q;
      q.maybeSingle = async () => ({ data: table === "services" ? { id: "treatment", default_duration_minutes: 45 } : { id: "person", name: "Mo" }, error: null });
      return q;
    },
  }),
}));
vi.mock("@/lib/booking/slots", async (original) => ({ ...(await original<object>()), getAvailableSlots: async () => server.slots }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://test.example" }));
vi.mock("@/lib/permissions/observe", async (original) => ({ ...(await original<object>()), observePermission: vi.fn() }));
vi.mock("@/app/(app)/calendar/move-appointment-actions", () => ({
  loadMoveSlotsAction: async () => ({
    ok: true, slots: server.slots.map((s) => ({ start: s.start, end: s.end, label: s.startLabel })), canUseCustomTime: true,
    reassignEnabled: false, eligiblePractitioners: [], holderMustBeValid: false, currentPractitionerId: "owner", currentPractitionerValid: true,
  }),
  moveAppointmentAction: (...args: never[]) => onServer(() => server.actions.move(...args)),
}));
vi.mock("@/app/(app)/calendar/actions", () => ({
  bookAppointmentForClientAction: (...args: never[]) => onServer(() => server.actions.book(...args)),
  createClientForCalendarBookingAction: vi.fn(),
  fetchLastServiceForClientAction: async () => ({ ok: true, last: null }),
}));
vi.mock("@/app/(app)/clients/[id]/booking-actions", () => ({
  fetchSlotsForClientBookingAction: async () => ({ ok: true, slots: server.slots }),
  fetchEligiblePractitionersAction: async () => ({ ok: true, practitioners: [{ id: "owner", displayName: "Owner" }] }),
}));

const { default: MoveAppointmentDialog } = await import("@/app/(app)/calendar/MoveAppointmentDialog");
const { QuickBookDrawer } = await import("@/app/(app)/calendar/QuickBookDrawer");
const { DashboardRebookContext } = await import("@/app/(app)/calendar/dashboard-rebook-context");
const { BookAppointment } = await import("@/app/(app)/clients/[id]/BookAppointment");
vi.resetModules();
server.actions.move = (await vi.importActual<{ moveAppointmentAction: Act }>("@/app/(app)/calendar/move-appointment-actions")).moveAppointmentAction;
server.actions.book = (await vi.importActual<{ bookAppointmentForClientAction: Act }>("@/app/(app)/calendar/actions")).bookAppointmentForClientAction;

const APPT = "11111111-1111-4111-8111-111111111111";
const services = [{ id: "treatment", name: "Treatment", modality: "electrolysis", default_duration_minutes: 45, price_cents: 9000 }] as Service[];
let host: HTMLDivElement;
let root: Root;
const button = (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === label)!;
const click = (el: HTMLElement) => act(async () => el.click());
const checkbox = (n: number) => [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].at(n)!;
async function type(selector: string, value: string) {
  const input = host.querySelector<HTMLInputElement>(selector)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const render = (el: ReactElement) => act(async () => root.render(el));

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  freezeNow();
  server.saved = [];
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  actAsServer();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

type Studio = { tz: string; day: string; offset: number; believed: string };
function open({ tz, day, offset, believed }: Studio) {
  server.studio.timezone = tz;
  server.appt = { id: APPT, status: "confirmed", starts_at: instant(day, "10:00", offset), client_id: "person", duration_minutes: 45, practitioner_id: "owner", service_id: null };
  server.slots = [["14:00", "14:45", "2:00 PM"], ["15:00", "15:45", "3:00 PM"], ["16:00", "16:45", "4:00 PM"]].map(([start, end, startLabel]) => ({
    start: instant(day, start, offset), end: instant(day, end, offset), startLabel,
  }));
  actAsBrowser(tz, believed);
}
const move = ({ tz, day, offset }: Studio) => render(h(MoveAppointmentDialog, {
  open: true, onClose: vi.fn(), onMoved: vi.fn(), studioTimezone: tz, timeFormat: "12h",
  appointment: { id: APPT, startsAt: instant(day, "10:00", offset), endsAt: instant(day, "10:45", offset), durationMinutes: 45, clientName: null, serviceName: null },
}));
const rebook: DashboardRebook = {
  appointmentId: APPT, dashboardHref: "/dashboard", clientId: "person", clientName: "Mo", serviceId: "treatment", practitionerId: "owner", durationMinutes: 45, next: null,
};
const quickBook = ({ tz, day }: Studio, localTime = "11:00", isOpen = true) => render(h(DashboardRebookContext.Provider, { value: rebook }, h(QuickBookDrawer, {
  open: isOpen, draft: isOpen ? { localDate: day, localTime } : null, clients: [], services, studioTimezone: tz, timeFormat: "12h",
  practitionerCapacityEnabled: false, isOwner: true, currentPractitionerId: "owner", currentPractitionerName: "Owner", onClose: vi.fn(),
})));
const clientPage = ({ tz, day }: Studio) => render(h(BookAppointment, {
  clientId: "person", services, defaultDate: day, timezone: tz, timeFormat: "12h", isOwner: true, practitionerCapacityEnabled: false,
  currentPractitionerId: "owner", currentPractitionerName: "Owner", initiallyOpen: true,
}));

async function moveToCustom(studio: Studio, time: string) {
  open(studio);
  await move(studio);
  await click(button("Custom time"));
  await type('input[type="date"]', studio.day);
  await type('input[aria-label="Custom time"]', time);
  await click(checkbox(-1));
  await click(button("Move appointment"));
}
async function quickBookCustom(studio: Studio, time: string) {
  open(studio);
  await quickBook(studio);
  if (!checkbox(0).checked) await click(checkbox(0));
  await type("#override-time", time);
  await click(checkbox(-1));
  await click(button("Book appointment"));
}

describe.each(CASES)("$tz on $day in a browser whose clock rules are $browser", (studio) => {
  const at = (time: string) => instant(studio.day, time, studio.offset);

  it("moves a visit to the offered time that was pressed", async () => {
    open(studio);
    await move(studio);
    await click(button("3:00 PM"));
    await click(button("Move appointment"));
    expect(server.saved.map((s) => s.args.p_new_starts_at)).toEqual([at("15:00")]);
  });

  it("moves a visit to a typed time", async () => {
    await moveToCustom(studio, "17:30");
    expect(server.saved.map((s) => s.args.p_new_starts_at)).toEqual([at("17:30")]);
  });

  it("books a typed time from the calendar drawer", async () => {
    await quickBookCustom(studio, "08:15");
    expect(server.saved.map((s) => s.args.p_starts_at)).toEqual([at("08:15")]);
  });

  it("books a typed time and an offered time from the client page", async () => {
    open(studio);
    await clientPage(studio);
    await click(button("4:00 PM"));
    await click(button("Confirm"));
    await click(checkbox(0));
    await type('input[type="time"]', "08:15");
    await click(checkbox(-1));
    await click(button("Book out-of-hours"));
    expect(server.saved.map((s) => s.args.p_starts_at)).toEqual([at("16:00"), at("08:15")]);
  });
});

async function clientPageCustom(studio: Studio, time: string) {
  open(studio);
  await clientPage(studio);
  await click(checkbox(0));
  await type('input[type="time"]', time);
  await click(checkbox(-1));
}

describe("a typed time inside a clock change is never saved as another time", () => {
  const toronto = (day: string): Studio => ({ tz: "America/Toronto", day, offset: -5, believed: "America/Toronto" });
  const saved = () => server.saved.map((s) => s.args.p_new_starts_at ?? s.args.p_starts_at);
  const ways: [string, (studio: Studio, time: string) => Promise<void>, string][] = [
    ["moving a visit", moveToCustom, "Move appointment"],
    ["the calendar drawer", quickBookCustom, "Book appointment"],
    ["the client page", clientPageCustom, "Book out-of-hours"],
  ];

  it.each(ways)("%s: a skipped time saves nothing until a real time is picked", async (_name, enter, confirm) => {
    await enter(toronto("2027-03-14"), "02:30");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("2:30 AM doesn't exist on Mar 14, 2027");
    expect(button(confirm).disabled).toBe(true);
    await click(button("3:30 AM"));
    await click(button(confirm));
    expect(saved()).toEqual(["2027-03-14T07:30:00.000Z"]);
  });

  it.each(ways)("%s: a repeated time saves the one that is picked", async (_name, enter, confirm) => {
    await enter(toronto("2027-11-07"), "01:30");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("1:30 AM happens twice on Nov 7, 2027");
    expect(button(confirm).disabled).toBe(true);
    await click(button("1:30 AM EST (second)"));
    await click(button(confirm));
    expect(saved()).toEqual(["2027-11-07T06:30:00.000Z"]);
  });

  it("the calendar drawer asks again for the next booking in the repeated hour", async () => {
    const studio = toronto("2027-11-07");
    await quickBookCustom(studio, "01:30");
    await click(button("1:30 AM EST (second)"));
    expect(host.querySelector('[role="alert"]')).toBeNull();
    await quickBook(studio, "01:45", false);
    await quickBook(studio, "01:45");
    if (!checkbox(0).checked) await click(checkbox(0));
    await click(checkbox(-1));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("1:45 AM happens twice");
    expect(button("Book appointment").disabled).toBe(true);
    expect(saved()).toEqual([]);
  });

  it("the server refuses both when the page did not ask", async () => {
    open(toronto("2027-03-14"));
    const book = (date: string, time: string) => {
      const fd = new FormData();
      for (const [k, v] of Object.entries({ client_id: "person", service_id: "treatment", local_date: date, local_time: time, allow_outside_availability: "true" })) fd.set(k, v);
      return onServer(() => server.actions.book(fd as never));
    };
    expect(await book("2027-03-14", "02:30")).toMatchObject({ ok: false, error: expect.stringContaining("doesn't exist") });
    expect(await book("2027-11-07", "01:30")).toMatchObject({ ok: false, error: expect.stringContaining("happens twice") });
    expect(server.saved).toEqual([]);
  });

  it("clearing the day on the client page after typing a time keeps the form open and unbookable", async () => {
    await clientPageCustom(toronto("2027-06-15"), "08:15");
    expect(button("Book out-of-hours").disabled).toBe(false);
    await type('input[type="date"]', "");
    expect(button("Book out-of-hours").disabled).toBe(true);
  });
});
