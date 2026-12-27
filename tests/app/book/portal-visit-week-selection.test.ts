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
  const today = "2026-12-13";
  const next = "2026-12-20";
  actions.load.mockImplementation(async ({ weekStart }: { weekStart: string }) => ({
    ok: true,
    dueLine: null,
    days: [{ date: weekStart, slots: [{
      start: `${weekStart}T10:00:00Z`,
      end: `${weekStart}T10:30:00Z`,
      startLabel: "10:00 AM",
    }] }],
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
    expect(button(reserve).disabled).toBe(false);

    await click("Next week");
    expect(actions.load).toHaveBeenLastCalledWith({ serviceId: "service", weekStart: next });
    expect(button(reserve).disabled).toBe(true);
    await click(reserve);
    expect(actions.hold).not.toHaveBeenCalled();

    await click("10:00 AM");
    await click("Previous week");
    expect(actions.load).toHaveBeenLastCalledWith({ serviceId: "service", weekStart: today });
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

it("says the times could not be loaded, never that the day is empty, and tries again", async () => {
  actions.load.mockReset();
  actions.load.mockResolvedValueOnce({ ok: false, error: "Times could not be loaded." });
  actions.load.mockResolvedValue({ ok: true, dueLine: null, days: [{ date: "2026-12-13", slots: [{ start: "2026-12-13T10:00:00Z", end: "2026-12-13T10:30:00Z", startLabel: "10:00 AM" }] }] });
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () => root.render(createElement(VisitBooking, {
      pageOwner: "owner",
      slug: "studio",
      services: [
        { id: "one", name: "Synthetic Consult", durationMinutes: 30 },
        { id: "two", name: "Synthetic Visit", durationMinutes: 60 },
      ],
      firstVisit: false,
      today: "2026-12-13",
      maxDate: "2027-01-03",
      timeZoneLabel: "UTC",
    })));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Times could not be loaded.");
    expect(container.textContent).not.toContain("No times this day");
    await act(async () => [...container.querySelectorAll("button")].find((item) => item.textContent === "Try again")!.click());
    expect(container.textContent).toContain("10:00 AM");
    expect(container.textContent).not.toContain("could not be loaded");

    await act(async () => container.querySelector<HTMLInputElement>('input[type="radio"][value="two"]')!.click());
    expect(actions.load).toHaveBeenLastCalledWith({ serviceId: "two", weekStart: "2026-12-13" });
  } finally {
    await act(async () => root.unmount());
  }
});
