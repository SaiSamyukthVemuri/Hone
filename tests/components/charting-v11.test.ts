// @vitest-environment jsdom
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ChartingViewContext } from "@/components/charting-view-context";
import { AREA_REGIONS } from "@/lib/constants";
import { MultiAreaEditor } from "@/components/multi-area-editor";
import { ChartCheckout, ChartActionBar, ChartCheckoutButton } from "@/app/(app)/clients/[id]/sessions/[sessionId]/ChartWorkspace";
import { chartCheckoutEntry } from "@/app/(app)/clients/[id]/sessions/[sessionId]/chart-checkout-entry";
import type { SessionPaymentEligibility } from "@/lib/billing/session-payment-types";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

function render(child: React.ReactNode, view: "current" | "new" = "new") {
  const el = document.createElement("div");
  el.innerHTML = renderToStaticMarkup(h(ChartingViewContext.Provider, {
    value: { view, setView: vi.fn(), notice: null },
  }, child));
  return el;
}

describe("Charting V11", () => {
  it("renders every group, marks the selected area and keeps custom entry available", () => {
    const el = render(h(MultiAreaEditor, { value: [{ area: "Chin", laterality: "left" }], onChange: vi.fn(), idPrefix: "test" }));
    for (const group of AREA_REGIONS) {
      const region = Array.from(el.querySelectorAll("[data-region]")).find(n => n.getAttribute("data-region") === group.region)!;
      expect(Array.from(region.querySelectorAll("button[data-area-choice]"), b => b.textContent)).toEqual(group.areas);
    }
    expect(el.querySelector('[data-region] button[data-area-choice][aria-pressed=true]')?.textContent).toBe("Chin");
    expect(el.textContent).toContain("Other");
  });

  const blocked = (status: string | null): SessionPaymentEligibility => ({
    eligible: false,
    blockingReasons: [`Appointment is not completed (current status: ${status}).`],
    session: { id: "s", modality: "electrolysis", startedAt: "2026-12-13T10:00:00Z", endedAt: null, pricePaidCents: null },
    appointment: { id: "appt", status, startsAt: "2026-12-13T10:00:00Z" },
    client: null, card: null, cardAuthorization: null, existingAttempts: [],
  });
  const noCard = blocked("completed");
  if (!noCard.eligible) noCard.blockingReasons = ["This client has no card on file."];

  it("offers checkout for a confirmed or completed visit that still owes payment, read from the real eligibility object", () => {
    expect(chartCheckoutEntry(null, "chargeable")).toBeNull();
    expect(chartCheckoutEntry(blocked("confirmed"), "chargeable")?.kind).toBe("finish_and_checkout");
    expect(chartCheckoutEntry(blocked("cancelled"), "chargeable")).toBeNull();
    expect(chartCheckoutEntry({ ...blocked("completed"), appointment: { id: null, status: "completed", startsAt: null } }, "chargeable")).toBeNull();
    for (const settled of ["paid", "processing", "settled_cash", "settled_waived", "refunded", "unavailable", "free"] as const) {
      expect(chartCheckoutEntry(noCard, settled)).toBeNull();
    }
    expect(chartCheckoutEntry(noCard, null)).toBeNull();
    for (const owed of ["chargeable", "no_session", "settled_owing"] as const) {
      expect(chartCheckoutEntry(noCard, owed)).toEqual({ kind: "checkout", appointmentId: "appt" });
    }
  });

  it("renders both checkout entry points only when there is a visit to check out, and only in New view", () => {
    const controls = (eligibility: SessionPaymentEligibility | null, state: "chargeable" | "paid") => h(ChartCheckout, {
      entry: chartCheckoutEntry(eligibility, state),
      children: h("div", null, h(ChartCheckoutButton), h(ChartActionBar, {
        states: { appointment: null, chart: { done: false, label: "Not charted yet" }, payment: null },
        finish: { sessionId: "s", doneHref: "/x", aftercareExplained: true },
      })),
    });
    expect(render(controls(blocked("cancelled"), "chargeable")).textContent).not.toContain("Checkout");
    expect(render(controls(blocked("confirmed"), "chargeable")).textContent?.match(/Checkout/g)).toHaveLength(2);
    expect(render(controls(noCard, "paid")).textContent).not.toContain("Checkout");
    expect(render(controls(noCard, "chargeable"), "current").textContent).not.toContain("Checkout");
    expect(render(controls(noCard, "chargeable")).textContent?.match(/Checkout/g)).toHaveLength(2);
  });

});
