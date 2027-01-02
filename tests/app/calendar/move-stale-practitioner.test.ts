// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { utcInstantFromLocal } from "@/lib/booking/tz";

const TZ = "America/Toronto";
const DAY = new Date(Date.now() + 90 * 86_400_000).toISOString().slice(0, 10);
const NEXT_DAY = new Date(Date.now() + 91 * 86_400_000).toISOString().slice(0, 10);
const at = (t: string) => utcInstantFromLocal(DAY, t, TZ).toISOString();
const APPT = "11111111-1111-4111-8111-111111111111";
const FIRST = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SECOND = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const THIRD = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const h = vi.hoisted(() => ({ holder: "", calls: [] as Record<string, unknown>[] }));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://test.example" }));
vi.mock("@/lib/email/notify-appointment-moved", () => ({ notifyAppointmentMoved: async () => "sent" }));
vi.mock("@/lib/permissions/observe-permission", () => ({ observePermission: () => {} }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/booking/slots", async (original) => ({ ...(await original<object>()), getAvailableSlots: async () => [] }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({
    practitioner: { id: "owner", role: "owner" },
    studio: { id: "s", timezone: TZ, default_appointment_duration_minutes: 60, buffer_minutes: 0 },
  }),
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "in"]) q[m] = () => q;
      q.maybeSingle = async () => ({
        data: { id: APPT, status: "confirmed", starts_at: at("09:00"), client_id: null, duration_minutes: 60, practitioner_id: h.holder, service_id: null },
      });
      q.then = (ok: (v: unknown) => void) =>
        ok({
          data: table === "practitioners" ? [FIRST, SECOND, THIRD].map((id, i) => ({ id, display_name: `Practitioner ${i + 1}` })) : [],
          error: null,
        });
      return q;
    },
    rpc: async (_name: string, args: Record<string, unknown>) => {
      h.calls.push(args);
      return { data: [{ result: "moved", new_starts_at: at("11:00"), new_ends_at: at("12:00") }], error: null };
    },
  }),
}));

const { moveAppointmentAction } = await import("@/app/(app)/calendar/move-appointment-actions");
const { default: MoveAppointmentDialog } = await import("@/app/(app)/calendar/MoveAppointmentDialog");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const input = {
  appointmentId: APPT, expectedStartsAt: at("09:00"), expectedEndsAt: at("10:00"), localDate: DAY, localTime: "11:00",
  mode: "custom_time" as const, outsideAvailabilityConfirmed: true,
};
const STALE = { ok: false, code: "stale", error: "This appointment was given to another practitioner after you opened it. Refresh the page and try again." };

beforeEach(() => {
  h.holder = FIRST;
  h.calls = [];
});

describe("moving a visit whose practitioner changed after the window opened", () => {
  it("refuses a time-only move and writes nothing", async () => {
    h.holder = SECOND;
    expect(await moveAppointmentAction({ ...input, targetPractitionerId: FIRST, expectedPractitionerId: FIRST })).toEqual(STALE);
    expect(h.calls).toEqual([]);
  });
  it("refuses a deliberate change to a third person too", async () => {
    h.holder = SECOND;
    expect(await moveAppointmentAction({ ...input, targetPractitionerId: THIRD, expectedPractitionerId: FIRST })).toEqual(STALE);
    expect(h.calls).toEqual([]);
  });
  it("refuses a page from before this check, which cannot say whom it opened with", async () => {
    h.holder = SECOND;
    expect(await moveAppointmentAction({ ...input, targetPractitionerId: FIRST })).toEqual(STALE);
    expect(h.calls).toEqual([]);
  });
  it("control: an unchanged visit moves and keeps its practitioner", async () => {
    expect((await moveAppointmentAction({ ...input, targetPractitionerId: FIRST, expectedPractitionerId: FIRST })).ok).toBe(true);
    expect(h.calls[0]!.p_target_practitioner_id).toBeNull();
  });
  it("control: an unchanged visit can still be reassigned", async () => {
    expect((await moveAppointmentAction({ ...input, targetPractitionerId: SECOND, expectedPractitionerId: FIRST })).ok).toBe(true);
    expect(h.calls[0]!.p_target_practitioner_id).toBe(SECOND);
  });
});

describe("the Move window remembers the practitioner it opened with", () => {
  async function withDialog(run: (host: HTMLElement) => Promise<void>) {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
      await act(async () => root.render(createElement(MoveAppointmentDialog, {
        open: true, onClose: vi.fn(), onMoved: vi.fn(), studioTimezone: TZ, timeFormat: "12h",
        appointment: { id: APPT, startsAt: at("09:00"), endsAt: at("10:00"), durationMinutes: 60, clientName: null, serviceName: null },
      })));
      await run(host);
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  }
  const button = (host: HTMLElement, name: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === name)!;
  const type = (el: HTMLInputElement, value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });

  it("a later load of other times does not hide the change: saving is refused with the reason", async () => {
    await withDialog(async (host) => {
      h.holder = SECOND;
      await type(host.querySelector('input[type="date"]')!, NEXT_DAY);
      expect(host.textContent).not.toContain("Reassigning");
      await act(async () => button(host, "Custom time").click());
      await type(host.querySelector('input[aria-label="Custom time"]')!, "11:00");
      await act(async () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
      await act(async () => button(host, "Move appointment").click());
      expect(h.calls).toEqual([]);
      expect(host.querySelector('[role="alert"]')!.textContent).toBe(STALE.error);
      expect(host.querySelector<HTMLInputElement>('input[aria-label="Custom time"]')!.value).toBe("11:00");
    });
  });
});
