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
    expect(chartPaymentBadge("refunded")).toBe("Refunded");
    expect(chartPaymentBadge("refunded_full")).toBe("Refunded");
    expect(chartPaymentBadge("refund_pending")).toBe("Refund pending");
    expect(chartPaymentBadge("unavailable")).toBeNull();
    expect(chartPaymentBadge(null)).toBeNull();
  });

  it.each(["settled_cash_part", "settled_e_transfer_part", "settled_other_part"] as const)("shows %s as Part paid", (state) => {
    expect(chartPaymentBadge(state)).toBe("Part paid");
  });

  it("shows the bottom Payment due card with the amount and Checkout only when checkout is available, in New view", () => {
    const card = (appointmentId: string | null, view: "current" | "new" = "new") => {
      const el = document.createElement("div");
      el.innerHTML = renderToStaticMarkup(inView(view, h(ChartCheckout, { entry: appointmentId ? { kind: "checkout", appointmentId } : null, children: h(ChartPaymentDue, { amount: "$135.60" }) })));
      return el;
    };
    const shown = card("appt");
    expect(shown.textContent).toContain("Payment due · $135.60");
    expect(shown.textContent).toContain("Checkout is available before or after charting.");
    expect(shown.querySelectorAll("button")).toHaveLength(1);
    expect(card(null).textContent).toBe("");
    expect(card("appt", "current").textContent).toBe("");
    const noAmount = document.createElement("div");
    noAmount.innerHTML = renderToStaticMarkup(inView("new", h(ChartCheckout, { entry: { kind: "checkout", appointmentId: "appt" }, children: h(ChartPaymentDue, { amount: null }) })));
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

  it("labels the sticky bar like the reference and offers Complete chart through the existing visit completion", async () => {
    ({ ChartActionBar: ChartActionBarForTest } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/ChartWorkspace"));
    const needsBlock = bar({ blocks: 0, complete: { kind: "needs_block" }, paymentLabel: null });
    expect(needsBlock.textContent).toContain("Treatment chart");
    expect(needsBlock.textContent).toContain("Save each settings block before leaving this page");
    expect(Array.from(needsBlock.querySelectorAll("button"), (b) => b.textContent)).toContain("Complete chart");

    const ready = bar({ blocks: 2, complete: { kind: "ready", appointmentId: "appt", startsAt: "2026-12-13T10:00:00Z" }, paymentLabel: null });
    expect(ready.textContent).toContain("2 treatment blocks");
    expect(Array.from(ready.querySelectorAll("button"), (b) => b.textContent)).toContain("Complete chart");
    expect(ready.textContent).not.toContain("Mark completed");

    const done = bar({ blocks: 1, complete: { kind: "done", href: "/clients/c1?tab=sessions" }, paymentLabel: "Payment due" });
    expect(done.textContent).toContain("Chart complete");
    expect(done.textContent).toContain("Payment due");
    expect(done.querySelector('a[href="/clients/c1?tab=sessions"]')?.textContent).toBe("Back to Sessions");
    expect(done.textContent).not.toContain("Complete chart");

    const partPaid = bar({ blocks: 1, complete: { kind: "done", href: "/clients/c1?tab=sessions" }, paymentLabel: chartPaymentBadge("settled_cash_part") });
    expect(partPaid.textContent).toContain("Part paid");
  });

  it.each([
    ["refund_action", "Refund needs action at Stripe"],
    ["refund_needs_review", "Refund needs review"],
    ["refund_review", "Refund needs review"],
  ] as const)("shows %s in the header and completed chart bar as %s", (state, label) => {
    const paymentLabel = chartPaymentBadge(state);
    expect(paymentLabel).toBe(label);
    const completed = bar({ blocks: 1, complete: { kind: "done", href: "/clients/c1?tab=sessions" }, paymentLabel });
    expect(completed.textContent).toContain(label);
  });
});

describe("Charting V11 batch D", () => {
  it("heads the finish section like the reference and says there is no separate review step", () => {
    const page = readFileSync("app/(app)/clients/[id]/sessions/[sessionId]/page.tsx", "utf8");
    expect(page).toContain('title={finishState.completion.kind === "completed" ? "Visit documentation" : "Visit documentation & completion"}');
    expect(page).toContain("Finish on this page. No separate review step.");
    expect(page).not.toContain('title="Review & finish"');
  });

  it("lays the area regions out as label-left rows from tablet width, like the reference", () => {
    const css = readFileSync("app/(app)/clients/[id]/sessions/[sessionId]/workspace.module.css", "utf8");
    expect(css).toMatch(/@media \(min-width: 640px\) \{\s*\[data-charting-view="new"\] \.editor \[data-region\] \{ display: grid; grid-template-columns: 5\.5rem minmax\(0, 1fr\);/);
    expect(css).toContain('[data-charting-view="new"] .editor [data-region] > span { text-transform: none;');
  });
});
