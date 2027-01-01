// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  replace: vi.fn(), push: vi.fn(), refresh: vi.fn(), cancel: vi.fn(),
  confirm: null as null | (() => void), moved: null as null | ((r: Record<string, string>) => void),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: h.replace, push: h.push, refresh: h.refresh }) }));
vi.mock("@/app/(app)/calendar/actions", () => ({ cancelAppointmentAction: h.cancel }));
vi.mock("@/components/confirm-dialog", () => ({ ConfirmDialog: (p: { onConfirm: () => void }) => { h.confirm = p.onConfirm; return null; } }));
vi.mock("@/app/(app)/calendar/MoveAppointmentDialog", () => ({ default: (p: { onMoved: typeof h.moved }) => { h.moved = p.onMoved; return null; } }));
import { PractitionerCancelForm } from "@/app/(app)/calendar/PractitionerCancelForm";
import { MoveAppointmentButton } from "@/app/(app)/calendar/MoveAppointmentButton";
import { AppointmentPreviewDrawer } from "@/app/(app)/calendar/AppointmentPreviewDrawer";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const VISIT = "/calendar/visit-1";
let host: HTMLElement;
const render = (el: ReturnType<typeof createElement>) => act(() => createRoot(host).render(el));
beforeEach(() => {
  vi.clearAllMocks();
  host = document.createElement("div");
  window.history.replaceState(null, "", `${VISIT}?client_email=not_sent&from=week`);
});

describe("an older client-email warning does not outlive the next change", () => {
  const cancel = async (result: object) => {
    h.cancel.mockResolvedValue(result);
    render(createElement(PractitionerCancelForm, { appointmentId: "visit-1" }));
    await act(async () => { h.confirm!(); });
  };
  it("a cancellation whose email went out drops the warning", async () => {
    await cancel({ ok: true });
    expect(h.replace).toHaveBeenCalledExactlyOnceWith(`${VISIT}?from=week&cancelled=1`);
  });
  it("a cancellation whose email has its own problem shows that one", async () => {
    await cancel({ ok: true, clientEmail: "closed" });
    expect(h.replace).toHaveBeenCalledExactlyOnceWith(`${VISIT}?from=week&cancelled=1&client_email=closed`);
  });
  it("a refused cancellation changes nothing", async () => {
    await cancel({ ok: false, error: "no" });
    expect(h.replace).not.toHaveBeenCalled();
  });

  const move = (notificationStatus: string, onMoved?: () => void) => {
    const appointment = { id: "visit-1" } as never;
    render(createElement(MoveAppointmentButton, { appointment, studioTimezone: "UTC", timeFormat: "12h", onMoved }));
    act(() => h.moved!({ startsAt: "", endsAt: "", notificationStatus, message: "Result of the move." }));
  };
  it.each(["sent", "degraded", "closed", "no_address"])("a move that ends %s drops the warning and shows its own result", (status) => {
    move(status);
    expect(h.replace).toHaveBeenCalledExactlyOnceWith(`${VISIT}?from=week`);
    expect(h.refresh).toHaveBeenCalledTimes(1);
    const notice = host.querySelector('[role="status"]')!;
    expect(notice.textContent).toBe("Result of the move.");
    expect(notice.className.includes("amber")).toBe(status !== "sent");
  });
  it("a move without an older warning leaves the address alone", () => {
    window.history.replaceState(null, "", VISIT);
    move("sent");
    expect(h.replace).not.toHaveBeenCalled();
    expect(h.refresh).toHaveBeenCalledTimes(1);
  });
  it.each([["degraded", "unconfirmed"], ["closed", "closed"], ["no_address", "no_address"]])(
    "a move from the calendar that ends %s opens the visit with that warning", (status, problem) => {
      const onMoved = vi.fn();
      move(status, onMoved);
      expect(h.push).toHaveBeenCalledExactlyOnceWith(`${VISIT}?client_email=${problem}`);
      expect(onMoved).not.toHaveBeenCalled();
    });
  it("keeps the calendar week the move started from, as the details link does", () => {
    const appointment = {
      id: "visit-1", status: "confirmed", duration_minutes: 30, starts_at: "2099-01-05T15:00:00Z", ends_at: "2099-01-05T15:30:00Z",
      client: { name: "Mo" }, service: null, practitioner: null,
    } as never;
    const onClose = vi.fn();
    render(createElement(AppointmentPreviewDrawer, { appointment, studioTimezone: "UTC", timeFormat: "12h", returnTo: "?view=week&week=2099-01-04", onClose }));
    expect(host.querySelector("a")!.getAttribute("href")).toBe(`${VISIT}?view=week&week=2099-01-04`);
    act(() => h.moved!({ startsAt: "", endsAt: "", notificationStatus: "no_address", message: "Result of the move." }));
    expect(h.push).toHaveBeenCalledExactlyOnceWith(`${VISIT}?view=week&week=2099-01-04&client_email=no_address`);
  });
});
