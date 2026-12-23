// @vitest-environment jsdom
import { act, createElement, type ReactElement } from "react";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup, renderToString } from "react-dom/server";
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
const quoted = vi.hoisted(() => ({ price: null as unknown }));
vi.mock("@/app/(app)/quick-checkout-actions", () => ({ getDashboardCheckoutQuoteAction: async () => quoted.price, getDashboardCheckoutStateAction: async () => null }));
vi.mock("@/app/(app)/appointment-settlement-actions", () => ({ finishVisitAndWaiveFeeAction: async () => ({ ok: true }), recordAppointmentSettlementAction: async () => ({ ok: true }) }));
vi.mock("@/components/quick-checkout-modal", () => ({ QuickCheckoutModal: () => null }));
vi.mock("@/app/(app)/dashboard/actions", () => ({ sendPortalLinkAction: async () => ({ ok: true }) }));
vi.mock("@/app/(app)/clients/[id]/pinned-notes-actions", () => ({
  addClientPinnedNoteAction: async () => undefined,
  editClientPinnedNoteAction: async () => undefined,
  removeClientPinnedNoteAction: async () => undefined,
}));
vi.mock("@/app/(app)/calendar/EditAppointmentDialog", () => ({ default: ({ open }: { open: boolean }) => (open ? createElement("input", { "data-testid": "edit-window" }) : null) }));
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
    hasEnded: Date.parse(at(end)) <= NOW.getTime(), canEdit: false, tz: "UTC", timeFormat: "12h", ...rest,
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
const section = async (rows: readonly AppointmentRowProps[], isToday = true, now = NOW) => (await TodaySection({
  rows, studioId: "studio", practitionerId: "robin", day: "2026-11-04", scope: "everyone", isToday, now,
  title: createElement("h2", null, "Today"), dateLabel: null, dayNavigation: null, scopeChoice: null, daySummary: null, emptyDay: createElement("p", null, "No appointments today."),
})) as ReactElement;
async function show(rows: readonly AppointmentRowProps[] = DAY, now = NOW) {
  const element = await section(rows, true, now);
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
  vi.useFakeTimers({ now: NOW, toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }));
  jar.view = undefined;
  quoted.price = null;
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
    expect(fold()!.textContent).toBe("1 visit finished, 1 with an allergyShow");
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
  describe("with many visits that wait for checkout", () => {
    const line = () => host.querySelector<HTMLButtonElement>('[data-testid="today-waiting"]');
    const morning = (count: number, over: Record<number, Parameters<typeof visit>[4]> = {}) => ["04", "05", "06", "07", "08", "09", "10", "11"].slice(8 - count)
      .map((hour, i) => visit(`w${hour}`, `${hour}:00`, `${hour}:45`, "completed", { ...charted, paymentState: "chargeable", ...over[i] }));
    it("two stay in sight and the older ones are one line with one press, so who is here and who is next follow at once", async () => {
      for (const [count, first, words] of [
        [0, [], null], [1, ["w11"], null], [2, ["w10", "w11"], null], [3, ["w10", "w11"], "1 more to check outShow"], [8, ["w10", "w11"], "6 more to check outShow"],
      ] as const) {
        await show([...morning(count), DAY[1]!, soon]);
        expect(order(), String(count)).toEqual([...first, "now", "soon"]);
        expect(line()?.textContent ?? null, String(count)).toBe(words);
        act(() => root.render(null));
      }
      await show([...morning(8), DAY[1]!, soon]);
      expect(line()!.closest("li")!.previousElementSibling!.contains(row("w11")), "directly under the two").toBe(true);
      act(() => line()!.click());
      expect([order(), line()!.getAttribute("aria-expanded"), line()!.textContent]).toEqual([["w10", "w11", "w04", "w05", "w06", "w07", "w08", "w09", "now", "soon"], "true", "6 more to check outHide"]);
      expect(part("w04", "today-row-checkout")!.querySelector("button")!.className).toMatch(/ bg-accent /);
      expect(host.textContent).not.toMatch(/[$€£]\s?\d/);
    });
    it("the line names what a visit behind it carries, and one paid while it is open stays under the finger", async () => {
      const pin = { pinnedNotes: [{ id: "x", text: "Pacemaker", created_by_practitioner_id: "robin" }] } as unknown as Parameters<typeof visit>[4];
      const day = [...morning(5, { 0: { allergies: "Latex" }, 1: pin }), DAY[1]!, soon];
      await show([...day.slice(0, 2), { ...day[2]!, workflow: { ...day[2]!.workflow!, unavailable: true } }, ...day.slice(3)]);
      expect(line()!.textContent).toBe("3 more to check out, 2 with an allergy or pinned note, 1 with records that could not be readShow");
      act(() => line()!.click());
      const before = order();
      await show(day.map((v) => (v.appt.id === "w07" ? { ...v, paymentState: "paid" as const } : v)));
      expect([order(), line()!.textContent, fold()]).toEqual([before, "2 more to check out, 1 with a pinned noteHide", null]);
      act(() => line()!.click());
      expect([order(), line()!.textContent, fold()!.textContent]).toEqual([["w10", "w11", "now", "soon"], "2 more to check out, 1 with a pinned noteShow", "1 visit finished, 1 with an allergyShow"]);
    });
    it("a link to a visit behind the line opens the line", async () => {
      window.history.replaceState(null, "", "/dashboard#appointment-w04");
      const html = renderToString(await section([...morning(8), soon]));
      expect(html).not.toContain("appointment-w04");
      const element = await section([...morning(8), soon]);
      act(() => root.unmount());
      host.innerHTML = html;
      act(() => { root = hydrateRoot(host, element); });
      expect([line()!.getAttribute("aria-expanded"), !!row("w04")]).toEqual(["true", true]);
    });
    it("somebody who takes no payments reads what they have to do", async () => {
      await show([...["04", "05", "06"].map((hour) => visit(`o${hour}`, `${hour}:00`, `${hour}:45`, "confirmed", { isOwner: false })), { ...soon, isOwner: false }]);
      expect([order(), line()!.textContent]).toEqual([["o05", "o06", "soon"], "1 more to finishShow"]);
    });
  });
  it("a finished visit with only a pinned note is named in the line", async () => {
    await show([{ ...paid, appt: { ...paid.appt, client: { ...paid.appt.client!, allergies: null } }, pinnedNotes: [{ id: "x", text: "Pacemaker", created_by_practitioner_id: "robin" }] as never }, soon]);
    expect(fold()!.textContent).toBe("1 visit finished, 1 with a pinned noteShow");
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

describe("what a person has open in a visit", () => {
  const pass = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
  const type = (field: HTMLInputElement | HTMLTextAreaElement, value: string) => act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field) as object, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const ready = (id: string) => [...row(id).querySelectorAll<HTMLButtonElement>('[data-testid="mark-appointment-complete"]')].filter((b) => !b.disabled);
  const justBefore = new Date("2026-11-04T12:29:15Z");
  const SOON = visit("soon", "12:30", "13:30", "confirmed", FULL);

  it("Checkout opened from the opened visit in its first seconds keeps its window and the amount, whatever the clock and the order do", async () => {
    quoted.price = { referenceCents: 9000, currency: "cad", saleTax: null, splitEnabled: false };
    vi.setSystemTime(justBefore);
    await show([DAY[1]!, SOON, DAY[2]!], justBefore);
    act(() => opener("soon").click());
    await pass(44_900);
    expect(ready("soon"), "not one moment before the start").toEqual([]);
    await pass(500);
    expect(ready("soon"), "one Checkout, right at the start").toHaveLength(1);
    act(() => ready("soon")[0]!.click());
    await pass(10);
    const fee = host.querySelector<HTMLInputElement>('[data-testid="checkout-final-fee"]')!;
    type(fee, "75");
    for (const ms of [31_000, 31 * 60_000, 60 * 60_000]) await pass(ms);
    expect([fee.isConnected, fee.value, details("soon").open]).toEqual([true, "75", true]);
    await show([visit("early", "08:00", "09:00", "completed", { linkedSession: { sessionId: "s", hasChartedArea: true } as never }), DAY[2]!, SOON, DAY[1]!], new Date(at("14:05")));
    expect([fee.isConnected, fee.value, row("soon").contains(fee)]).toEqual([true, "75", true]);
  });
  it("Edit stands in the opened visit, and its window stays when the visit starts meanwhile", async () => {
    vi.setSystemTime(justBefore);
    await show([DAY[1]!, { ...SOON, canEdit: true }], justBefore);
    expect(row("now").querySelector('[data-testid="edit-appointment-open"]')).toBeNull();
    const edit = details("soon").querySelector<HTMLButtonElement>('[data-testid="edit-appointment-open"]')!;
    act(() => opener("soon").click());
    act(() => edit.click());
    const field = host.querySelector<HTMLInputElement>('[data-testid="edit-window"]')!;
    type(field, "15:30");
    await pass(20 * 60_000);
    expect([field.isConnected, field.value]).toEqual([true, "15:30"]);
  });
  it("a clock that is set back takes no window away", async () => {
    vi.setSystemTime(justBefore);
    await show([SOON], justBefore);
    await pass(75_500);
    act(() => ready("soon")[0]!.click());
    await pass(10);
    const sheet = host.querySelector('[role="alertdialog"]')!;
    vi.setSystemTime(new Date(at("12:10")));
    await pass(31_000);
    expect([sheet.isConnected, row("soon").dataset.current]).toEqual([true, "true"]);
  });
  it("a pinned note half written stays in every place a visit can stand, also when its payment changes meanwhile", async () => {
    const charted = { linkedSession: { sessionId: "s", hasChartedArea: true } as never };
    const waiting = ["04", "05", "06"].map((hour) => visit(`w${hour}`, `${hour}:00`, `${hour}:45`, "completed", { ...charted, paymentState: "chargeable" }));
    const day = [...waiting, visit("paid", "07:00", "08:00", "completed", { ...charted, paymentState: "paid" }), ...DAY.slice(1)];
    await show(day);
    for (const line of host.querySelectorAll<HTMLButtonElement>('[data-testid="today-waiting"], [data-testid="today-finished"]')) act(() => line.click());
    const fields = ["w04", "w06", "paid", "now", "later"].map((id) => {
      act(() => opener(id).click());
      act(() => row(id).querySelector<HTMLButtonElement>("[data-add-pin]")!.click());
      const field = row(id).querySelector("textarea")!;
      type(field, `half a note for ${id}`);
      return field;
    });
    await pass(3 * 60 * 60_000);
    await show([...day].reverse().map((v) => ({ ...v, paymentState: v.paymentState === "paid" ? "chargeable" as const : v.appt.status === "completed" ? "paid" as const : v.paymentState })));
    expect(fields.map((field) => [field.isConnected, field.value])).toEqual(["w04", "w06", "paid", "now", "later"].map((id) => [true, `half a note for ${id}`]));
  });
});

it("the server's time counts when the clock of the tablet is wrong", async () => {
  for (const [minute, clock] of [[11, "13:11"], [12, "11:12"]] as const) {
    vi.setSystemTime(new Date(at(clock)));
    await show([DAY[1]!, visit("soon", "13:00", "14:00", "confirmed")], new Date(at(`12:${minute}`)));
    expect([row("now").dataset.current, !!part("soon", "today-next-pill"), row("soon").dataset.current], clock).toEqual(["true", true, undefined]);
    await act(async () => { await vi.advanceTimersByTimeAsync(49 * 60_000); });
    expect([row("now").dataset.current, row("soon").dataset.current], `${clock}, 49 minutes later`).toEqual([undefined, "true"]);
    act(() => root.render(null));
  }
});

it("a day without visits says so and offers no view to choose", async () => {
  await show([]);
  expect(host.textContent).toContain("No appointments today.");
  expect(host.querySelector('[data-testid="today-view"]')).toBeNull();
});
