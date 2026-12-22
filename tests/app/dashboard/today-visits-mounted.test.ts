// @vitest-environment jsdom
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppointmentRowProps } from "@/app/(app)/dashboard/appointment-row";
import { buildTodayWorkflow } from "@/lib/dashboard/today-workflow";

const jar = vi.hoisted(() => ({ view: undefined as string | undefined }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => (jar.view === undefined ? undefined : { value: jar.view }) }) }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined, push: () => undefined, prefetch: () => undefined }),
  usePathname: () => "/dashboard",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/app/(app)/calendar/actions", () => ({ markAppointmentCompleteAction: async () => ({ ok: true }) }));
vi.mock("@/app/(app)/quick-checkout-actions", () => ({ getDashboardCheckoutQuoteAction: async () => null, getDashboardCheckoutStateAction: async () => null }));
vi.mock("@/app/(app)/appointment-settlement-actions", () => ({ finishVisitAndWaiveFeeAction: async () => ({ ok: true }), recordAppointmentSettlementAction: async () => ({ ok: true }) }));
vi.mock("@/components/quick-checkout-modal", () => ({ QuickCheckoutModal: () => null }));
vi.mock("@/app/(app)/dashboard/actions", () => ({ sendPortalLinkAction: async () => ({ ok: true }) }));
vi.mock("@/app/(app)/clients/[id]/pinned-notes-actions", () => ({
  addClientPinnedNoteAction: async () => undefined,
  editClientPinnedNoteAction: async () => undefined,
  removeClientPinnedNoteAction: async () => undefined,
}));
const chosen = vi.hoisted(() => ({ views: [] as unknown[] }));
vi.mock("@/app/(app)/dashboard/choice-actions", () => ({ chooseTodayViewAction: async (view: unknown) => void chosen.views.push(view) }));
const { TodaySection } = await import("@/app/(app)/dashboard/today-section");

const NOW = new Date("2026-11-04T12:10:00Z");
const at = (time: string) => `2026-11-04T${time}:00Z`;

function visit(id: string, start: string, end: string, status: string, over: Partial<AppointmentRowProps> & { cautions?: string[]; allergies?: string | null; reminders?: string[] } = {}): AppointmentRowProps {
  const { cautions = [], allergies = null, reminders = [], ...rest } = over;
  const workflow = buildTodayWorkflow([{
    appointmentId: id, clientId: `client-${id}`, clientName: `Client ${id}`, timeLabel: start, status, serviceName: "Electrolysis", unavailable: false, hasHistory: true,
    nextVisitNote: null, cautionNote: cautions[0] ?? null, cautionNotes: cautions, setupLine: null, notesSourceLabel: "Last visit, Oct 7", reminders, intake: "reviewed", charting: "none",
  }]).items[0]!;
  return {
    appt: {
      id, starts_at: at(start), ends_at: at(end), duration_minutes: 60, status, client_id: `client-${id}`,
      client: { id: `client-${id}`, name: `Client ${id}`, allergies, pronouns: null, email: "client@example.com" },
      service: { id: "service", name: "Electrolysis", modality: null },
      practitioner: { id: "robin", display_name: "Robin Example", color: null },
    } as unknown as AppointmentRowProps["appt"],
    viewerId: "robin", todayBirthdayIds: null, rebookHref: `/calendar?rebook=${id}`,
    nextVisit: { id: `next-${id}`, starts_at: "2026-11-18T12:00:00Z", duration_minutes: 45, service: { name: "Follow-up" }, practitioner: { display_name: "Sky Example" } } as unknown as AppointmentRowProps["nextVisit"],
    workflow, pinnedNotes: null, intakeStatus: "reviewed", linkedSession: null, paymentState: "no_session", billed: false, refundReviewedNote: null,
    isOwner: true, prepSummary: { hasTreatment: true, unavailable: false, compactSummary: "Oct 7 · chin · 30 min", remember: null, rememberSource: null },
    cardOnFile: "no_card", portalEnabled: true, namesPractitioner: true, historyAsked: true, isCurrent: Date.parse(at(start)) <= NOW.getTime() && NOW.getTime() < Date.parse(at(end)) && status === "confirmed",
    hasEnded: Date.parse(at(end)) <= NOW.getTime(), tz: "UTC", timeFormat: "12h", ...rest,
  } as AppointmentRowProps;
}

const FULL = {
  cautions: ["Stop at the first blanching", "Pacemaker"], allergies: "Latex, nickel", reminders: ["Probe lot missing"],
  pinnedNotes: [{ id: "p1", text: "Prefers the door open", created_by_practitioner_id: "robin" }, { id: "p2", text: "Uses the side entrance", created_by_practitioner_id: "sky" }],
  prepSummary: { hasTreatment: true, unavailable: false, compactSummary: "Oct 7 · chin · 30 min", remember: "Begin with the upper lip", rememberSource: null },
} as unknown as Parameters<typeof visit>[4];
const DAY = [
  visit("done", "09:00", "10:00", "completed", { paymentState: "paid", linkedSession: { sessionId: "s1", hasChartedArea: true } as never }),
  visit("now", "12:00", "13:00", "confirmed", FULL),
  visit("later", "15:00", "16:00", "confirmed", { ...FULL, intakeStatus: "submitted" as never }),
];

let host: HTMLDivElement;
let root: Root;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const section = async (rows: readonly AppointmentRowProps[], isToday = true) => (await TodaySection({
  rows, studioId: "studio", practitionerId: "robin", day: "2026-11-04", scope: "everyone", isToday, now: NOW,
  title: createElement("h2", null, "Today"), dateLabel: null, dayNavigation: null, scopeChoice: null, daySummary: null, emptyDay: createElement("p", null, "No appointments today."),
})) as ReactElement;
async function show(rows: readonly AppointmentRowProps[] = DAY) {
  const element = await section(rows);
  act(() => root.render(element));
}
const row = (id: string) => document.getElementById(`appointment-${id}`)!;
const order = () => [...host.querySelectorAll('[id^="appointment-"]')].map((el) => el.id.slice("appointment-".length));
const fold = () => host.querySelector<HTMLButtonElement>('[data-testid="today-finished"]');
const showFinished = () => act(() => fold()!.click());
const part = (id: string, testId: string) => row(id).querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const details = (id: string) => part(id, "today-row-details") as HTMLDetailsElement;
const opener = (id: string) => part(id, "today-row-toggle") as HTMLButtonElement;
const inClosedPart = (id: string, testId: string) => !!part(id, "today-row-summary")!.querySelector(`[data-testid="${testId}"]`);

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date", "setInterval", "clearInterval"] });
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }));
  jar.view = undefined;
  window.history.replaceState(null, "", "/dashboard");
  chosen.views = [];
  window.sessionStorage.clear();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("a closed visit", () => {
  it("shows time, client, service, practitioner, every warning and every pinned note without a press", async () => {
    await show();
    const closed = part("later", "today-row-summary")!.textContent!;
    for (const words of [
      "3:00 PM", "4:00 PM", "Client later", "Electrolysis", "60 min", "Robin Example", "Allergies: Latex, nickel",
      "Caution: Stop at the first blanching", "Caution: Pacemaker", "Last visit, Oct 7", "Prefers the door open", "Uses the side entrance", "Note for today",
    ]) expect(closed, words).toContain(words);
    expect(details("later").open).toBe(false);
  });
  it("offers Chart and the one step that is due, then the opener", async () => {
    await show();
    showFinished();
    const actions = (id: string) => [...part(id, "today-row-actions")!.querySelectorAll("a, button")].map((el) => el.textContent!.trim());
    expect(actions("now")).toEqual(["Checkout", "Chart", "Details"]);
    expect(actions("later")).toEqual(["Chart", "Details"]);
    expect(actions("done")).toEqual(["Chart", "Details"]);
  });
  it("names the practitioner only where that says something, and keeps Chart for a colleague's visit in the opened part", async () => {
    const elsewhere = { appt: { ...DAY[2]!.appt, id: "other", practitioner: { id: "sky", display_name: "Sky Example", color: "" } } };
    await show([{ ...DAY[2]!, namesPractitioner: false }, { ...DAY[2]!, ...elsewhere }]);
    expect(row("later").textContent).not.toContain("Robin Example");
    expect(part("later", "today-chart")).not.toBeNull();
    expect(row("other").textContent).toContain("Sky Example");
    expect(part("other", "today-row-actions")!.textContent).toBe("Details");
    expect(inClosedPart("other", "today-chart")).toBe(false);
    expect(part("other", "today-chart")!.getAttribute("href")).toBe("/clients/client-later/sessions/new?appointment_id=other");
    expect(row("other").querySelectorAll('[href*="/sessions/new"]')).toHaveLength(1);
    await show([{ ...DAY[2]!, ...elsewhere, linkedSession: { sessionId: "s9", hasChartedArea: true } }]);
    expect(inClosedPart("other", "today-chart")).toBe(true);
    expect(part("other", "today-chart")!.getAttribute("href")).toBe("/clients/client-later/sessions/s9");
  });
  it("says so when the records could not be read, and never shows a caution from that read", async () => {
    const [unread] = [visit("unread", "15:00", "16:00", "confirmed", FULL)];
    await show([{ ...unread!, workflow: { ...unread!.workflow!, unavailable: true } }]);
    expect(inClosedPart("unread", "today-row-unavailable")).toBe(true);
    expect(part("unread", "today-row-caution")).toBeNull();
    expect(part("unread", "today-row-allergies")!.textContent).toBe("Allergies: Latex, nickel");
  });
});

describe("closed and open together lose nothing that the row had before", () => {
  const BEFORE = [
    "today-row-body", "today-row-end-time", "today-row-client-name", "today-row-appointment-link", "today-row-caution", "today-row-caution-source", "today-row-actions", "today-chart",
    "dashboard-prep-remember", "missing-record-chip", "today-card-status", "dashboard-memory-compact", "dashboard-memory-toggle", "today-rebook", "today-next-action",
    "today-consultation-notes", "today-review-intake", "today-send-portal-link", "today-row-checkout", "mark-complete-not-started",
  ];
  it("every part of a visit is on the row once", async () => {
    await show();
    for (const testId of BEFORE) expect(row("later").querySelectorAll(`[data-testid="${testId}"]`), testId).toHaveLength(1);
    expect(part("now", "today-current-pill")).not.toBeNull();
  });
  it("every link of a visit is still there", async () => {
    await show();
    expect([...row("later").querySelectorAll("a")].map((a) => a.getAttribute("href")).sort()).toEqual([
      "/calendar/later", "/calendar/next-later", "/calendar?rebook=later", "/clients/client-later", "/clients/client-later", "/clients/client-later/intake", "/clients/client-later/sessions/new?appointment_id=later",
      "/clients/client-later?tab=notes",
    ].sort());
  });
  it("a visit that has not started keeps its checkout, with the reason it waits, in the opened part", async () => {
    await show();
    expect(inClosedPart("later", "today-row-checkout")).toBe(false);
    expect(details("later").querySelector('[data-testid="mark-complete-not-started"]')!.textContent).toContain("Available once the appointment has started");
    expect(inClosedPart("now", "today-row-checkout")).toBe(true);
    expect(row("now").querySelectorAll('[data-testid="today-row-checkout"]')).toHaveLength(1);
  });
});

describe("opening and closing", () => {
  it("starts with every visit closed, the current one marked, so the next client is on the screen too", async () => {
    await show();
    showFinished();
    expect(["done", "now", "later"].map((id) => details(id).open)).toEqual([false, false, false]);
    expect(row("now").dataset.current).toBe("true");
  });
  it("the opener names the client, points at the details and turns both ways", async () => {
    await show();
    expect(opener("later").getAttribute("aria-label")).toBe("Details for Client later at 3:00 PM");
    expect(document.getElementById(opener("later").getAttribute("aria-controls")!)).toBe(details("later"));
    expect(opener("later").getAttribute("aria-expanded")).toBe("false");
    act(() => opener("later").click());
    expect([opener("later").getAttribute("aria-expanded"), details("later").open]).toEqual(["true", true]);
    act(() => opener("later").click());
    expect([opener("later").getAttribute("aria-expanded"), details("later").open]).toEqual(["false", false]);
  });
  it("Note for today opens the visit, gives focus to the opener and is not said twice", async () => {
    await show();
    act(() => part("later", "today-row-note-mark")!.click());
    expect(details("later").open).toBe(true);
    expect(document.activeElement).toBe(opener("later"));
    expect(part("later", "today-row-note-mark")).toBeNull();
    expect(details("later").textContent).toContain("Begin with the upper lip");
  });
  it("editing and adding pinned notes wait for the opened row, reading them does not", async () => {
    await show();
    const edits = () => row("later").querySelectorAll('button[aria-label^="Edit pinned note"]').length;
    const add = () => row("later").querySelector<HTMLElement>("[data-add-pin]")!.closest("details")!.open;
    expect([edits(), add()]).toEqual([0, false]);
    act(() => opener("later").click());
    expect([edits(), add()]).toEqual([2, true]);
  });
});

describe("the order of today's visits", () => {
  const charted = { linkedSession: { sessionId: "s", hasChartedArea: true } as never };
  const paid = visit("paid", "08:00", "09:00", "completed", { ...charted, paymentState: "paid", allergies: "Latex" });
  const unpaid = visit("unpaid", "09:00", "10:00", "completed", { ...charted, paymentState: "chargeable" });
  const uncharted = visit("uncharted", "10:00", "11:00", "completed", { paymentState: "paid" });
  const over = visit("over", "11:00", "12:00", "confirmed");
  const soon = visit("soon", "13:00", "14:00", "confirmed");
  const BUSY = [paid, unpaid, uncharted, over, DAY[1]!, soon, DAY[2]!];

  it("who waits for checkout stands first with the button, then who is here, who is next, the rest, and what is left to chart", async () => {
    await show(BUSY);
    expect(order()).toEqual(["unpaid", "over", "now", "soon", "later", "uncharted"]);
    for (const id of ["unpaid", "over"]) {
      expect(part(id, "today-row-checkout")!.textContent, id).toContain("Checkout");
      expect(part(id, "today-row-checkout")!.querySelector("button")!.className, id).toMatch(/ bg-accent /);
    }
    const loud = [...host.querySelectorAll('[data-testid="today-chart"]')].filter((a) => / bg-accent /.test(a.className)).map((a) => a.closest("[id]")!.id);
    expect(loud, "Chart stands out only where it is the step that comes now").toEqual(["appointment-now", "appointment-soon"]);
    expect(row("over").textContent).toContain("Not finished");
    expect(host.querySelectorAll('[data-testid="today-next-pill"]')).toHaveLength(1);
    expect(part("soon", "today-next-pill")!.textContent).toBe("Next");
  });
  it("a practitioner without checkout sees the visits to finish first, and a completed one needs nothing from them", async () => {
    await show(BUSY.map((v) => ({ ...v, isOwner: false })));
    expect(order()).toEqual(["over", "now", "soon", "later", "uncharted"]);
    expect(host.querySelector('[data-testid="today-row-checkout"]')).toBeNull();
  });
  it("finished visits are one line that names their warnings, and one press away", async () => {
    await show(BUSY);
    expect(fold()!.textContent).toBe("1 visit finished, 1 with an allergy or cautionShow");
    expect(row("paid")).toBeNull();
    showFinished();
    expect(order().at(-1)).toBe("paid");
    expect(fold()!.getAttribute("aria-expanded")).toBe("true");
  });
  it("what could not be read, and a balance that stays open, never fold away", async () => {
    await show([{ ...paid, workflow: { ...paid.workflow!, unavailable: true } }, visit("owes", "09:00", "10:00", "completed", { ...charted, paymentState: "settled_owing" }), soon]);
    expect(order()).toEqual(["soon", "paid", "owes"]);
    expect(fold()).toBeNull();
  });
  it("a day that is all done is one calm line", async () => {
    await show([paid, visit("second", "09:00", "10:00", "completed", { ...charted, paymentState: "paid" })]);
    expect(order()).toEqual([]);
    expect(fold()!.textContent).toContain("All 2 visits finished");
  });
  it("after a checkout the visit stays under the finger until the page is opened again", async () => {
    await show(BUSY);
    await show(BUSY.map((v) => (v === unpaid ? { ...unpaid, paymentState: "paid" as const } : v)));
    expect(order()).toEqual(["unpaid", "over", "now", "soon", "later", "uncharted"]);
    act(() => root.render(null));
    await show(BUSY.map((v) => (v === unpaid ? { ...unpaid, paymentState: "paid" as const } : v)));
    expect(order()).toEqual(["over", "now", "soon", "later", "uncharted"]);
  });
  it("another day keeps the order of the clock, folds nothing and calls nobody next", async () => {
    const element = await section(BUSY, false);
    act(() => root.render(element));
    expect(order()).toEqual(BUSY.map((v) => v.appt.id));
    expect(fold()).toBeNull();
    expect(host.querySelector('[data-testid="today-next-pill"]')).toBeNull();
  });
});

describe("the choice between Compact and Detailed", () => {
  const choice = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('[data-testid="today-view"] button')].find((b) => b.textContent === label)!;
  it("Detailed opens every visit that is not finished and the server keeps it for the next page", async () => {
    await show();
    showFinished();
    act(() => choice("Compact").click());
    expect(chosen.views, "a press on the view in use asks for nothing").toEqual([]);
    act(() => choice("Detailed").click());
    expect(["done", "now", "later"].map((id) => details(id).open)).toEqual([false, true, true]);
    expect(chosen.views).toEqual(["detailed"]);
    act(() => choice("Compact").click());
    expect(["done", "now", "later"].map((id) => details(id).open)).toEqual([false, false, false]);
    expect(chosen.views).toEqual(["detailed", "compact"]);
    expect(document.cookie, "page script writes no cookie").toBe("");
  });
  it("the first HTML already follows the kept choice", async () => {
    jar.view = "detailed";
    const html = renderToStaticMarkup(await section(DAY));
    const page = new DOMParser().parseFromString(html, "text/html");
    expect(page.querySelector("#appointment-later")!.getAttribute("data-open")).toBe("true");
    expect(page.querySelector('[data-testid="today-view"] [aria-pressed="true"]')!.textContent).toBe("Detailed");
  });
});

describe("a visit that becomes the present one", () => {
  const minutes = (count: number) => act(() => {
    vi.setSystemTime(NOW.getTime() + count * 60_000);
    vi.advanceTimersByTime(30_000);
  });
  it("gets its marking, its button moves up, and nothing opens or moves by itself", async () => {
    await show();
    expect(part("later", "today-next-pill")).not.toBeNull();
    minutes(171);
    expect([row("later").dataset.current, details("later").open]).toEqual(["true", false]);
    expect(part("later", "today-next-pill")).toBeNull();
    expect(inClosedPart("later", "today-row-checkout")).toBe(true);
    expect(order()).toEqual(["now", "later"]);
  });
});

it("a day without visits says so and offers no view to choose", async () => {
  await show([]);
  expect(host.textContent).toContain("No appointments today.");
  expect(host.querySelector('[data-testid="today-view"]')).toBeNull();
});
