// @vitest-environment jsdom
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/link-visit-actions", () => ({ linkChartToVisitAction: vi.fn() }));
vi.mock("@/app/(app)/records/actions", () => ({ markAftercareExplainedAction: vi.fn() }));
vi.mock("@/components/dashboard-checkout-entry", () => ({ DashboardCheckoutEntry: () => null }));
vi.mock("@/components/completed-visit-checkout", () => ({ CompletedVisitCheckout: () => null }));

const { ChartUnlinkedCheckout } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/ChartWorkspace");
const { ChartingViewContext } = await import("@/components/charting-view-context");
const { plainCardBlock } = await import("@/lib/billing/session-payment-blocked-copy");

// #2326 follow-ups (b) and (c): a walk-in chart has no visit, so "Open Calendar" led nowhere. The panel now offers the
// exact next step: link the chart to today's visit when there is one, or book one from the client's page.
type Visit = { id: string; timeLabel: string; dateLabel?: string };
const render = (visits: Visit[] | null, extra: { pricePaidRecorded?: boolean; view?: "new" | "current" } = {}) => {
  const { view = "new", ...props } = extra;
  const el = document.createElement("div");
  el.innerHTML = renderToStaticMarkup(
    h(ChartingViewContext.Provider, { value: { view, setView: vi.fn(), notice: null } }, h(ChartUnlinkedCheckout, { sessionId: "s1", clientId: "c1", visits, ...props })),
  );
  expect(el.querySelector('[data-testid="chart-checkout-unlinked"]'), "the panel rendered").not.toBeNull();
  return el;
};

describe("an unlinked chart shows a next step that exists", () => {
  it("renders no Calendar link", () => {
    for (const visits of [[], [{ id: "a1", timeLabel: "2:30 PM" }]]) {
      const el = render(visits);
      expect(el.querySelector('a[href="/calendar"]')).toBeNull();
      expect(el.textContent).not.toMatch(/Open Calendar/);
    }
  });

  it("with no visit today, links to booking one for this client", () => {
    const el = render([]);
    expect(el.querySelector('a[href="/clients/c1?book=1"]')?.textContent).toBe("Book a visit");
    expect(el.querySelector("button")).toBeNull();
  });

  it("with a visit today, offers to link the chart to it", () => {
    const el = render([{ id: "a1", timeLabel: "2:30 PM" }]);
    const button = el.querySelector("form button");
    expect(button?.textContent).toBe("Link to today's 2:30 PM visit");
    expect(el.querySelector('form input[name="appointment_id"]')?.getAttribute("value")).toBe("a1");
    expect(el.querySelector('form input[name="session_id"]')?.getAttribute("value")).toBe("s1");
    expect(el.querySelector('a[href="/clients/c1?book=1"]')).not.toBeNull();
  });

  it("names the date of a visit that is not today, and says a link is permanent", () => {
    const el = render([{ id: "a1", timeLabel: "3:00 PM", dateLabel: "Dec 14, 2026" }]);
    expect(el.querySelector("form button")?.textContent).toBe("Link to the 3:00 PM visit on Dec 14, 2026");
    expect(el.textContent).toMatch(/cannot be changed later/);
  });

  it("says the visits could not be loaded, and never that there is none", () => {
    const el = render(null);
    expect(el.textContent).toMatch(/could not be loaded/);
    expect(el.textContent).not.toMatch(/there is none/);
    expect(el.querySelector("a, button")).toBeNull();
  });

  it("warns before a second payment when the chart already has a price recorded as paid", () => {
    const visits = [{ id: "a1", timeLabel: "2:30 PM" }];
    expect(render(visits, { pricePaidRecorded: true }).textContent).toMatch(/already has a price recorded as paid/);
    expect(render(visits).textContent).not.toMatch(/recorded as paid/);
  });

  it("is on the chart in both charting views, because the card message points to it", () => {
    expect(render([{ id: "a1", timeLabel: "2:30 PM" }], { view: "current" }).querySelector("form button")).not.toBeNull();
  });

  it("the copy has no dash or code", () => {
    for (const visits of [[], [{ id: "a1", timeLabel: "2:30 PM" }]]) expect(render(visits).textContent).not.toMatch(/—|_/);
  });
});

describe("the card-payment refusal for an unlinked chart", () => {
  it("names the step on the chart, not the Calendar", () => {
    const [line] = plainCardBlock(["Session is not linked to a confirmed appointment."]);
    expect(line).not.toMatch(/Calendar/);
    expect(line).toMatch(/link it to a visit above, or book one/i);
  });
});
