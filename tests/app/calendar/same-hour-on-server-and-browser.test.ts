// @vitest-environment jsdom
import { act, createElement as h, Fragment, type ReactElement } from "react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CASES, freezeNow, instant, actAsBrowser, actAsServer } from "../../helpers/browser-clock";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), usePathname: () => "/calendar", useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/app/(app)/calendar/actions", () => ({}));
vi.mock("@/app/(app)/calendar/move-appointment-actions", () => ({}));
vi.mock("@/app/(app)/calendar/calendar-block-actions", () => ({}));
vi.mock("@/app/(app)/clients/[id]/booking-actions", () => ({}));
vi.mock("@/app/(app)/settings/availability/actions", () => ({}));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/chart-completion-actions", () => ({}));

async function load() {
  return {
    ...(await import("../../helpers/studio-shell")),
    ...(await import("@/app/(app)/calendar/DayColumn")),
    ...(await import("@/app/(app)/calendar/AppointmentOverlapChooser")),
    ...(await import("@/app/(app)/settings/availability/TimedBlocksSection")),
    ...(await import("@/app/(app)/clients/[id]/sessions/[sessionId]/ChartCompletionControl")),
    ...(await import("@/components/client-appointment-timeline")),
    ...(await import("@/components/treatment-plans-card")),
    ...(await import("@/lib/desk/time")),
    ...(await import("@/lib/clients/last-visit")),
  };
}
type App = Awaited<ReturnType<typeof load>>;
const browser = await load();
vi.resetModules();
const server = await load();

function page(app: App, { tz, day, offset }: { tz: string; day: string; offset: number }): ReactElement {
  const at = (time: string) => instant(day, time, offset);
  const visit = (id: string, from: string, to: string) => ({
    id, starts_at: at(from), ends_at: at(to), duration_minutes: 45, status: "confirmed",
    client: { id: "person", name: "Mo" }, practitioner: { id: "owner", color: "sky", display_name: "Owner" }, service: { id: "treatment", name: "Treatment" },
  });
  const block = { id: "block", studio_id: "studio", practitioner_id: null, category: "lunch", private_note: null, starts_at: at("12:00"), ends_at: at("13:00"), updated_at: "x" };
  return app.inStudio(tz, h(Fragment, null,
    h(app.DayColumn, {
      date: day, appts: [visit("a", "10:20", "11:05")], timedBlocks: [block], recurringBreaks: [], blocked: false, tz, timeFormat: "12h", isOwner: true,
      practitionerCapacityEnabled: false, currentPractitionerId: "owner", currentPractitionerName: "Owner", clients: [], services: [], isToday: false, availability: null, closedDay: false,
    } as never),
    h(app.AppointmentOverlapChooser, { appointments: [visit("b", "14:10", "14:55")], tz, timeFormat: "24h", returnTo: "", onClose: () => undefined } as never),
    h(app.TimedBlocksSection, { blocks: [block], studioTimezone: tz, timeFormat: "12h", todayLocal: day } as never),
    h(app.ChartCompletionControl, { sessionId: "s", clientId: "c", timezone: tz, completedAt: at("16:35"), editedAfterCompletion: false }),
    h(app.ClientAppointmentTimeline, { clientId: "person", rows: [{ ...visit("d", "17:40", "18:25"), service_name: "Treatment", linked_session: null }] } as never),
    h("p", null, app.formatStudioTime(at("18:50"), tz), " ", app.formatStudioDateTime(at("19:55"), tz), " ", app.formatStudioDate(at("23:30"), tz)),
  ));
}

let host: HTMLDivElement;
let root: Root | null = null;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  freezeNow();
  host = document.body.appendChild(document.createElement("div"));
});
afterEach(() => {
  act(() => root?.unmount());
  host.remove();
  actAsServer();
  vi.useRealTimers();
});

describe.each(CASES)("$tz on $day in a browser whose clock rules are $browser", (studio) => {
  it("shows the studio's hour, and the browser agrees with the text the server sent", async () => {
    host.innerHTML = renderToString(page(server, studio));
    const sent = host.textContent;
    const shown = page(browser, studio);
    const complaints: unknown[] = [];
    actAsBrowser(studio.tz, studio.believed);
    await act(async () => { root = hydrateRoot(host, shown, { onRecoverableError: (e) => complaints.push(e) }); });

    expect(complaints).toEqual([]);
    for (const time of ["10:20 AM", "11:05 AM", "14:10", "14:55", "12:00 PM", "1:00 PM", "4:35 PM", "6:50 PM", "7:55 PM"]) {
      expect(sent).toContain(time);
      expect(host.textContent).toContain(time);
    }
    expect(host.textContent).toContain("5:40 PM to 6:25 PM");
    expect(host.textContent).toContain(`${Number(studio.day.slice(8))}, 2027`);
  });
});
