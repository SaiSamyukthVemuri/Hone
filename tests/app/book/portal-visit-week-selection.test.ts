// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { VisitBooking } from "@/app/book/[slug]/visit/VisitBooking";

const actions = vi.hoisted(() => ({ hold: vi.fn(), load: vi.fn(), push: vi.fn() }));
vi.mock("@/app/portal/rebook-actions", () => ({
  holdPortalSlotAction: actions.hold,
  loadPortalVisitWeekAction: actions.load,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: actions.push }) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("requires a fresh time selection after navigating either direction between weeks", async () => {
  const today = "2026-12-27";
  const next = "2027-01-03";
  actions.load.mockImplementation(async ({ weekStart }: { weekStart: string }) => ({
    ok: true,
    dueLine: null,
    days: (weekStart === today ? [today, "2027-01-01"] : [next]).map((date) => ({
      date,
      slots: [{
        start: `${date}T10:00:00Z`,
        end: `${date}T10:30:00Z`,
        startLabel: "10:00 AM",
      }],
    })),
  }));
  actions.hold.mockResolvedValue({ ok: true, holdId: "current-hold" });
  const container = document.createElement("div");
  const root = createRoot(container);
  const button = (label: string) => {
    const found = [...container.querySelectorAll("button")].find((item) =>
      (item.getAttribute("aria-label") ?? item.textContent?.trim()) === label,
    );
    expect(found).toBeDefined();
    return found!;
  };
  const click = async (label: string) => {
    await act(async () => button(label).click());
  };
  const reserve = "Reserve this time";

  try {
    await act(async () => root.render(createElement(VisitBooking, {
      slug: "studio",
      services: [{ id: "service", name: "Synthetic Consult", durationMinutes: 30 }],
      firstVisit: false,
      today,
      maxDate: "2027-01-03",
      timeZoneLabel: "UTC",
      pageOwner: "owner",
    })));
    await click("10:00 AM");
    await click("Friday, January 1");
    expect(button(reserve).disabled).toBe(true);
    expect([...container.querySelectorAll("h3")].map((h) => h.textContent)).toContain("Friday, January 1");
    await click("10:00 AM");
    expect(container.textContent).toContain("Friday, January 1 · 10:00 AM");
    expect(button(reserve).disabled).toBe(false);

    await click("Next week");
    expect(actions.load).toHaveBeenLastCalledWith({ serviceId: "service", weekStart: next });
    expect(button("Sunday, January 3").getAttribute("aria-pressed")).toBe("true");
    expect(button("Friday, January 8, no times").disabled).toBe(true);
    expect(button(reserve).disabled).toBe(true);
    await click(reserve);
    expect(actions.hold).not.toHaveBeenCalled();

    await click("10:00 AM");
    await click("Previous week");
    expect(actions.load).toHaveBeenLastCalledWith({ serviceId: "service", weekStart: today });
    expect(button("Sunday, December 27").getAttribute("aria-pressed")).toBe("true");
    expect(button("Friday, January 1").disabled).toBe(false);
    expect(button(reserve).disabled).toBe(true);

    await click("10:00 AM");
    await click(reserve);
    expect(actions.hold).toHaveBeenCalledTimes(1);
    const payload = actions.hold.mock.calls[0]?.[0] as FormData;
    expect(payload.get("startsAt")).toBe(`${today}T10:00:00Z`);
    expect(payload.get("page_owner"), "the page says whose it is").toBe("owner");
    expect(actions.push).toHaveBeenCalledWith("/book/studio/visit/finish?hold=current-hold");
  } finally {
    await act(async () => root.unmount());
  }
});
