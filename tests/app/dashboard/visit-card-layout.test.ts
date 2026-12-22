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
const { VISIT_ACTION_CLASS, VisitActionRow } = await import("@/app/(app)/dashboard/visit-actions");
const { CheckoutButton } = await import("@/components/checkout-button");
const { MarkAppointmentCompleteControl } = await import("@/components/appointment/mark-complete-control");
const attr = (tag: string, name: string) => new RegExp(`${name}="([^"]*)"`).exec(tag)?.[1] ?? "";
const tags = (html: string, re: RegExp) => html.match(re) ?? [];
function actionRow(checkout: ReturnType<typeof createElement> | null, over: Record<string, unknown> = {}) {
  return renderToStaticMarkup(
    createElement(VisitActionRow, {
      checkout,
      rebookHref: "/calendar?rebook=1",
      chartHref: "/clients/c1/sessions/s1",
      nextAction: { href: "/clients/c1", label: "Open client" },
      consultation: { href: "/clients/c1?tab=notes", label: "Notes" },
      intake: { href: "/clients/c1/intake/i1", label: "Review intake" },
      ...over,
    }),
  );
}
describe("1. ONE action row, one size", () => {
  const checkoutControl = createElement(MarkAppointmentCompleteControl, {
    appointmentId: "a1",
    startsAt: "2020-01-01T10:00:00Z",
    buttonClassName: VISIT_ACTION_CLASS,
    checkout: { visitLabel: "x", onCompleted: () => undefined, onOpen: () => undefined },
  });
  it("Checkout, Rebook, Chart, Open client, Notes and Review intake are all in ONE group", () => {
    const html = actionRow(checkoutControl);
    expect(html.match(/data-testid="today-row-actions"/g)).toHaveLength(1);
    for (const id of ["today-rebook", "today-chart", "today-next-action", "today-consultation-notes", "today-review-intake"]) {
      expect(html, id).toContain(`data-testid="${id}"`);
    }
    expect(html).toContain("Checkout");
    expect(attr(html.slice(0, html.indexOf(">") + 1), "class")).toMatch(/\bflex\b.*\bflex-wrap\b/);
  });
  it("keeps the completion reason with the primary action and the navigation links together", () => {
    const html = actionRow(createElement(MarkAppointmentCompleteControl, {
      appointmentId: "planned", startsAt: "2099-08-01T10:00:00Z", buttonClassName: VISIT_ACTION_CLASS,
    }));
    const [visit = "", navigation = ""] = html.split('aria-label="Visit links"');
    expect(visit).toContain('data-testid="mark-complete-not-started"');
    expect(visit).not.toContain('data-testid="today-rebook"');
    expect(navigation).toContain('data-testid="today-rebook"');
    expect(navigation).toContain('data-testid="today-consultation-notes"');
    const reason = attr(tags(visit, /<p\b[^>]*>/g)[0] ?? "", "id");
    expect(reason).toBeTruthy();
    expect(attr(tags(visit, /<button\b[^>]*>/g)[0] ?? "", "aria-describedby")).toBe(reason);
  });
  it("a Checkout that is not ready yet starts at the left edge, and its reason takes no width from the actions beside it", () => {
    const html = actionRow(createElement(MarkAppointmentCompleteControl, {
      appointmentId: "planned", startsAt: "2099-08-01T10:00:00Z", buttonClassName: VISIT_ACTION_CLASS,
    }));
    const wrapper = attr(tags(html, /<div\b[^>]*data-testid="today-row-checkout"[^>]*>/g)[0] ?? "", "class").replaceAll("&amp;", "&").replaceAll("&gt;", ">").split(" ");
    const control = attr(tags(html.slice(html.indexOf("today-row-checkout")), /<div\b[^>]*>/g)[0] ?? "", "class").split(" ");
    expect(control).toContain("flex-col");
    expect(wrapper).toContain("[&>div.flex-col]:items-start");
    expect(wrapper.filter((c) => c.startsWith("[&>div]:")), "nothing restyles the payment window, which opens inside this wrapper").toEqual([]);
    expect(wrapper).toContain("sm:[&_[data-testid=mark-complete-not-started]]:-mr-72");
    expect(html).toContain("Available once the appointment has started");
  });
  it("every action uses the same compact size and Chart stands out", () => {
    const html = actionRow(checkoutControl);
    const buttons = tags(html, /<(a|button)\b[^>]*>/g).filter(t => /today-|mark-appointment-complete/.test(t));
    expect(buttons).toHaveLength(6);
    for (const tag of buttons) expect(attr(tag, "class"), tag).toContain("pointer-fine:min-h-8");
    expect(buttons.find(tag => tag.includes('data-testid="today-chart"'))).toContain("bg-accent");
    expect(VISIT_ACTION_CLASS).toMatch(/text-xs/);
    expect(VISIT_ACTION_CLASS).toMatch(/min-h-\[44px\]/);
    expect(VISIT_ACTION_CLASS).toMatch(/pointer-fine:min-h-8/);
    expect(VISIT_ACTION_CLASS).not.toMatch(/bg-neutral-900|text-sm/);
  });
  it("a completed visit's Checkout button (CheckoutButton) matches the other actions too", () => {
    const html = actionRow(createElement(CheckoutButton, { appointmentId: "a1", status: "completed", className: VISIT_ACTION_CLASS }));
    const checkout = tags(html, /<button\b[^>]*data-testid="checkout-button"[^>]*>/g)[0];
    expect(attr(checkout!, "class")).toBe(VISIT_ACTION_CLASS);
  });
  it("Open client appears once, and only when the next action goes somewhere else", () => {
    const openClient = (html: string) => html.match(/>Open client</g)?.length ?? 0;
    for (const nextAction of [{ href: "/clients/c1", label: "Open client" }, { href: "/clients/c1", label: "Review Before Today" }]) {
      const html = actionRow(null, { clientHref: "/clients/c1", nextAction });
      expect(html, nextAction.label).not.toContain("today-open-client");
      expect(html, nextAction.label).toContain("today-next-action");
      expect(openClient(html) + (html.match(/>Review Before Today</g)?.length ?? 0), nextAction.label).toBe(1);
    }
    const toSession = actionRow(null, { clientHref: "/clients/c1", nextAction: { href: "/clients/c1/sessions/s1", label: "Finish visit" } });
    expect(toSession).toContain("today-open-client");
    expect(openClient(toSession)).toBe(1);
    expect(actionRow(null, { clientHref: "/clients/c1", nextAction: null })).toContain("today-open-client");
  });
  it("only the actions that are available render, in the same group", () => {
    const html = actionRow(null, { chartHref: null, nextAction: null, intake: null });
    expect(html).toContain("today-rebook");
    expect(html).toContain("today-consultation-notes");
    for (const id of ["today-chart", "today-next-action", "today-review-intake", "checkout"]) expect(html).not.toContain(id);
    expect(html.match(/data-testid="today-row-actions"/g)).toHaveLength(1);
  });
});
