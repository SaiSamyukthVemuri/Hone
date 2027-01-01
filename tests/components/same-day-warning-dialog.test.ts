// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { describeSameDay, type SameDayWarning } from "@/lib/booking/same-day-shared";
import { adoptStudioClock } from "@/lib/booking/studio-clock";

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { SameDayWarningDialog } = await import("@/components/booking/SameDayWarningDialog");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const warning: SameDayWarning = {
  localDate: "2030-03-10",
  timezone: "America/New_York",
  proposed: { startsAt: "2030-03-11T03:30:00.000Z", durationMinutes: 90 },
  existing: [{ startsAt: "2030-03-10T13:00:00.000Z", durationMinutes: 30, serviceName: null }],
  ack: "synthetic-ack",
};

describe("same-day copy", () => {
  it("shows each time in the studio's timezone with its duration, and the studio-local date", () => {
    const copy = describeSameDay(warning);
    expect(copy.title).toBe("This client already has an appointment on Sunday, March 10");
    expect(copy.lines).toEqual([
      { label: "This booking", time: "11:30 PM", duration: "1 hr 30 min", detail: null },
      { label: "Already booked", time: "9:00 AM", duration: "30 min", detail: null },
    ]);
  });

  it("shows the studio's time, not the hour an out-of-date browser would work out", () => {
    // The server says Chicago stays on UTC-5 all winter; the rules built into this runtime say UTC-6.
    const timezone = "America/Chicago";
    adoptStudioClock({ timeZone: timezone, until: Date.UTC(2031, 0, 1), offsets: [[0, -300]] });
    const winter: SameDayWarning = {
      ...warning,
      localDate: "2030-01-15",
      timezone,
      proposed: { startsAt: "2030-01-15T22:00:00.000Z", durationMinutes: 60 },
      existing: [{ startsAt: "2030-01-15T17:30:00.000Z", durationMinutes: 30, serviceName: null }],
    };
    expect(describeSameDay(winter).lines.map((line) => line.time)).toEqual(["5:00 PM", "12:30 PM"]);
  });

  it("uses the studio's 24-hour clock when that is its setting", () => {
    expect(describeSameDay({ ...warning, timeFormat: "24h" }).lines.map((line) => line.time)).toEqual(["23:30", "09:00"]);
  });

  it("addresses staff about the client, and has no em dashes or internal codes", () => {
    const copy = describeSameDay({ ...warning, existing: [...warning.existing, warning.existing[0]] });
    expect(copy.title).toBe("This client already has an appointment on Sunday, March 10");
    expect(copy.description).toMatch(/already 2 appointments/);
    expect(JSON.stringify(copy)).not.toMatch(/—|same_day|ack/);
  });
});

describe("same-day dialog", () => {
  let cleanup: () => void = () => {};
  afterEach(() => cleanup());

  function mount(props: Partial<Parameters<typeof SameDayWarningDialog>[0]> = {}) {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    const onKeepBoth = vi.fn();
    const onChooseAnother = vi.fn();
    act(() => root.render(createElement(SameDayWarningDialog, { warning, onKeepBoth, onChooseAnother, ...props })));
    cleanup = () => {
      act(() => root.unmount());
      host.remove();
    };
    return { host, onKeepBoth, onChooseAnother };
  }

  it("renders nothing without a warning", () => {
    const { host } = mount({ warning: null });
    expect(host.innerHTML).toBe("");
  });

  it("is an accessible alert dialog with both appointments and the two actions", () => {
    const { host, onKeepBoth } = mount();
    const dialog = host.querySelector('[role="alertdialog"]')!;
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.textContent).toContain("11:30 PM · 1 hr 30 min");
    expect(dialog.textContent).toContain("9:00 AM · 30 min");
    const buttons = [...dialog.querySelectorAll("button")];
    expect(buttons.map((b) => b.textContent)).toEqual(["Choose another time", "Keep both appointments"]);
    act(() => buttons[1].click());
    expect(onKeepBoth).toHaveBeenCalledWith("synthetic-ack");
  });

  it("Escape chooses another time; focus starts inside the dialog", () => {
    const { host, onChooseAnother } = mount();
    expect(host.contains(document.activeElement)).toBe(true);
    act(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(onChooseAnother).toHaveBeenCalledOnce();
  });

  it("while booking, both actions are disabled", () => {
    const { host } = mount({ pending: true });
    for (const b of host.querySelectorAll("button")) expect((b as HTMLButtonElement).disabled).toBe(true);
  });
});
