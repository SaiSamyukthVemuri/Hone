// @vitest-environment jsdom
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ChartingViewContext } from "@/components/charting-view-context";
import { AREA_REGIONS } from "@/lib/constants";
import { MultiAreaEditor } from "@/components/multi-area-editor";
import { ChartCheckout, ChartActionBar, ChartCheckoutButton } from "@/app/(app)/clients/[id]/sessions/[sessionId]/ChartWorkspace";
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

  it("limits both checkout entry points to eligible visits in New view", () => {
    const controls = (enabled: boolean) => h(ChartCheckout, {
      enabled, completedAppointmentId: "appt",
      children: h("div", null, h(ChartCheckoutButton), h(ChartActionBar)),
    });
    expect(render(controls(false)).textContent).not.toContain("Checkout");
    expect(render(controls(true), "current").textContent).not.toContain("Checkout");
    expect(render(controls(true)).textContent?.match(/Checkout/g)).toHaveLength(2);
  });

  it("compares only the same area and side and preserves zero readings", () => {
    const previous = [{ id: "a", primary_area: "Chin", side: "left", energy_level: 0 }];
    const current = [{ id: "b", primary_area: "Chin", side: "right", energy_level: 27 }];
    const table = () => render(h(TreatmentMemory, { previous, current, aftercare: false })).querySelector("tbody")!;
    expect(table().textContent).toBe("EL0—");
    current[0].side = "left";
    expect(table().textContent).toBe("EL027");
  });
});
