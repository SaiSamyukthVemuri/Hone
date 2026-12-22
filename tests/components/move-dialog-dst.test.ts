// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
const loadSlots = vi.fn();
const move = vi.fn();
vi.mock("@/app/(app)/calendar/move-appointment-actions", () => ({
  loadMoveSlotsAction: (...args: unknown[]) => loadSlots(...args),
  moveAppointmentAction: (...args: unknown[]) => move(...args),
}));
const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { default: MoveAppointmentDialog } = await import("@/app/(app)/calendar/MoveAppointmentDialog");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function mount() {
  loadSlots.mockResolvedValue({
    ok: true,
    slots: [],
    canUseCustomTime: true,
    reassignEnabled: false,
    eligiblePractitioners: [{ id: "practitioner", displayName: "Owner" }],
    holderMustBeValid: true,
    currentPractitionerId: "practitioner",
    currentPractitionerValid: true,
  });
  move.mockReset();
  move.mockResolvedValue({ ok: true });
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const button = (name: string) => [...host.querySelectorAll("button")].find((el) => el.textContent === name);
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  const change = async (input: HTMLInputElement, value: string) => {
    await act(async () => {
      setValue.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  await act(async () => {
    root.render(createElement(MoveAppointmentDialog, {
      open: true,
      onClose: vi.fn(),
      onMoved: vi.fn(),
      appointment: { id: "appointment", startsAt: "2030-02-09T19:00:00Z", endsAt: "2030-02-09T19:45:00Z", durationMinutes: 45, clientName: null, serviceName: null },
      studioTimezone: "America/Toronto",
      timeFormat: "12h",
    }));
  });
  await act(async () => button("Custom time")!.click());
  await act(async () => button("Type a time instead")!.click());
  const typeAt = async (date: string, time: string) => {
    await change(host.querySelector('input[type="date"]')!, date);
    await change(host.querySelector<HTMLInputElement>('input[aria-label="Custom time"]')!, time);
    await act(async () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  };
  return { host, button, typeAt, done: () => { act(() => root.unmount()); host.remove(); } };
}

it("refuses a time the clocks skip and moves to the alternative the owner picks", async () => {
  const ui = await mount();
  try {
    await ui.typeAt("2030-03-10", "2:30 AM");
    expect(ui.host.querySelector('[role="alert"]')?.textContent).toContain("2:30 AM doesn't exist on Mar 10, 2030: the clocks go forward.");
    expect(ui.button("Move appointment")!.disabled).toBe(true);
    await act(async () => ui.button("3:30 AM")!.click());
    expect(ui.host.querySelector('[role="alert"]')).toBeNull();
    await act(async () => ui.button("Move appointment")!.click());
    expect(move).toHaveBeenCalledOnce();
    expect(move.mock.calls[0][0]).toMatchObject({ localDate: "2030-03-10", localTime: "03:30", chosenStartsAt: "2030-03-10T07:30:00.000Z" });
  } finally {
    ui.done();
  }
});

it("asks which 1:30 AM on the fall-back day and moves to the one chosen", async () => {
  const ui = await mount();
  try {
    await ui.typeAt("2030-11-03", "1:30 AM");
    expect(ui.host.querySelector('[role="alert"]')?.textContent).toContain("1:30 AM happens twice on Nov 3, 2030: the clocks go back.");
    expect(ui.button("Move appointment")!.disabled).toBe(true);
    await act(async () => ui.button("1:30 AM EST (second)")!.click());
    await act(async () => ui.button("Move appointment")!.click());
    expect(move.mock.calls[0][0]).toMatchObject({ localDate: "2030-11-03", localTime: "01:30", chosenStartsAt: "2030-11-03T06:30:00.000Z" });
  } finally {
    ui.done();
  }
});
