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

it.each(["offline", "refused"])("offers a retry instead of reporting no times after a failed visit week lookup (%s)", async (failure) => {
  const today = "2026-12-27";
  if (failure === "offline") actions.load.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  else actions.load.mockResolvedValueOnce({ ok: false, code: "unavailable", error: "Try later" });
  actions.load.mockResolvedValueOnce({
    ok: true,
    dueLine: null,
    days: [{ date: today, slots: [{ start: today + "T10:00:00Z", end: today + "T10:30:00Z", startLabel: "10:00 AM" }] }],
  });
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () => root.render(createElement(VisitBooking, {
      slug: "studio",
      services: [{ id: "service", name: "Synthetic Consult", durationMinutes: 30 }],
      firstVisit: false,
      today,
      maxDate: today,
      timeZoneLabel: "UTC", pageOwner: "owner",
    })));
    expect(container.textContent).not.toContain("No times this day");
    expect(container.querySelector('[aria-label*="no times"]')).toBeNull();
    const retry = [...container.querySelectorAll("button")].find((item) => item.textContent?.trim() === "Try again");
    expect(retry).toBeDefined();
    await act(async () => retry!.click());
    expect(container.textContent).toContain("10:00 AM");
    expect(container.textContent).not.toContain("Try again");
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("");
  } finally {
    await act(async () => root.unmount());
  }
});

it("keeps the selected time if the reservation response is lost", async () => {
  actions.push.mockClear();
  const hold = Promise.withResolvers<never>();
  actions.hold.mockReset().mockReturnValue(hold.promise);
  actions.load.mockResolvedValueOnce({ ok: true, dueLine: null, days: [{
    date: "2030-01-07", slots: [{ start: "2030-01-07T10:00:00Z", end: "2030-01-07T10:30:00Z", startLabel: "10:00 AM" }],
  }] });
  const container = document.createElement("div");
  const root = createRoot(container);
  const button = (label: string) => [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === label)!;
  try {
    await act(async () => root.render(createElement(VisitBooking, {
      slug: "studio", services: [{ id: "s", name: "Consult", durationMinutes: 30 }],
      firstVisit: false, today: "2030-01-07", maxDate: "2030-01-14", timeZoneLabel: "UTC", pageOwner: "owner",
    })));
    await act(async () => button("10:00 AM").click());
    const reserve = button("Reserve this time");
    await act(async () => {
      reserve.click();
      reserve.click();
    });
    const locked = button("10:00 AM").matches(":disabled");
    await act(async () => hold.reject(new TypeError("Failed to fetch")));
    expect(locked).toBe(true);
    expect(container.querySelector('[role=alert]')?.textContent).toMatch(/connection/i);
    expect(button("Reserve this time").disabled).toBe(false);
    expect(actions.hold).toHaveBeenCalledOnce();
    expect(actions.push).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
  }
});
