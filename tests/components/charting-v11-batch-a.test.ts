// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/clients/c1/sessions/s1",
}));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions", async (orig) => Object.fromEntries(Object.keys(await orig<Record<string, unknown>>()).map((k) => [k, vi.fn(async () => ({ ok: true }))])));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/block-actions", async (orig) => Object.fromEntries(Object.keys(await orig<Record<string, unknown>>()).map((k) => [k, vi.fn(async () => ({ ok: true }))])));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/actions", async (orig) => Object.fromEntries(Object.keys(await orig<Record<string, unknown>>()).map((k) => [k, vi.fn(async () => ({ ok: true }))])));
vi.mock("@/app/(app)/clients/[id]/images/actions", () => ({ uploadTreatmentImageAction: vi.fn() }));
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { ChartingViewContext } from "@/components/charting-view-context";
import { SessionBlocksView } from "@/app/(app)/clients/[id]/sessions/[sessionId]/session-blocks-view";
import { ChartCheckout, ChartPaymentDue } from "@/app/(app)/clients/[id]/sessions/[sessionId]/ChartWorkspace";
import { chartPaymentBadge } from "@/app/(app)/clients/[id]/sessions/[sessionId]/chart-checkout-entry";
import { visitStates } from "@/app/(app)/clients/[id]/sessions/[sessionId]/visit-states";
import { SessionPhotoUpload } from "@/app/(app)/clients/[id]/sessions/[sessionId]/SessionPhotoUpload";
import { FromLastVisitBand } from "@/components/from-last-visit-band";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const inView = (view: "current" | "new", child: React.ReactNode) =>
  h(ChartingViewContext.Provider, { value: { view, setView: vi.fn(), notice: null } }, child);

describe("Charting Focus view visibility", () => {
  function isShown(el: Element): boolean {
    for (let node: Element | null = el; node; node = node.parentElement) {
      if (getComputedStyle(node).display === "none") return false;
    }
    return true;
  }

  function withWorkspaceStyles(content: React.ReactNode, test: (host: HTMLElement) => void) {
    const sheet = document.head.appendChild(document.createElement("style"));
    sheet.textContent = readFileSync("app/(app)/clients/[id]/sessions/[sessionId]/workspace.module.css", "utf8");
    const host = document.body.appendChild(document.createElement("div"));
    host.innerHTML = renderToStaticMarkup(content);
    try { test(host); }
    finally { host.remove(); sheet.remove(); }
  }

  it("keeps the previous-visit note visible with the view switch off or unavailable", () => {
    const note = h(FromLastVisitBand, { note: "Synthetic previous visit note", session: { id: "previous", startedAt: "2026-12-01T10:00:00Z" }, clientId: "client" });
    withWorkspaceStyles(h("div", { className: "context" }, note), (host) => {
      const link = host.querySelector('[data-testid="from-last-visit-link"]')!;
      expect(link.getAttribute("href")).toBe("/clients/client/sessions/previous");
      expect(isShown(link), "when the rollout toggle is unavailable").toBe(true);
      host.dataset.chartingView = "current";
      expect(isShown(link), "when Current is selected").toBe(true);
      host.dataset.chartingView = "new";
      expect(isShown(link), "when Focus is selected").toBe(true);
    });
  });

  it("reveals the existing upload control in Focus and keeps it hidden in Current", () => {
    const upload = h("div", { className: "photoCard" }, h("div", { className: "photos" }, h(SessionPhotoUpload, { clientId: "client", sessionId: "visit" })));
    withWorkspaceStyles(upload, (host) => {
      const input = host.querySelector<HTMLInputElement>('[data-testid="session-photo-upload"] input[type="file"]')!;
      host.dataset.chartingView = "current";
      expect(isShown(input)).toBe(false);
      host.dataset.chartingView = "new";
      expect(isShown(input)).toBe(true);
      expect(input.disabled).toBe(false);
      expect(input.multiple).toBe(true);
      expect(input.labels?.[0]?.textContent).toContain("Upload photos");
    });
  });
});

describe("Charting V11 batch A", () => {
  it("opens the area editor on a fresh chart when the practitioner switches to New view", async () => {
    const el = document.createElement("div");
    document.body.append(el);
    const root = createRoot(el);
    const view = (v: "current" | "new") => inView(v, h(SessionBlocksView as never, { sessionId: "s1", clientId: "c1", blocks: [], orphanEntries: [] } as never));
    await act(async () => root.render(view("current")));
    expect(el.querySelector('[data-testid="add-settings-block-cta"]')).not.toBeNull();
    expect(el.querySelector("[data-regions]")).toBeNull();
    await act(async () => root.render(view("new")));
    expect(el.querySelector("[data-regions]")).not.toBeNull();
    await act(async () => root.unmount());
  });

  it("labels the visit's payment state for the header", () => {
    expect(chartPaymentBadge("chargeable")).toBe("Payment due");
    expect(chartPaymentBadge("no_session")).toBe("Payment due");
    expect(chartPaymentBadge("settled_owing")).toBe("Payment due");
    expect(chartPaymentBadge("paid")).toBe("Paid");
    expect(chartPaymentBadge("settled_cash")).toBe("Paid");
    expect(chartPaymentBadge("settled_e_transfer")).toBe("Paid");
    expect(chartPaymentBadge("settled_other")).toBe("Paid");
    expect(chartPaymentBadge("settled_waived")).toBe("Waived");
    expect(chartPaymentBadge("free")).toBe("No payment due");
    expect(chartPaymentBadge("processing")).toBe("Processing");
    expect(chartPaymentBadge("refunded")).toBe("Partly refunded");
    expect(chartPaymentBadge("refunded_full")).toBe("Refunded");
    expect(chartPaymentBadge("refund_pending")).toBe("Refund pending");
    expect(chartPaymentBadge("unavailable")).toBeNull();
    expect(chartPaymentBadge(null)).toBeNull();
  });

  it.each(["settled_cash_part", "settled_e_transfer_part", "settled_other_part"] as const)("shows %s as Part paid", (state) => {
    expect(chartPaymentBadge(state)).toBe("Part paid");
  });

  it("a part-paid bill reads Part paid with its balance on the chart, and unconfirmed money shows no balance", () => {
    expect(chartPaymentBadge("chargeable")).toBe("Payment due");
    expect(chartPaymentBadge("chargeable", true)).toBe("Part paid");
    expect(chartPaymentBadge("payment_not_confirmed")).toBe("Payment not confirmed");
    const state = (paymentBadge: string | null, partOwedCents: number | null) => visitStates({ appointmentStatus: "completed", chartedCount: 1, chartUnit: "block", paymentBadge, amountDue: null, partOwedCents }).payment;
    expect(state("Part paid", 6300)).toEqual({ done: false, label: "Part paid · Remaining balance $63.00" });
    expect(state("Payment not confirmed", null)).toEqual({ done: false, label: "Payment not confirmed" });
  });

  it("shows the bottom Payment due card with the amount and Checkout only when checkout is available, in New view", () => {
    const card = (appointmentId: string | null, view: "current" | "new" = "new") => {
      const el = document.createElement("div");
      el.innerHTML = renderToStaticMarkup(inView(view, h(ChartCheckout, { entry: appointmentId ? { kind: "checkout", appointmentId } : null, children: h(ChartPaymentDue, { due: { total: "$135.60 CAD", subtotal: "$120.00 CAD", tax: { label: "HST", amount: "$15.60 CAD" } } }) })));
      return el;
    };
    const shown = card("appt");
    expect(shown.textContent).toContain("Payment due · $135.60 CAD");
    expect(shown.querySelector('[data-testid="chart-payment-breakdown"]')?.textContent).toBe("Subtotal$120.00 CADHST$15.60 CADTotal$135.60 CAD");
    expect(shown.querySelectorAll("button")).toHaveLength(1);
    expect(card(null).textContent).toBe("");
    expect(card("appt", "current").textContent).toBe("");
    const noAmount = document.createElement("div");
    noAmount.innerHTML = renderToStaticMarkup(inView("new", h(ChartCheckout, { entry: { kind: "checkout", appointmentId: "appt" }, children: h(ChartPaymentDue, { due: null }) })));
    expect(noAmount.querySelector("h2")?.textContent).toBe("Payment due");
  });
});

describe("Charting V11 batch C", () => {
  const bar = (props: Record<string, unknown>) => {
    const el = document.createElement("div");
    el.innerHTML = renderToStaticMarkup(inView("new", h(ChartCheckout, { entry: null, children: h(ChartActionBarForTest as never, props as never) })));
    return el;
  };
  let ChartActionBarForTest: unknown;

  const finish = { sessionId: "s", doneHref: "/clients/c1?tab=sessions", aftercareExplained: false };
  const states = (payment: string | null, blocks = 1) => visitStates({ appointmentStatus: "completed", chartedCount: blocks, chartUnit: "block", paymentBadge: payment, amountDue: null });

  it("shows the three visit states and one Finish chart, never completing the appointment from the chart bar", async () => {
    ({ ChartActionBar: ChartActionBarForTest } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/ChartWorkspace"));
    const empty = bar({ states: states(null, 0), finish });
    expect(empty.textContent).toContain("Not charted yet");
    expect(Array.from(empty.querySelectorAll("button"), (b) => b.textContent)).toEqual(["Finish chart"]);

    const two = bar({ states: states("Payment due", 2), finish });
    expect(two.textContent).toContain("Charted · 2 blocks");
    expect(two.textContent).toContain("Completed");
    expect(two.textContent).toContain("Payment due");
    expect(two.textContent).not.toContain("Chart complete");
    expect(two.querySelector("a")).toBeNull();

    expect(bar({ states: states(chartPaymentBadge("settled_cash_part")), finish }).textContent).toContain("Part paid");
  });

  it("does not offer Finish chart on a chart that is finished", async () => {
    ({ ChartActionBar: ChartActionBarForTest } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/ChartWorkspace"));
    const done = { ...finish, finished: true };
    const labels = (el: HTMLElement) => Array.from(el.querySelectorAll("button"), (b) => b.textContent);
    const paid = document.createElement("div");
    paid.innerHTML = renderToStaticMarkup(inView("new", h(ChartCheckout, { entry: { kind: "checkout", appointmentId: "appt" }, children: h(ChartActionBarForTest as never, { states: states("Payment due"), finish: done } as never) })));
    expect(labels(paid)).toEqual(["Checkout"]);
    expect(bar({ states: states(null), finish: done }).innerHTML, "no empty bar when there is nothing to check out either").toBe("");
    expect(labels(bar({ states: states(null), finish: { ...finish, finished: false } }))).toEqual(["Finish chart"]);
  });

  it.each([
    ["refund_action", "Refund needs action at Stripe"],
    ["refund_needs_review", "Refund needs review"],
    ["refund_review", "Refund needs review"],
  ] as const)("shows %s in the chart bar as %s", (state, label) => {
    const paymentLabel = chartPaymentBadge(state);
    expect(paymentLabel).toBe(label);
    expect(bar({ states: states(paymentLabel), finish }).textContent).toContain(label);
  });
});

describe("Charting V11 batch D", () => {
  it("heads the finish section Aftercare, like the compact reference, with no separate review step", () => {
    const page = readFileSync("app/(app)/clients/[id]/sessions/[sessionId]/page.tsx", "utf8");
    expect(page).toContain('<NewViewOnlyStep n={4} title="Aftercare" />');
    expect(page).not.toContain('title="Review & finish"');
  });

  it("lays the area regions out as label-left rows from tablet width, like the reference", () => {
    const css = readFileSync("app/(app)/clients/[id]/sessions/[sessionId]/workspace.module.css", "utf8");
    expect(css).toMatch(/@media \(min-width: 640px\) \{\s*\[data-charting-view="new"\] \.editor \[data-region\] \{ display: grid; grid-template-columns: 5\.5rem minmax\(0, 1fr\);/);
    expect(css).toContain('[data-charting-view="new"] .editor [data-region] > span { text-transform: none;');
  });
});
