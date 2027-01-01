// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const move = vi.fn();
vi.mock("@/app/(app)/calendar/move-appointment-actions", () => ({
  loadMoveSlotsAction: async () => ({
    ok: true, slots: [{ start: "2030-11-11T20:30:00.000Z", end: "2030-11-11T21:15:00.000Z", label: "3:30 PM" }], canUseCustomTime: false, reassignEnabled: false,
    eligiblePractitioners: [], holderMustBeValid: false, currentPractitionerId: "practitioner", currentPractitionerValid: true,
  }),
  moveAppointmentAction: (...args: unknown[]) => move(...args),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }), useSearchParams: () => new URLSearchParams() }));

const { act, createElement, useState } = await import("react");
const { createRoot } = await import("react-dom/client");
const { AppointmentPreviewDrawer } = await import("@/app/(app)/calendar/AppointmentPreviewDrawer");
const { MoveAppointmentButton } = await import("@/app/(app)/calendar/MoveAppointmentButton");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOTICE = "Synthetic reminder notice.";
const moved = (reminderNotice: string | null) => ({
  ok: true, appointmentId: "appointment", startsAt: "2030-11-11T20:30:00.000Z", endsAt: "2030-11-11T21:15:00.000Z",
  resultKind: "moved", notificationStatus: "sent", message: "Appointment moved.", reminderNotice,
});
const visit = {
  id: "appointment", starts_at: "2030-11-09T19:00:00Z", ends_at: "2030-11-09T19:45:00Z", duration_minutes: 45, status: "confirmed",
  client: null, service: null, practitioner: null,
};
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => { host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host); move.mockReset(); });
afterEach(() => { act(() => root.unmount()); host.remove(); });
const buttons = (name: string) => [...host.querySelectorAll("button")].filter((el) => el.textContent === name);

function Drawer() {
  const [open, setOpen] = useState(true);
  return createElement(AppointmentPreviewDrawer, {
    appointment: (open ? visit : null) as never, studioTimezone: "America/Toronto", timeFormat: "12h", returnTo: "", onClose: () => setOpen(false),
  });
}
async function moveIt() {
  await act(async () => buttons("Move appointment")[0].click());
  await act(async () => buttons("3:30 PM")[0].click());
  await act(async () => buttons("Move appointment").at(-1)!.click());
  expect(move).toHaveBeenCalledOnce();
}

describe("calendar preview", () => {
  it("keeps the notice on screen after the preview closes, until staff close it", async () => {
    move.mockResolvedValue(moved(NOTICE));
    await act(async () => root.render(createElement(Drawer)));
    await moveIt();
    expect(host.querySelector('[aria-label="Appointment preview"]')).toBeNull();
    const dialog = host.querySelector('[role="alertdialog"]');
    expect(dialog?.textContent).toContain("Appointment moved.");
    expect(dialog?.textContent).toContain(NOTICE);
    await act(async () => buttons("Close")[0].click());
    expect(host.textContent).toBe("");
  });
  it("CONTROL: closes with nothing left on screen when there is no notice", async () => {
    move.mockResolvedValue(moved(null));
    await act(async () => root.render(createElement(Drawer)));
    await moveIt();
    expect(host.textContent).toBe("");
  });
});

describe("visit page", () => {
  const button = () => createElement(MoveAppointmentButton, {
    appointment: { id: visit.id, startsAt: visit.starts_at, endsAt: visit.ends_at, durationMinutes: 45, clientName: null, serviceName: null },
    studioTimezone: "America/Toronto", timeFormat: "12h",
  });
  it("shows the notice under the move message", async () => {
    move.mockResolvedValue(moved(NOTICE));
    await act(async () => root.render(button()));
    await moveIt();
    expect([...host.querySelectorAll('[role="status"]')].map((el) => el.textContent)).toEqual(["Appointment moved.", NOTICE]);
  });
  it("CONTROL: shows only the move message when there is no notice", async () => {
    move.mockResolvedValue(moved(null));
    await act(async () => root.render(button()));
    await moveIt();
    expect([...host.querySelectorAll('[role="status"]')].map((el) => el.textContent)).toEqual(["Appointment moved."]);
  });
});
