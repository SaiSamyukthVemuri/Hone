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
const chosen = vi.hoisted(() => ({ views: [] as unknown[] }));
vi.mock("@/app/(app)/dashboard/choice-actions", () => ({ chooseTodayViewAction: async (view: unknown) => void chosen.views.push(view) }));
const link = vi.hoisted(() => ({ waiting: false }));
vi.mock("next/link", async (original) => ({ ...(await original<typeof import("next/link")>()), useLinkStatus: () => ({ pending: link.waiting }) }));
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
const part = (id: string, testId: string) => row(id).querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const details = (id: string) => part(id, "today-row-details") as HTMLDetailsElement;
const opener = (id: string) => part(id, "today-row-toggle") as HTMLButtonElement;
const inClosedPart = (id: string, testId: string) => !!part(id, "today-row-summary")!.querySelector(`[data-testid="${testId}"]`);

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }));
  jar.view = undefined;
  link.waiting = false;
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

it("keeps Charted visible on the right compact visit without marking an uncharted one", async () => {
  await show();
  expect(part("done", "today-row-summary")!.textContent).toContain("Charted");
  expect(part("later", "today-row-summary")!.textContent).not.toContain("Charted");
});

describe("a closed visit", () => {
  it("shows time, client, service, practitioner, every warning and every pinned note without a press", async () => {
    await show();
    const closed = part("later", "today-row-summary")!.textContent!;
    for (const words of [
      "3:00 PM", "4:00 PM", "Client later", "Electrolysis", "60 min", "Robin Example", "Allergies: Latex, nickel",
      "Caution: Stop at the first blanching", "Caution: Pacemaker", "Last visit, Oct 7", "Prefers the door open", "Uses the side entrance", "Note for this visit",
    ]) expect(closed, words).toContain(words);
    expect(details("later").open).toBe(false);
  });
  it("lays nothing over its warnings while the appointment opens", async () => {
    link.waiting = true;
    await show();
    const mark = part("later", "today-row-appointment-link")!.querySelector("[data-link-pending]")!;
    for (const el of [mark, ...mark.querySelectorAll("*")]) expect(el.getAttribute("class")).not.toMatch(/inset-0|(^|[\s:])bg-/);
  });
  it("offers Chart and the one step that is due, then the opener", async () => {
    await show();
    const actions = (id: string) => [...part(id, "today-row-actions")!.querySelectorAll("a, button")].map((el) => el.textContent!.trim());
    expect(actions("now")).toEqual(["Chart", "Checkout", "Details"]);
    expect(actions("later")).toEqual(["Chart", "Checkout", "Details"]);
    expect(actions("done")).toEqual(["Chart", "Details"]);
  });
  it("offers a direct call and email on a closed row only for supplied contact details", async () => {
    const visit = DAY[2]!;
    const client = { ...visit.appt.client!, phone: "+1 (416) 555-0100", email: "example+tag@example.com" };
    const withClient = (value: typeof visit.appt.client) => ({ ...visit, appt: { ...visit.appt, client: value } });
    await show([withClient(client)]);
    const summary = part("later", "today-row-summary")!;
    expect(summary.querySelector('[aria-label="Call Client later"]')?.getAttribute("href")).toBe("tel:+14165550100");
    expect(summary.querySelector('[aria-label="Email Client later"]')?.getAttribute("href")).toBe("mailto:example%2Btag@example.com");
    expect(summary.querySelector('[aria-hidden="true"].rounded-full')?.textContent).toBe("CL");
    expect(details("later").open).toBe(false);
    for (const empty of [{ ...client, phone: "  ", email: " " }, null]) {
      await show([withClient(empty)]);
      expect(row("later").querySelector('a[href^="tel:"], a[href^="mailto:"]')).toBeNull();
    }
  });
  it("names the practitioner only where that says something, and keeps Chart for a colleague's visit in the opened part", async () => {
    const elsewhere = { appt: { ...DAY[2]!.appt, id: "other", practitioner: { id: "sky", display_name: "Sky Example", color: "" } } };
    await show([{ ...DAY[2]!, namesPractitioner: false }, { ...DAY[2]!, ...elsewhere }]);
    expect(row("later").textContent).not.toContain("Robin Example");
    expect(part("later", "today-chart")).not.toBeNull();
    expect(row("other").textContent).toContain("Sky Example");
    expect([...part("other", "today-row-actions")!.querySelectorAll("a, button")].map((el) => el.textContent)).toEqual(["Checkout", "Details"]);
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
      "/clients/client-later?tab=notes", "mailto:client@example.com",
    ].sort());
  });
  it("before the start Checkout stands in its place and waits, and a press says from when, without a window or an amount", async () => {
    await show();
    const waits = part("later", "today-row-checkout")!.querySelector("button")!;
    const reason = part("later", "mark-complete-not-started")!;
    expect(inClosedPart("later", "today-row-checkout")).toBe(true);
    expect([waits.textContent, waits.getAttribute("aria-disabled"), waits.getAttribute("aria-describedby")]).toEqual(["Checkout", "true", reason.id]);
    expect([reason.hidden, reason.textContent]).toEqual([true, "From 3:00 PM"]);
    act(() => waits.click());
    expect([reason.hidden, details("later").open]).toEqual([false, false]);
    expect(host.querySelector('[role="alertdialog"], [role="dialog"]')).toBeNull();
    expect(part("later", "today-row-checkout")!.textContent).not.toContain("$");
    act(() => waits.click());
    expect(reason.hidden).toBe(true);
    act(() => opener("later").click());
    expect(reason.hidden, "the opened visit always says it").toBe(false);
    const real = part("now", "today-row-checkout")!.querySelector("button")!;
    expect([real.textContent, real.getAttribute("aria-disabled"), real.disabled]).toEqual(["Checkout", null, false]);
  });
  it("Checkout waits for exactly those people and visits that get it at the start", async () => {
    const colleague = { appt: { ...DAY[2]!.appt, id: "other", practitioner: { id: "sky", display_name: "Sky Example", color: "" } } };
    await show([DAY[2]!, { ...DAY[2]!, ...colleague }]);
    for (const id of ["later", "other"]) expect(part(id, "today-row-checkout")!.querySelector("button")!.getAttribute("aria-disabled"), id).toBe("true");
    await act(async () => { await vi.advanceTimersByTimeAsync(171 * 60_000); });
    for (const id of ["later", "other"]) expect(part(id, "today-row-checkout")!.querySelector("button")!.getAttribute("aria-disabled"), `${id} started`).toBeNull();
    act(() => root.render(null));
    vi.setSystemTime(NOW);
    await show([{ ...DAY[2]!, isOwner: false }, { ...DAY[2]!, ...colleague, isOwner: false }]);
    expect(host.querySelector('[data-testid="today-row-checkout"]')).toBeNull();
    for (const paymentState of ["paid", "free", "unavailable", "settled_owing"] as const) {
      await show([visit(paymentState, "20:00", "21:00", "confirmed", { paymentState })]);
      expect(inClosedPart(paymentState, "today-row-checkout"), paymentState).toBe(false);
      expect(details(paymentState).querySelector('[data-testid="mark-complete-not-started"]')!.textContent).toContain("Available once the appointment has started");
    }
    await show([visit("gone", "20:00", "21:00", "cancelled")]);
    expect(row("gone").querySelector('[data-testid="today-row-checkout"] button'), "cancelled").toBeNull();
  });
});

describe("opening and closing", () => {
  it("Escape on Details closes just that visit, retaining focus and allowing immediate reopening", async () => {
    await show();
    const toggle = opener("later");
    toggle.focus();
    act(() => toggle.click());
    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    act(() => { toggle.dispatchEvent(escape); });
    expect(escape.defaultPrevented).toBe(true);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(toggle);
    expect(details("later").open).toBe(false);
    expect(details("now").open).toBe(true);
    const again = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    act(() => { toggle.dispatchEvent(again); });
    expect(again.defaultPrevented).toBe(false);
    act(() => toggle.click());
    expect(details("later").open).toBe(true);
  });
  it("omits absent next visits while retaining failed reads and real links", async () => {
    await show([{ ...DAY[0]!, nextVisit: null }, { ...DAY[1]!, nextVisit: "unavailable" }, DAY[2]!]);
    expect(details("done").textContent).not.toContain("Upcoming session");
    expect(details("now").textContent).toContain("Couldn’t load upcoming sessions");
    expect(details("later").querySelector('a[href="/calendar/next-later"]')?.textContent).toContain("Follow-up");
  });
  it("returns focus from a visit link on Escape without closing the current appointment", async () => {
    await show();
    act(() => opener("later").click());
    const link = details("later").querySelector<HTMLAnchorElement>("a[href]")!;
    link.focus();
    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    act(() => { link.dispatchEvent(escape); });
    expect(escape.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(opener("later"));
    expect(details("later").open).toBe(false);
    expect(details("now").open).toBe(true);
  });
  it("starts with my present visit open and marked and every other one closed, already in the first HTML", async () => {
    await show();
    expect(["done", "now", "later"].map((id) => details(id).open)).toEqual([false, true, false]);
    expect(row("now").dataset.current).toBe("true");
    const page = new DOMParser().parseFromString(renderToStaticMarkup(await section(DAY)), "text/html");
    expect([...page.querySelectorAll('[data-open="true"]')].map((el) => el.id)).toEqual(["appointment-now"]);
  });
  it("opens no visit of a colleague, of nobody, or where both sides are unknown", async () => {
    const by = (id: string, practitioner: unknown, over = {}) => { const v = visit(id, "12:00", "13:00", "confirmed", over); return { ...v, appt: { ...v.appt, practitioner } } as AppointmentRowProps; };
    await show([by("sky", { id: "sky", display_name: "Sky Example", color: "" }), by("nobody", null), by("unknown", null, { viewerId: undefined }), by("blank", { id: "", display_name: "", color: "" }, { viewerId: "" }), DAY[1]!]);
    expect([...host.querySelectorAll('[data-current="true"]')]).toHaveLength(5);
    expect([...host.querySelectorAll('[data-open="true"]')].map((el) => el.id)).toEqual(["appointment-now"]);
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
  it("Note for this visit opens the visit, gives focus to the opener and is not said twice", async () => {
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

describe("the order of the visits", () => {
  const charted = { linkedSession: { sessionId: "s", hasChartedArea: true } as never };
  const paid = visit("paid", "08:00", "09:00", "completed", { ...charted, paymentState: "paid", allergies: "Latex" });
  const unpaid = visit("unpaid", "09:00", "10:00", "completed", { ...charted, paymentState: "chargeable" });
  const uncharted = visit("uncharted", "10:00", "11:00", "completed", { paymentState: "paid" });
  const over = visit("over", "11:00", "12:00", "confirmed");
  const soon = visit("soon", "13:00", "14:00", "confirmed");
  const evening = visit("evening", "22:35", "23:20", "confirmed");
  const BUSY = [paid, unpaid, uncharted, over, DAY[1]!, soon, DAY[2]!, evening];
  const byTheClock = ["paid", "unpaid", "uncharted", "over", "now", "soon", "later", "evening"];

  it("is the clock, on every day, in every scope and view, however the visits arrive, and all of them are there without a press", async () => {
    for (const arrival of [BUSY, [...BUSY].reverse(), [...BUSY.slice(4), ...BUSY.slice(0, 4)]]) {
      for (const view of ["compact", "detailed"]) {
        for (const isToday of [true, false]) {
          jar.view = view;
          const element = await section(arrival, isToday);
          act(() => root.render(element));
          expect(order(), `${view} ${isToday}`).toEqual(byTheClock);
          expect([...host.querySelectorAll("li")].filter((li) => li.closest('[data-testid="today-list"]')!.firstElementChild === li.parentElement!.parentElement).length, "a line that is no visit").toBe(BUSY.length);
          act(() => root.render(null));
        }
      }
    }
  });
  it("knows no payment, chart, intake, status, person or checkout: every combination keeps its time", async () => {
    const payments = ["paid", "processing", "refunded", "refund_pending", "refund_action", "refund_needs_review", "free", "chargeable", "no_session", "unavailable", "settled_cash", "settled_cash_part", "settled_waived", "settled_owing", "settled_collected_none"] as const;
    const facts = payments.flatMap((paymentState) => ["confirmed", "completed", "no_show"].flatMap((status) => [true, false].flatMap((hasChart) => ["reviewed", "submitted", null].flatMap((intakeStatus) => ["robin", "sky"].map((who) =>
      ({ paymentState, status, intakeStatus, who, ...(hasChart ? charted : {}) }))))));
    const clock = (minutes: number) => new Date(Date.parse(at("00:00")) + minutes * 60_000).toISOString().slice(11, 16);
    const rows = facts.map(({ status, who, ...over }, i) => {
      const row = visit(`v${i}`, clock(i * 2), clock(i * 2 + 45), status, { ...over, intakeStatus: over.intakeStatus as never, isOwner: i % 3 > 0 });
      return { ...row, appt: { ...row.appt, practitioner: { id: who, display_name: `${who} Example`, color: "" } } };
    });
    const mixed = rows.map((row, i) => ({ row, place: (i * 197) % rows.length })).sort((a, b) => a.place - b.place).map(({ row }) => row);
    expect(mixed.map((row) => row.appt.id)).not.toEqual(rows.map((row) => row.appt.id));
    const page = new DOMParser().parseFromString(renderToStaticMarkup(await section(mixed)), "text/html");
    expect(page.querySelectorAll('[data-current="true"]').length).toBeGreaterThan(1);
    expect([...page.querySelectorAll('[id^="appointment-"]')].map((el) => el.id)).toEqual(rows.map((row) => `appointment-${row.appt.id}`));
  }, 60_000);
  it("stays when a visit is completed, paid, charted, a no-show or reviewed while the page is open", async () => {
    await show(BUSY);
    const changes = [{ paymentState: "paid" }, { paymentState: "chargeable" }, charted, { intakeStatus: "submitted" }, { hasEnded: true }] as unknown as Partial<AppointmentRowProps>[];
    for (const row of BUSY) {
      for (const change of [...changes, ...["completed", "no_show"].map((status) => ({ appt: { ...row.appt, status } as AppointmentRowProps["appt"] }))]) {
        await show(BUSY.map((other) => (other === row ? { ...row, ...change } : other)));
        expect(order(), `${row.appt.id} ${Object.keys(change)[0]}`).toEqual(byTheClock);
      }
    }
  }, 60_000);
  it("two at the same time stand by their end, then by the practitioner's name", async () => {
    const same = (id: string, end: string, name: string) => {
      const row = visit(id, "15:00", end, "confirmed");
      return { ...row, appt: { ...row.appt, practitioner: { id: name, display_name: name, color: "" } } };
    };
    await show([same("sky", "16:00", "Sky"), same("robin", "16:00", "Robin"), same("short", "15:30", "Sky")]);
    expect(order()).toEqual(["short", "robin", "sky"]);
  });
  it("a visit that is moved to another time stands there after the next read", async () => {
    await show(BUSY);
    await show(BUSY.map((row) => (row === soon ? visit("soon", "20:00", "21:00", "confirmed") : row)));
    expect(order()).toEqual(["paid", "unpaid", "uncharted", "over", "now", "later", "soon", "evening"]);
  });
  it("keeps due checkouts distinct while reserving the primary chart for the practitioner’s current visit", async () => {
    await show([...BUSY, visit("owes", "07:00", "08:00", "completed", { ...charted, paymentState: "settled_owing" })]);
    const appointments = (selector: string) => [...host.querySelectorAll(selector)].map(el => el.closest('[id^="appointment-"]')!.id.slice("appointment-".length));
    expect(appointments('[data-testid="today-row-checkout"] button.border-warning-fg\\!')).toEqual(["owes", "unpaid", "over"]);
    expect(appointments('[data-mine-now] [data-testid="today-chart"]')).toEqual(["now"]);
    expect(row("over").textContent).toContain("Not finished");
    expect(host.querySelectorAll('[data-testid="today-next-pill"]')).toHaveLength(1);
    expect(part("soon", "today-next-pill")!.textContent).toBe("Next");
  });
  it("a practitioner without checkout reads the same order", async () => {
    await show(BUSY.map((v) => ({ ...v, isOwner: false })));
    expect(order()).toEqual(byTheClock);
    expect(host.querySelector('[data-testid="today-row-checkout"]')).toBeNull();
  });
  it("another day calls nobody next and has no now to jump to", async () => {
    const element = await section(BUSY, false);
    act(() => root.render(element));
    expect(host.querySelector('[data-testid="today-next-pill"], [data-testid="today-jump-to-now"]')).toBeNull();
  });
  it("the note of another day's visit does not speak of today, closed or opened", async () => {
    const element = await section([DAY[2]!], false);
    act(() => root.render(element));
    expect(part("later", "today-row-note-mark")!.textContent).toBe("Note for this visit");
    expect(part("later", "dashboard-prep-remember")!.textContent).toBe("From last visit, for this visit Begin with the upper lip");
  });
  it("only a visit that is over in the records is quieter, and its warnings, note and button are not", async () => {
    await show([{ ...unpaid, appt: { ...unpaid.appt, client: { ...unpaid.appt.client!, allergies: "Latex" } }, pinnedNotes: [{ id: "x", text: "Pacemaker", created_by_practitioner_id: "robin" }] as never }, over, DAY[1]!, soon]);
    expect([...host.querySelectorAll("[data-finished]")].map((el) => el.id)).toEqual(["appointment-unpaid"]);
    const quiet = [...row("unpaid").querySelectorAll('[class*="data-[finished=true]"]')].map((el) => el.textContent);
    expect(quiet).toEqual(["9:00 AM10:00 AM", "Client unpaid"]);
  });
});

describe("the choice between Compact and Detailed", () => {
  const choice = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('[data-testid="today-view"] button')].find((b) => b.textContent === label)!;
  it("Detailed opens every visit that is not finished and the server keeps it for the next page", async () => {
    await show();
    act(() => choice("Compact").click());
    expect(chosen.views, "a press on the view in use asks for nothing").toEqual([]);
    act(() => choice("Detailed").click());
    expect(["done", "now", "later"].map((id) => details(id).open)).toEqual([false, true, true]);
    expect(chosen.views).toEqual(["detailed"]);
    act(() => choice("Compact").click());
    expect(["done", "now", "later"].map((id) => details(id).open)).toEqual([false, true, false]);
    expect(chosen.views).toEqual(["detailed", "compact"]);
    expect(document.cookie, "page script writes no cookie").toBe("");
  });
  it("remembers compact pins and dismissals without overriding Detailed", async () => {
    await show();
    act(() => opener("now").click());
    act(() => opener("later").click());
    act(() => choice("Detailed").click());
    expect(["now", "later"].map((id) => details(id).open)).toEqual([true, true]);
    act(() => opener("later").click());
    act(() => choice("Compact").click());
    expect(["now", "later"].map((id) => details(id).open)).toEqual([false, true]);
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
  it("gets its marking and its button and opens, the one before it closes, and nothing changes its place", async () => {
    await show();
    expect(part("later", "today-next-pill")).not.toBeNull();
    minutes(49);
    expect([details("now").open, details("later").open]).toEqual([true, false]);
    minutes(51);
    expect([details("now").open, details("later").open]).toEqual([false, false]);
    minutes(171);
    expect([row("later").dataset.current, details("later").open]).toEqual(["true", true]);
    expect(part("later", "today-next-pill")).toBeNull();
    expect(inClosedPart("later", "today-row-checkout")).toBe(true);
    expect(order()).toEqual(["done", "now", "later"]);
  });
});

describe("a visit that ends while somebody is in it", () => {
  const pass = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
  const BACK_TO_BACK = [DAY[1]!, visit("then", "13:00", "14:00", "confirmed", FULL)];
  const opened = () => ["now", "then"].filter((id) => details(id).open);
  const pressElsewhere = async () => {
    act(() => { (document.activeElement as HTMLElement | null)?.blur(); });
    act(() => host.querySelector("h2")!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    await pass(10);
  };
  it("closes on the minute when nobody is in it, also after Jump to now gave the row the focus", async () => {
    await show(BACK_TO_BACK);
    act(() => row("now").focus());
    await pass(49 * 60_000);
    expect(opened()).toEqual(["now"]);
    await pass(60_100);
    expect(opened()).toEqual(["then"]);
  });
  it("stays open while something in it has the focus and closes when that is left", async () => {
    await show(BACK_TO_BACK);
    act(() => part("now", "today-rebook")!.focus());
    await pass(55 * 60_000);
    expect(opened()).toEqual(["now"]);
    expect(row("then").dataset.current).toBe("true");
    await pressElsewhere();
    expect(opened()).toEqual(["then"]);
  });
  it("catches up on blur without another click or a clock tick", async () => {
    await show(BACK_TO_BACK);
    const link = part("now", "today-rebook")!;
    act(() => link.focus());
    await pass(50 * 60_000);
    expect(opened()).toEqual(["now"]);
    expect(document.activeElement).toBe(link);
    act(() => link.blur());
    await pass(10);
    expect(opened()).toEqual(["then"]);
  });

  it("waits for a manually opened visit's editor, then respects that manual choice", async () => {
    await show([...BACK_TO_BACK, DAY[2]!]);
    act(() => opener("later").click());
    act(() => row("later").querySelector<HTMLButtonElement>("[data-add-pin]")!.click());
    const draft = row("later").querySelector("textarea")!;
    await pressElsewhere();
    await pass(50 * 60_000);
    expect(row("then").dataset.current).toBe("true");
    expect(details("then").open).toBe(false);
    expect(draft.isConnected).toBe(true);
    act(() => [...row("later").querySelectorAll("button")].find((b) => b.textContent === "Cancel")!.click());
    await pressElsewhere();
    expect(opened()).toEqual(["then"]);
    expect(details("later").open).toBe(true);
  });

  it("skips a whole visit that passed while a previous visit was in use", async () => {
    await show([...BACK_TO_BACK, visit("last", "14:00", "15:00", "confirmed")]);
    const link = part("now", "today-rebook")!;
    act(() => link.focus());
    await pass(110 * 60_000);
    expect(opened()).toEqual(["now"]);
    expect(details("last").open).toBe(false);
    await pressElsewhere();
    expect(opened()).toEqual([]);
    expect(details("last").open).toBe(true);
  });

  it("stays open while a pinned note is being written, also without the focus, until the note is put away", async () => {
    await show(BACK_TO_BACK);
    act(() => row("now").querySelector<HTMLButtonElement>("[data-add-pin]")!.click());
    await pressElsewhere();
    await pass(55 * 60_000);
    await pressElsewhere();
    expect([opened(), !!row("now").querySelector("textarea")]).toEqual([["now"], true]);
    expect(row("then").dataset.current).toBe("true");
    act(() => [...row("now").querySelectorAll("button")].find((b) => b.textContent === "Cancel")!.click());
    await pass(100);
    await pressElsewhere();
    expect(opened()).toEqual(["then"]);
  });
  it("stays open while its last treatment is unfolded, on a tablet that gives buttons no focus, until a press elsewhere", async () => {
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 404 }));
    await show(BACK_TO_BACK);
    act(() => part("now", "dashboard-memory-toggle")!.click());
    await pass(55 * 60_000);
    expect(opened()).toEqual(["now"]);
    expect(row("then").dataset.current).toBe("true");
    await pressElsewhere();
    expect(opened()).toEqual(["then"]);
  });
  it("nothing opens or closes behind an open checkout, and the list catches up once it is closed", async () => {
    await show(BACK_TO_BACK);
    act(() => part("now", "today-row-checkout")!.querySelector("button")!.click());
    await pass(55 * 60_000);
    expect(host.querySelector('[aria-modal="true"]')).not.toBeNull();
    expect(opened()).toEqual(["now"]);
    act(() => [...host.querySelectorAll<HTMLButtonElement>('[aria-modal="true"] button')].find((b) => /Cancel|Go back|Not now/.test(b.textContent!))!.click());
    await pass(3_000);
    await pressElsewhere();
    expect(opened()).toEqual(["then"]);
  });
  it("nothing moves between a finger going down and its press", async () => {
    await show(BACK_TO_BACK);
    await pass(49 * 60_000 + 59_000);
    act(() => void document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 })));
    await pass(2_000);
    expect(opened()).toEqual(["now"]);
    act(() => void document.body.dispatchEvent(new Event("pointerup", { bubbles: true })));
    await pass(10);
    expect(opened()).toEqual(["then"]);
  });
  it("releases an interrupted press when the window loses and regains focus", async () => {
    await show(BACK_TO_BACK);
    await pass(49 * 60_000 + 59_000);
    act(() => void document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 })));
    act(() => void window.dispatchEvent(new Event("blur")));
    await pass(2_000);
    act(() => void window.dispatchEvent(new Event("focus")));
    await pass(10);
    expect(opened()).toEqual(["then"]);
  });

  it("waits for every touch before changing the visible rows", async () => {
    await show(BACK_TO_BACK);
    const touch = (type: string, pointerId: number) => {
      const event = new PointerEvent(type, { bubbles: true, pointerType: "touch", button: 0, pointerId });
      act(() => { document.body.dispatchEvent(event); });
    };
    touch("pointerdown", 1);
    touch("pointerdown", 2);
    touch("pointercancel", 2);
    await pass(50 * 60_000);
    expect(opened()).toEqual(["now"]);
    touch("pointerup", 1);
    await pass(10);
    expect(opened()).toEqual(["then"]);
  });

  it("does not wait for an interrupted touch after switching away from the app", async () => {
    await show(BACK_TO_BACK);
    act(() => void document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 })));
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    try {
      act(() => void document.dispatchEvent(new Event("visibilitychange")));
      await pass(50 * 60_000);
      expect(opened()).toEqual(["now"]);
      visibility.mockReturnValue("visible");
      act(() => void document.dispatchEvent(new Event("visibilitychange")));
      await pass(10);
      expect(opened()).toEqual(["then"]);
    } finally {
      visibility.mockRestore();
    }
  });
  it("a right click, which may never report its end, does not stop the list", async () => {
    await show(BACK_TO_BACK);
    await pass(49 * 60_000 + 59_000);
    act(() => void document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 2 })));
    await pass(2_000);
    expect(opened()).toEqual(["then"]);
  });
  it("what was opened or closed by hand stays that way", async () => {
    await show(BACK_TO_BACK);
    act(() => opener("now").click());
    expect(opened()).toEqual([]);
    act(() => opener("then").click());
    await pass(20 * 60_000);
    expect(opened()).toEqual(["then"]);
    await pass(120 * 60_000);
    expect(opened()).toEqual(["then"]);
  });
  it("back from a chart keeps what was closed by hand, and follows the clock for the rest", async () => {
    await show(BACK_TO_BACK);
    act(() => opener("now").click());
    act(() => part("then", "today-chart")!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })));
    act(() => root.render(createElement("p", null, "The chart")));
    await show(BACK_TO_BACK);
    expect(opened(), "closed by hand").toEqual([]);
    act(() => part("then", "today-chart")!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })));
    act(() => root.render(createElement("p", null, "The chart")));
    vi.setSystemTime(new Date(at("13:05")));
    await show(BACK_TO_BACK, new Date(at("13:05")));
    expect(opened(), "the visit that started meanwhile").toEqual(["then"]);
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
  it("a pinned note half written stays, also when the payment of its visit changes or another visit is added meanwhile", async () => {
    const charted = { linkedSession: { sessionId: "s", hasChartedArea: true } as never };
    const day = [visit("owed", "06:00", "06:45", "completed", { ...charted, paymentState: "chargeable" }), visit("paid", "07:00", "08:00", "completed", { ...charted, paymentState: "paid" }), ...DAY.slice(1)];
    await show(day);
    const ids = ["owed", "paid", "now", "later"];
    const fields = ids.map((id) => {
      act(() => opener(id).click());
      act(() => row(id).querySelector<HTMLButtonElement>("[data-add-pin]")!.click());
      const field = row(id).querySelector("textarea")!;
      type(field, `half a note for ${id}`);
      return field;
    });
    await pass(3 * 60 * 60_000);
    await show([visit("new", "05:00", "05:30", "confirmed"), ...[...day].reverse().map((v) => ({ ...v, paymentState: v.paymentState === "paid" ? "chargeable" as const : v.appt.status === "completed" ? "paid" as const : v.paymentState }))]);
    expect(order()).toEqual(["new", ...ids]);
    expect(fields.map((field) => [field.isConnected, field.value])).toEqual(ids.map((id) => [true, `half a note for ${id}`]));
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
