// @vitest-environment jsdom
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ChartingViewContext } from "@/components/charting-view-context";
import { AREA_REGIONS } from "@/lib/constants";
import { MultiAreaEditor } from "@/components/multi-area-editor";
import { ChartCheckout, ChartActionBar, ChartCheckoutButton } from "@/app/(app)/clients/[id]/sessions/[sessionId]/ChartWorkspace";
import { chartCheckoutAppointmentId } from "@/app/(app)/clients/[id]/sessions/[sessionId]/chart-checkout-entry";
import type { SessionPaymentEligibility } from "@/lib/billing/session-payment-types";
import { TreatmentMemory } from "@/app/(app)/clients/[id]/sessions/[sessionId]/TreatmentMemory";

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
      expect(Array.from(region.querySelectorAll("button"), b => b.textContent)).toEqual(group.areas);
    }
    expect(el.querySelector('[data-region] button[aria-pressed=true]')?.textContent).toBe("Chin");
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

  it("offers checkout only for a completed visit that still owes payment, read from the real eligibility object", () => {
    expect(chartCheckoutAppointmentId(null, "chargeable")).toBeNull();
    expect(chartCheckoutAppointmentId(blocked("confirmed"), "chargeable")).toBeNull();
    expect(chartCheckoutAppointmentId(blocked("cancelled"), "chargeable")).toBeNull();
    expect(chartCheckoutAppointmentId({ ...blocked("completed"), appointment: { id: null, status: "completed", startsAt: null } }, "chargeable")).toBeNull();
    for (const settled of ["paid", "processing", "settled_cash", "settled_waived", "refunded", "unavailable", "free"] as const) {
      expect(chartCheckoutAppointmentId(noCard, settled)).toBeNull();
    }
    expect(chartCheckoutAppointmentId(noCard, null)).toBeNull();
    for (const owed of ["chargeable", "no_session", "settled_owing"] as const) {
      expect(chartCheckoutAppointmentId(noCard, owed)).toBe("appt");
    }
  });

  it("renders both checkout entry points only when there is a visit to check out, and only in New view", () => {
    const controls = (eligibility: SessionPaymentEligibility | null, state: "chargeable" | "paid") => h(ChartCheckout, {
      appointmentId: chartCheckoutAppointmentId(eligibility, state),
      children: h("div", null, h(ChartCheckoutButton), h(ChartActionBar)),
    });
    expect(render(controls(blocked("confirmed"), "chargeable")).textContent).not.toContain("Checkout");
    expect(render(controls(noCard, "paid")).textContent).not.toContain("Checkout");
    expect(render(controls(noCard, "chargeable"), "current").textContent).not.toContain("Checkout");
    expect(render(controls(noCard, "chargeable")).textContent?.match(/Checkout/g)).toHaveLength(2);
  });

  it("compares only the same area and side and preserves zero readings", () => {
    const previous = [{ id: "a", primary_area: "Chin", side: "left", energy_level: 0 }];
    const current = [{ id: "b", primary_area: "Chin", side: "right", energy_level: 27 }];
    const table = () => render(h(TreatmentMemory, { previous, current, aftercare: false })).querySelector("tbody")!;
    expect(table().textContent).toBe("EL0None");
    current[0].side = "left";
    expect(table().textContent).toBe("EL027");
  });
});
