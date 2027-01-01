import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined, push: () => undefined, prefetch: () => undefined }),
  usePathname: () => "/dashboard",
}));
vi.mock("@/app/(app)/appointment-mark-complete-actions", () => ({ markAppointmentCompleteAction: async () => ({ ok: true }) }));
vi.mock("@/app/(app)/clients/[id]/pinned-notes-actions", () => ({
  addClientPinnedNoteAction: async () => undefined,
  editClientPinnedNoteAction: async () => undefined,
}));
const { renderToStaticMarkup } = await import("react-dom/server");
const { TodayRowContext } = await import("@/app/(app)/dashboard/today-context");
const { VISIT_ACTION_CLASS, VISIT_DUE_CLASS, VisitActionRow, VisitLinks } = await import("@/app/(app)/dashboard/visit-actions");
const { CheckoutButton } = await import("@/components/checkout-button");
const { MarkAppointmentCompleteControl } = await import("@/components/appointment/mark-complete-control");
// Measured in Chromium with this page's own type: 83 + 58 + 77 px and the space between them.
const CHECKOUT_CHART_DETAILS = 226;
const attr = (tag: string, name: string) => new RegExp(`${name}="([^"]*)"`).exec(tag)?.[1] ?? "";
const tags = (html: string, re: RegExp) => html.match(re) ?? [];
function closedActions(checkout: ReturnType<typeof createElement> | null, over: Record<string, unknown> = {}) {
  return renderToStaticMarkup(createElement(VisitActionRow, { checkout, chartHref: "/clients/c1/sessions/s1", finishVisit: null, more: null, ...over }));
}
function openedLinks(over: Record<string, unknown> = {}) {
  return renderToStaticMarkup(
    createElement(VisitLinks, {
      checkout: null,
      chartHref: null,
      rebookHref: "/calendar?rebook=1",
      nextAction: { href: "/clients/c1", label: "Open client" },
      consultation: { href: "/clients/c1?tab=notes", label: "Notes" },
      intake: { href: "/clients/c1/intake/i1", label: "Review intake" },
      ...over,
    }),
  );
}
describe("1. the step due and Chart on the closed visit, every other link in ONE group in the opened one", () => {
  const checkoutControl = createElement(MarkAppointmentCompleteControl, {
    appointmentId: "a1",
    startsAt: "2020-01-01T10:00:00Z",
    buttonClassName: VISIT_ACTION_CLASS,
    checkout: { visitLabel: "x", onCompleted: () => undefined, onOpen: () => undefined },
  });
  it("Checkout and Chart stay on the closed visit; Rebook, the next step, Notes and Review intake share the opened group", () => {
    const closed = closedActions(checkoutControl);
    expect(closed.match(/data-testid="today-row-actions"/g)).toHaveLength(1);
    expect(closed).toContain("Checkout");
    expect(closed).toContain('data-testid="today-chart"');
    expect(attr(closed.slice(0, closed.indexOf(">") + 1), "class")).toMatch(/\bflex\b.*\bflex-wrap\b/);
    const opened = openedLinks();
    expect(opened.match(/aria-label="Visit links"/g)).toHaveLength(1);
    for (const id of ["today-rebook", "today-next-action", "today-consultation-notes", "today-review-intake"]) {
      expect(opened, id).toContain(`data-testid="${id}"`);
      expect(closed, id).not.toContain(`data-testid="${id}"`);
    }
    expect(attr(opened.slice(0, opened.indexOf(">") + 1), "class")).toMatch(/\bflex\b.*\bflex-wrap\b/);
  });
  it.each([[320, 254], [360, 294], [375, 309], [390, 324]])("on a phone %i px wide, Checkout, Chart and Details have room for one line", (_phone, row) => {
    const group = closedActions(checkoutControl);
    const place = /(?:^| )pl-\[([^\]]+)\]/.exec(attr(group.slice(0, group.indexOf(">") + 1), "class"))![1]!;
    const sum = place.replace(/([\d.]+)rem/g, (_, rem) => String(Number(rem) * 16)).replaceAll("100%", String(row)).replaceAll("calc", "");
    const indent = Number(new Function("clamp", "min", `return ${sum}`)((low: number, want: number, high: number) => Math.max(low, Math.min(want, high)), Math.min));
    expect(row - indent).toBeGreaterThanOrEqual(CHECKOUT_CHART_DETAILS);
    expect(indent).toBe(row >= 320 ? 92 : 0);
  });
  it("on a tablet either way, each group of buttons stays on one line and each label on one line", () => {
    for (const group of [closedActions(checkoutControl), openedLinks()]) {
      const classes = attr(group.slice(0, group.indexOf(">") + 1), "class").split(" ");
      expect(classes).toContain("min-[46rem]:flex-nowrap");
      expect(classes).toContain("min-[46rem]:[&amp;_:is(a,button)]:whitespace-nowrap");
    }
  });
  it("a Checkout that has to wait has its own line under the links, so it cannot push them out of the card", () => {
    const html = openedLinks({ checkout: createElement("p", { id: "waits" }) });
    expect(html).toMatch(/^<div role="group".*<\/div><p id="waits"><\/p>$/);
  });
  it("Finish visit, the step due for somebody who takes no payments, is on the closed visit too", () => {
    const html = closedActions(null, { finishVisit: { href: "/calendar/a1", label: "Finish visit" } });
    expect(tags(html, /<a\b[^>]*data-testid="today-next-action"[^>]*>/g)).toHaveLength(1);
    expect(html).toContain("Finish visit");
  });
  it("a Checkout that has to wait keeps its reason next to it", () => {
    const html = openedLinks({ checkout: createElement(MarkAppointmentCompleteControl, {
      appointmentId: "planned", startsAt: "2099-08-01T10:00:00Z", buttonClassName: VISIT_ACTION_CLASS,
    }) });
    const reason = attr(tags(html, /<p\b[^>]*>/g)[0] ?? "", "id");
    expect(reason).toBeTruthy();
    expect(attr(tags(html, /<button\b[^>]*>/g)[0] ?? "", "aria-describedby")).toBe(reason);
    expect(html).toContain("Available once the appointment has started");
  });
  it("every action uses the same compact size, and only the step that comes now stands out", () => {
    const html = closedActions(checkoutControl) + openedLinks();
    const buttons = tags(html, /<(a|button)\b[^>]*>/g).filter(t => /today-|mark-appointment-complete/.test(t));
    expect(buttons).toHaveLength(6);
    for (const tag of buttons) expect(attr(tag, "class"), tag).toContain("pointer-fine:min-h-8");
    // Chart stands out on the visit that is now or next, Checkout or Finish visit on one that is over. Later visits stay quiet.
    expect(buttons.filter(tag => / bg-accent /.test(attr(tag, "class")))).toEqual([]);
    for (const moment of [{ isCurrent: true }, { isNext: true }]) {
      const now = renderToStaticMarkup(createElement(TodayRowContext, { value: { open: false, isCurrent: false, isNext: false, started: true, detailsId: "details", setOpen: () => undefined, ...moment } },
        createElement(VisitActionRow, { checkout: null, chartHref: "/clients/c1/sessions/s1", finishVisit: null, more: null })));
      expect(now, JSON.stringify(moment)).toMatch(/data-testid="today-chart"[^>]* bg-accent /);
    }
    expect(VISIT_DUE_CLASS).toMatch(/ bg-accent /);
    expect(closedActions(null, { finishVisit: { href: "/calendar/a1", label: "Finish visit" } })).toMatch(/data-testid="today-next-action"[^>]* bg-accent /);
    expect(VISIT_ACTION_CLASS).toMatch(/text-xs/);
    expect(VISIT_ACTION_CLASS).toMatch(/min-h-\[44px\]/);
    expect(VISIT_ACTION_CLASS).toMatch(/pointer-fine:min-h-8/);
    expect(VISIT_ACTION_CLASS).not.toMatch(/bg-neutral-900|text-sm/);
  });
  it("a completed visit's Checkout button (CheckoutButton) matches the other actions too", () => {
    const html = closedActions(createElement(CheckoutButton, { appointmentId: "a1", status: "completed", className: VISIT_ACTION_CLASS }));
    const checkout = tags(html, /<button\b[^>]*data-testid="checkout-button"[^>]*>/g)[0];
    expect(attr(checkout!, "class")).toBe(VISIT_ACTION_CLASS);
  });
  it("Open client appears once, and only when the next action goes somewhere else", () => {
    const openClient = (html: string) => html.match(/>Open client</g)?.length ?? 0;
    for (const nextAction of [{ href: "/clients/c1", label: "Open client" }, { href: "/clients/c1", label: "Review Before Today" }]) {
      const html = openedLinks({ clientHref: "/clients/c1", nextAction });
      expect(html, nextAction.label).not.toContain("today-open-client");
      expect(html, nextAction.label).toContain("today-next-action");
      expect(openClient(html) + (html.match(/>Review Before Today</g)?.length ?? 0), nextAction.label).toBe(1);
    }
    const toSession = openedLinks({ clientHref: "/clients/c1", nextAction: { href: "/clients/c1/sessions/s1", label: "Finish visit" } });
    expect(toSession).toContain("today-open-client");
    expect(openClient(toSession)).toBe(1);
    expect(openedLinks({ clientHref: "/clients/c1", nextAction: null })).toContain("today-open-client");
  });
  it("only the actions that are available render, in the same two groups", () => {
    const html = closedActions(null, { chartHref: null }) + openedLinks({ nextAction: null, intake: null });
    expect(html).toContain("today-rebook");
    expect(html).toContain("today-consultation-notes");
    for (const id of ["today-chart", "today-next-action", "today-review-intake", "checkout"]) expect(html).not.toContain(id);
    expect(html.match(/data-testid="today-row-actions"/g)).toHaveLength(1);
  });
});
