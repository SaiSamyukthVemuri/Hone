// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOTICE = "Synthetic reminder notice.";
const result = vi.hoisted(() => ({ reminderNotice: null as string | null }));
type DialogProps = { open: boolean; onSaved: (r: unknown) => void };
vi.mock("@/app/(app)/calendar/EditAppointmentDialog", () => ({
  default: ({ open, onSaved }: DialogProps) =>
    open ? createElement("button", { onClick: () => onSaved({ ok: true, message: "Appointment updated.", reminderNotice: result.reminderNotice }) }, "Save") : null,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }), useSearchParams: () => new URLSearchParams() }));
vi.mock("@/app/(app)/calendar/MoveAppointmentButton", () => ({ MoveAppointmentButton: () => null }));

import { AppointmentPreviewDrawer } from "@/app/(app)/calendar/AppointmentPreviewDrawer";
import { EditAppointmentButton, EditNoticeHost } from "@/app/(app)/calendar/EditAppointmentButton";

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  result.reminderNotice = null;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const click = (name: string) => act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent === name)!.click());
const alertText = () => host.querySelector('[role="alertdialog"]')?.textContent ?? null;

function DayList() {
  const [listed, setListed] = useState(true);
  return createElement(EditNoticeHost, null, listed ? createElement(EditAppointmentButton, { appointmentId: "a", label: "Edit", onSaved: () => setListed(false) }) : "No visits");
}
const visit = { id: "a", starts_at: "2099-11-09T19:00:00Z", ends_at: "2099-11-09T19:45:00Z", duration_minutes: 45, status: "confirmed", client: null, service: null, practitioner: null };
function Preview() {
  const [open, setOpen] = useState(true);
  return createElement(AppointmentPreviewDrawer, { appointment: (open ? visit : null) as never, studioTimezone: "America/Toronto", timeFormat: "12h", returnTo: "", onClose: () => setOpen(false) });
}

describe("the reminder notice after an edit", () => {
  it("stays on the dashboard after the edited visit leaves the day, until staff close it", async () => {
    result.reminderNotice = NOTICE;
    await act(async () => root.render(createElement(DayList)));
    await click("Edit");
    await click("Save");
    expect(host.textContent).toContain("No visits");
    expect(alertText()).toContain(NOTICE);
    await click("Close");
    expect(alertText()).toBeNull();
  });
  it("stays after the calendar preview closes", async () => {
    result.reminderNotice = NOTICE;
    await act(async () => root.render(createElement(Preview)));
    await click("Edit appointment");
    await click("Save");
    expect(host.querySelector('[aria-label="Appointment preview"]')).toBeNull();
    expect(alertText()).toContain(NOTICE);
  });
  it("shows under the saved message on a page that keeps the visit", async () => {
    result.reminderNotice = NOTICE;
    await act(async () => root.render(createElement(EditAppointmentButton, { appointmentId: "a" })));
    await click("Edit appointment");
    await click("Save");
    expect([...host.querySelectorAll('[role="status"]')].map((e) => e.textContent)).toEqual(["Appointment updated.", NOTICE]);
  });
  it("CONTROL: opens nothing when there is no notice", async () => {
    await act(async () => root.render(createElement(DayList)));
    await click("Edit");
    await click("Save");
    expect(alertText()).toBeNull();
  });
});
