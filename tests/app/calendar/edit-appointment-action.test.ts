import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const APPT = "8a0c1a2e-1111-4222-8333-444455556666";
const ME = "9b0c1a2e-1111-4222-8333-444455556666";
const OTHER = "7c0c1a2e-1111-4222-8333-444455556666";
const SVC15 = "1a0c1a2e-1111-4222-8333-444455556666";
const SVC30 = "2a0c1a2e-1111-4222-8333-444455556666";

type Window = { is_open: boolean; open_time: string | null; close_time: string | null };
const OPEN_DAY: Window = { is_open: true, open_time: "06:00:00", close_time: "22:00:00" };

const state: {
  role: string;
  apptPractitioner: string;
  apptStartsAt: string;
  apptDuration: number;
  apptServiceId: string | null;
  notice: boolean;
  archivedAt: string | null;
  capacity: boolean;
  blockouts: Array<{ starts_on: string; ends_on: string }>;
  window: Window | null;
  sameDayRows: unknown[];
  reservations: unknown[];
  rpcResult: { data: unknown; error: unknown };
  attempts: unknown[];
} = {
  role: "owner",
  apptPractitioner: ME,
  apptStartsAt: "2099-01-01T18:00:00.000Z",
  apptDuration: 15,
  apptServiceId: SVC15,
  notice: false,
  archivedAt: null,
  capacity: false,
  blockouts: [],
  window: OPEN_DAY,
  sameDayRows: [],
  reservations: [],
  rpcResult: { data: null, error: null },
  attempts: [],
};
const tableReads: string[] = [];

const adminRpc = vi.fn(async (fn: string, _args?: unknown) => {
  void _args;
  if (fn === "appointment_has_blocking_dependents") return { data: null, error: null };
  return state.rpcResult;
});
const notify = vi.fn(async () => "sent" as const);
const sessionReads: string[] = [];

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://app.example.test" }));
vi.mock("@/lib/email/notify-appointment-moved", () => ({ notifyAppointmentMoved: (...a: unknown[]) => notify(...(a as [])) }));
const reminder = vi.hoisted(() => ({ notice: null as string | null, calls: [] as unknown[] }));
vi.mock("@/lib/calendar/move-reminder-notice", () => ({
  moveReminderNotice: async (_admin: unknown, move: unknown) => {
    reminder.calls.push(move);
    return reminder.notice;
  },
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: async () => ({ data: true, error: null }),
    from: (table: string) => {
      sessionReads.push(table);
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "is", "in", "gte", "lt", "order", "limit"]) q[m] = () => q;
      q.then = (res: (v: unknown) => unknown) => res({ data: table === "appointments" ? state.sameDayRows : [], error: null });
      return q;
    },
  }),
}));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({
    practitioner: { id: ME, role: state.role, active: true },
    studio: {
      id: "studio-1",
      timezone: "America/Toronto",
      practitioner_capacity_enabled: state.capacity,
      appointment_edit_notice_enabled: state.notice,
    },
  }),
}));

function tableData(table: string): unknown {
  switch (table) {
    case "appointments":
      return {
        id: APPT,
        client_id: "c1",
        status: "confirmed",
        starts_at: state.apptStartsAt,
        ends_at: new Date(new Date(state.apptStartsAt).getTime() + state.apptDuration * 60_000).toISOString(),
        duration_minutes: state.apptDuration,
        service_id: state.apptServiceId,
        practitioner_id: state.apptPractitioner,
        notes: null,
        client: { name: "Synthetic Client", archived_at: state.archivedAt },
      };
    case "services":
      return [
        { id: SVC15, name: "Electrolysis 15", default_duration_minutes: 15, price_cents: 3000, active: true, sort_order: 1 },
        { id: SVC30, name: "Electrolysis 30", default_duration_minutes: 30, price_cents: 5000, active: true, sort_order: 2 },
        { id: "staff-only", name: "Patch test", default_duration_minutes: 15, price_cents: 0, active: false, staff_booking: "enabled", sort_order: 3 },
        { id: "staff-archived", name: "Old patch test", default_duration_minutes: 15, price_cents: 0, active: false, staff_booking: "archived", sort_order: 4 },
        { id: "hidden", name: "Hidden", default_duration_minutes: 15, price_cents: 0, active: false, staff_booking: null, sort_order: 5 },
      ];
    case "practitioners":
      return [
        { id: ME, display_name: "Practitioner Me" },
        { id: OTHER, display_name: "Practitioner Other" },
      ];
    case "studio_blockouts":
      return state.blockouts;
    case "studio_availability_default":
      return state.window;
    case "studio_availability_overrides":
      return null;
    case "studio_calendar_reservations":
      return state.reservations;
    case "payment_charge_attempts":
      return state.attempts;
    default:
      return [];
  }
}

vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    rpc: (fn: string, args: unknown) => adminRpc(fn, args as never),
    from: (table: string) => {
      tableReads.push(table);
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "is", "in", "not", "limit", "lte", "gte", "lt", "gt", "order"]) q[m] = () => q;
      const denied = table === "appointment_settlements" ? { data: null, error: { code: "42501" } } : null;
      q.maybeSingle = async () => denied ?? { data: tableData(table), error: null };
      q.then = (res: (v: unknown) => unknown) => res(denied ?? { data: tableData(table), error: null });
      return q;
    },
  }),
}));

import { editAppointmentAction, loadEditAppointmentAction, loadEditSlotsAction } from "@/app/(app)/calendar/edit-appointment-actions";

const input = {
  appointmentId: APPT,
  expected: {
    startsAt: "2099-01-01T18:00:00.000Z",
    endsAt: "2099-01-01T18:15:00.000Z",
    serviceId: SVC15,
    practitionerId: ME,
    notesFingerprint: "d41d8cd98f00b204e9800998ecf8427e",
  },
  localDate: "2099-01-01",
  localTime: "13:00",
  serviceId: SVC30,
  durationMinutes: 30,
  practitionerId: ME,
  notesChanged: false,
  notes: null,
  outsideAvailabilityConfirmed: false,
};
const edited = (changed: string[]) => ({
  data: [{ result: "edited", new_starts_at: "2099-01-01T18:00:00.000Z", new_ends_at: "2099-01-01T18:30:00.000Z", changed }],
  error: null,
});
const editCalls = () => adminRpc.mock.calls.filter((c) => c[0] === "edit_appointment");

beforeEach(() => {
  adminRpc.mockClear();
  notify.mockClear();
  sessionReads.length = 0;
  tableReads.length = 0;
  state.role = "owner";
  state.apptPractitioner = ME;
  state.apptStartsAt = "2099-01-01T18:00:00.000Z";
  state.apptDuration = 15;
  state.apptServiceId = SVC15;
  state.notice = false;
  state.archivedAt = null;
  state.capacity = false;
  state.blockouts = [];
  state.window = OPEN_DAY;
  state.sameDayRows = [];
  state.reservations = [];
  state.attempts = [];
  reminder.notice = null;
  reminder.calls.length = 0;
  state.rpcResult = edited(["duration", "service"]);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("loadEditAppointmentAction", () => {
  it("offers services only staff can book, and never an archived or hidden one", async () => {
    const r = await loadEditAppointmentAction({ appointmentId: APPT });
    expect(r.ok && r.context.services.map((s) => [s.name, s.staffOnly])).toEqual([["Electrolysis 15", false], ["Electrolysis 30", false], ["Patch test", true]]);
  });

  it("reads settlements as the signed-in owner, since service_role has no grant on that table", async () => {
    const res = await loadEditAppointmentAction({ appointmentId: APPT });
    expect(res.ok).toBe(true);
    expect(sessionReads).toEqual(["appointment_settlements"]);
  });

  it("loads for a practitioner without reading owner-only settlements", async () => {
    state.role = "practitioner";
    const res = await loadEditAppointmentAction({ appointmentId: APPT });
    expect(res.ok).toBe(true);
    expect(sessionReads).toEqual([]);
  });

  it("refuses a practitioner opening another practitioner's appointment", async () => {
    state.role = "practitioner";
    state.apptPractitioner = OTHER;
    expect(await loadEditAppointmentAction({ appointmentId: APPT })).toEqual({ ok: false, error: "You can edit only your own appointments." });
  });
  it("tells the dialog a practitioner is required only in capacity mode", async () => {
    const off = await loadEditAppointmentAction({ appointmentId: APPT });
    expect(off.ok && off.context.practitionerRequired).toBe(false);
    state.capacity = true;
    const on = await loadEditAppointmentAction({ appointmentId: APPT });
    expect(on.ok && on.context.practitionerRequired).toBe(true);
  });
  it("sends no price to the dashboard, even for the owner", async () => {
    const r = await loadEditAppointmentAction({ appointmentId: APPT });
    if (!r.ok) throw new Error("expected ok");
    expect(r.context.services.map((s) => s.priceCents)).toEqual([null, null, null]);
    expect(r.context.customPricing).toBeNull();
    expect(JSON.stringify(r)).not.toMatch(/3000|5000/);
  });
  it("opens from the dashboard row without asking for prices, and from the client and calendar screens with them", () => {
    const uses = (file: string) => readFileSync(file, "utf8").match(/<EditAppointmentButton\b[^>]*>/g) ?? [];
    expect(uses("app/(app)/dashboard/appointment-row.tsx")).toHaveLength(1);
    expect(uses("app/(app)/dashboard/appointment-row.tsx")[0]).not.toContain("showPrices");
    for (const file of ["app/(app)/calendar/[id]/page.tsx", "app/(app)/calendar/AppointmentPreviewDrawer.tsx", "components/client-appointment-timeline.tsx"]) {
      expect(uses(file), file).toHaveLength(1);
      expect(uses(file)[0], file).toContain("showPrices");
    }
  });
  it("locks the service and length when the visit has a fee or a card payment, as the command does", async () => {
    for (const role of ["owner", "practitioner"]) {
      state.role = role;
      state.attempts = [{ charge_reason: "late_cancellation_fee" }];
      const fee = await loadEditAppointmentAction({ appointmentId: APPT });
      expect(fee.ok && fee.context.shapeLockedReason).toContain("fee");
      state.attempts = [{ charge_reason: "session_payment" }];
      const paid = await loadEditAppointmentAction({ appointmentId: APPT });
      expect(paid.ok && paid.context.shapeLockedReason).toContain("payment");
    }
  });
  it("gives the owner prices and every practitioner", async () => {
    const r = await loadEditAppointmentAction({ appointmentId: APPT, showPrices: true });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.context.services.map((s) => s.priceCents)).toEqual([3000, 5000, 0]);
    expect(r.context.practitioners).toHaveLength(2);
    expect(r.context.appointment.notesFingerprint).toBe("d41d8cd98f00b204e9800998ecf8427e");
  });
  it("gives a practitioner no prices and only themselves", async () => {
    state.role = "practitioner";
    const r = await loadEditAppointmentAction({ appointmentId: APPT, showPrices: true });
    if (!r.ok) throw new Error("expected ok");
    expect(r.context.services.every((s) => s.priceCents === null)).toBe(true);
    expect(r.context.customPricing).toBeNull();
    expect(r.context.practitioners.map((p) => p.id)).toEqual([ME]);
  });
});

describe("editAppointmentAction", () => {
  it("passes only server-derived studio and actor to the command", async () => {
    await editAppointmentAction(input);
    const [, args] = editCalls()[0] as unknown as [string, Record<string, unknown>];
    expect(args).toMatchObject({
      p_studio_id: "studio-1",
      p_actor_practitioner_id: ME,
      p_new_starts_at: "2099-01-01T18:00:00.000Z",
      p_new_duration_minutes: 30,
      p_new_service_id: SVC30,
      p_allow_outside_availability: false,
    });
  });
  it("refuses a practitioner's availability override before calling the command", async () => {
    state.role = "practitioner";
    const r = await editAppointmentAction({ ...input, outsideAvailabilityConfirmed: true });
    expect(r).toMatchObject({ ok: false, code: "not_authorized" });
    expect(editCalls()).toHaveLength(0);
  });
  it("a length and service change sends nothing while the studio notice is off", async () => {
    const r = await editAppointmentAction(input);
    expect(r).toMatchObject({ ok: true, changed: ["duration", "service"], notificationStatus: "not_sent" });
    expect(notify).not.toHaveBeenCalled();
  });
  it("a length and service change sends one updated notice when the studio notice is on", async () => {
    state.notice = true;
    await editAppointmentAction(input);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]).toEqual([expect.anything(), expect.objectContaining({ resultKind: "updated" })]);
  });
  it("tells the practitioner-change email when the length changed too", async () => {
    state.rpcResult = edited(["duration", "practitioner"]);
    await editAppointmentAction({ ...input, serviceId: SVC15, practitionerId: OTHER });
    expect(notify.mock.calls[0]).toEqual([expect.anything(), expect.objectContaining({ resultKind: "reassigned", lengthChanged: true })]);
  });
  it("a time change uses the existing move email", async () => {
    state.rpcResult = edited(["time"]);
    await editAppointmentAction({ ...input, serviceId: SVC15, durationMinutes: 15, localTime: "14:00" });
    expect(notify.mock.calls[0]).toEqual([expect.anything(), expect.objectContaining({ resultKind: "moved", otherChanges: false })]);
  });
  it("a notes-only edit sends nothing", async () => {
    state.notice = true;
    state.rpcResult = edited(["notes"]);
    await editAppointmentAction({ ...input, serviceId: SVC15, durationMinutes: 15, notesChanged: true, notes: "Studio note" });
    expect(notify).not.toHaveBeenCalled();
  });
  it("maps an overlap to a conflict the dialog can offer alternatives for", async () => {
    state.rpcResult = { data: null, error: { code: "23P01", message: "x" } };
    expect(await editAppointmentAction(input)).toMatchObject({ ok: false, code: "conflict" });
  });
  it("maps a stale refusal to a clear conflict for the second editor", async () => {
    state.rpcResult = { data: [{ result: "stale_appointment" }], error: null };
    const r = await editAppointmentAction(input);
    expect(r).toMatchObject({ ok: false, code: "stale" });
    expect(notify).not.toHaveBeenCalled();
  });
  it("does not claim a save failed when the answer from the database was lost", async () => {
    for (const lost of [{ data: null, error: { code: "", message: "TypeError: fetch failed" } }, { data: null, error: { code: "08006", message: "x" } }, { data: [], error: null }]) {
      state.rpcResult = lost;
      const r = await editAppointmentAction(input);
      expect(r).toMatchObject({ ok: false, code: "unconfirmed" });
      expect(!r.ok && r.error).toContain("couldn't confirm");
    }
    state.rpcResult = { data: null, error: { code: "40P01", message: "x" } };
    expect(await editAppointmentAction(input)).toMatchObject({ ok: false, code: "invalid", error: "We couldn't save these changes. Please try again." });
  });
  it("keeps the original instant for an appointment in the repeated DST hour when only notes change", async () => {
    state.apptStartsAt = "2027-11-07T06:30:00.000Z";
    state.rpcResult = edited(["notes"]);
    await editAppointmentAction({
      ...input,
      expected: { ...input.expected, startsAt: "2027-11-07T06:30:00.000Z", endsAt: "2027-11-07T06:45:00.000Z" },
      localDate: "2027-11-07",
      localTime: "01:30",
      serviceId: SVC15,
      durationMinutes: 15,
      notesChanged: true,
      notes: "Studio note",
    });
    const [, args] = editCalls()[0] as unknown as [string, Record<string, unknown>];
    expect(args.p_new_starts_at).toBe("2027-11-07T06:30:00.000Z");
  });
  it("saves a notes edit that keeps an existing null service", async () => {
    state.apptServiceId = null;
    state.rpcResult = edited(["notes"]);
    const r = await editAppointmentAction({
      ...input,
      expected: { ...input.expected, serviceId: null },
      serviceId: null,
      durationMinutes: 15,
      notesChanged: true,
      notes: "Studio note",
    });
    expect(r).toMatchObject({ ok: true });
    const [, args] = editCalls()[0] as unknown as [string, Record<string, unknown>];
    expect(args.p_new_service_id).toBeNull();
  });
  it("refuses clearing a service the appointment has", async () => {
    const r = await editAppointmentAction({ ...input, serviceId: null, durationMinutes: 15 });
    expect(r).toMatchObject({ ok: false, code: "invalid" });
    expect(editCalls()).toHaveLength(0);
  });
  it("rejects a malformed request without reading anything", async () => {
    expect(await editAppointmentAction({ ...input, appointmentId: "nope" })).toMatchObject({ ok: false, code: "invalid" });
    expect(adminRpc).not.toHaveBeenCalled();
  });
});

describe("editAppointmentAction studio-wide availability when capacity mode is off", () => {
  const CLOSED: Window = { is_open: false, open_time: null, close_time: null };
  const timeOnly = { ...input, serviceId: SVC15, durationMinutes: 15, localTime: "14:00" };

  it("refuses a practitioner moving onto a day the studio is closed", async () => {
    state.role = "practitioner";
    state.window = CLOSED;
    expect(await editAppointmentAction(timeOnly)).toMatchObject({ ok: false, code: "outside_availability" });
    expect(editCalls()).toHaveLength(0);
  });
  it("refuses a length that runs past closing time and offers the owner the override", async () => {
    expect(await editAppointmentAction({ ...input, localTime: "21:45" })).toMatchObject({ ok: false, code: "outside_availability" });
    expect(editCalls()).toHaveLength(0);
  });
  it("lets the owner confirm an edit outside opening hours", async () => {
    state.window = CLOSED;
    state.rpcResult = edited(["time"]);
    expect(await editAppointmentAction({ ...timeOnly, outsideAvailabilityConfirmed: true })).toMatchObject({ ok: true });
    expect(editCalls()[0][1]).toMatchObject({ p_allow_outside_availability: true });
  });
  it("never lets the override book onto a full-day blockout", async () => {
    state.blockouts = [{ starts_on: "2099-01-01", ends_on: "2099-01-01" }];
    expect(await editAppointmentAction({ ...timeOnly, outsideAvailabilityConfirmed: true })).toMatchObject({ ok: false, code: "conflict" });
    expect(editCalls()).toHaveLength(0);
  });
  it("does not check opening hours when the start and length are unchanged", async () => {
    state.window = CLOSED;
    state.rpcResult = edited(["notes"]);
    const r = await editAppointmentAction({ ...input, serviceId: SVC15, durationMinutes: 15, notesChanged: true, notes: "Studio note" });
    expect(r).toMatchObject({ ok: true });
    expect(tableReads).not.toContain("studio_availability_default");
  });
  it("leaves a length change that keeps its start to the command in capacity mode", async () => {
    state.capacity = true;
    state.window = CLOSED;
    expect(await editAppointmentAction(input)).toMatchObject({ ok: true });
    expect(tableReads).not.toContain("studio_availability_default");
  });
});

describe("editAppointmentAction closed working day in capacity mode", () => {
  const closed = { data: [{ result: "practitioner_closed" }], error: null };

  it("offers the owner the override when the practitioner is not working that day", async () => {
    state.capacity = true;
    state.rpcResult = closed;
    expect(await editAppointmentAction(input)).toMatchObject({ ok: false, code: "outside_availability" });
  });
  it("keeps a full-day blockout non-overridable for the owner", async () => {
    state.capacity = true;
    state.rpcResult = closed;
    state.blockouts = [{ starts_on: "2099-01-01", ends_on: "2099-01-01" }];
    expect(await editAppointmentAction(input)).toMatchObject({ ok: false, code: "conflict" });
  });
  it("keeps the refusal when the owner already confirmed the override", async () => {
    state.capacity = true;
    state.rpcResult = closed;
    expect(await editAppointmentAction({ ...input, outsideAvailabilityConfirmed: true })).toMatchObject({ ok: false, code: "conflict" });
  });
  it("gives a practitioner the plain closed-day refusal", async () => {
    state.capacity = true;
    state.role = "practitioner";
    state.rpcResult = closed;
    expect(await editAppointmentAction({ ...input, serviceId: SVC15, durationMinutes: 15, localTime: "14:00" })).toMatchObject({
      ok: false,
      code: "conflict",
    });
  });
});

describe("editAppointmentAction soft buffer conflict", () => {
  const buffer = { data: [{ result: "buffer_conflict" }], error: null };

  it("offers the owner the override when the change only breaks the studio's gap", async () => {
    state.rpcResult = buffer;
    expect(await editAppointmentAction(input)).toMatchObject({ ok: false, code: "buffer_gap" });
  });
  it("offers the owner the override when the buffer trigger refuses at save time", async () => {
    state.rpcResult = { data: null, error: { code: "HB001", message: "appointment_buffer_conflict" } };
    expect(await editAppointmentAction(input)).toMatchObject({ ok: false, code: "buffer_gap" });
  });
  it("tells a practitioner the gap is too short, never that visits overlap, and offers no override", async () => {
    state.role = "practitioner";
    for (const refusal of [buffer, { data: null, error: { code: "HB001", message: "appointment_buffer_conflict" } }]) {
      state.rpcResult = refusal;
      const r = await editAppointmentAction({ ...input, serviceId: SVC15, durationMinutes: 15, localTime: "14:00" });
      expect(r).toMatchObject({ ok: false, code: "conflict" });
      expect(!r.ok && r.error).toContain("usual gap");
      expect(!r.ok && r.error).not.toContain("overlap");
    }
  });
  it("never offers the override for a real overlap, even once confirmed", async () => {
    state.rpcResult = { data: null, error: { code: "23P01", message: "x" } };
    expect(await editAppointmentAction(input)).toMatchObject({ ok: false, code: "conflict" });
    expect(await editAppointmentAction({ ...input, outsideAvailabilityConfirmed: true })).toMatchObject({ ok: false, code: "conflict" });
  });
});

describe("editAppointmentAction uses the open times booking and moving use", () => {
  const timeOnly = { ...input, serviceId: SVC15, durationMinutes: 15 };

  it.each([["capacity mode off", false], ["capacity mode on", true]])("refuses a start that is not an open time, %s", async (_label, capacity) => {
    state.capacity = capacity;
    state.rpcResult = edited(["time"]);
    expect(await editAppointmentAction({ ...timeOnly, localTime: "14:07" })).toMatchObject({ ok: false, code: "not_offered" });
    expect(editCalls()).toHaveLength(0);
    expect(await editAppointmentAction({ ...timeOnly, localTime: "14:00" })).toMatchObject({ ok: true });
  });
  it("gives a practitioner the same refusal", async () => {
    state.role = "practitioner";
    expect(await editAppointmentAction({ ...timeOnly, localTime: "14:07" })).toMatchObject({ ok: false, code: "not_offered" });
  });
  it("lets the owner use another time after confirming, as Move does", async () => {
    state.rpcResult = edited(["time"]);
    expect(await editAppointmentAction({ ...timeOnly, localTime: "14:07", outsideAvailabilityConfirmed: true })).toMatchObject({ ok: true });
    expect(editCalls()[0][1]).toMatchObject({ p_allow_outside_availability: true, p_new_starts_at: "2099-01-01T19:07:00.000Z" });
  });
  it("offers a time only when the new length fits before the next visit", async () => {
    state.reservations = [{ starts_at: "2099-01-01T19:30:00.000Z", ends_at: "2099-01-01T20:00:00.000Z", source_kind: "appointment", source_id: OTHER }];
    expect(await editAppointmentAction({ ...input, durationMinutes: 45, localTime: "14:00" })).toMatchObject({ ok: false, code: "not_offered" });
    expect(await editAppointmentAction({ ...input, durationMinutes: 30, localTime: "14:00" })).toMatchObject({ ok: true });
  });
  it("never counts the visit being edited as taken", async () => {
    state.rpcResult = edited(["time"]);
    state.reservations = [{ starts_at: "2099-01-01T18:45:00.000Z", ends_at: "2099-01-01T19:30:00.000Z", source_kind: "appointment", source_id: APPT }];
    expect(await editAppointmentAction({ ...timeOnly, localTime: "14:00" })).toMatchObject({ ok: true });
  });
  it("keeps an unusual start when only the length changes", async () => {
    state.apptStartsAt = "2099-01-01T18:07:00.000Z";
    const r = await editAppointmentAction({
      ...input,
      expected: { ...input.expected, startsAt: "2099-01-01T18:07:00.000Z", endsAt: "2099-01-01T18:22:00.000Z" },
      localTime: "13:07",
    });
    expect(r).toMatchObject({ ok: true });
  });
  it("reports a visit someone else moved as stale before judging its time", async () => {
    state.apptStartsAt = "2099-01-01T20:00:00.000Z";
    expect(await editAppointmentAction({ ...timeOnly, localTime: "14:07" })).toMatchObject({ ok: false, code: "stale" });
  });
});

describe("editAppointmentAction same-day check", () => {
  const nextDay = { ...input, serviceId: SVC15, durationMinutes: 15, localDate: "2099-01-02", localTime: "14:00" };
  const other = { id: OTHER, starts_at: "2099-01-02T15:00:00.000Z", duration_minutes: 45, status: "confirmed", service: { name: "Electrolysis 45" } };

  it("warns before saving when the client already has a visit on the new day, then saves with the acknowledgement", async () => {
    state.sameDayRows = [other];
    state.rpcResult = edited(["time"]);
    const r = await editAppointmentAction(nextDay);
    expect(r).toMatchObject({ ok: false, code: "same_day", sameDay: { localDate: "2099-01-02", existing: [{ serviceName: "Electrolysis 45", durationMinutes: 45 }] } });
    expect(editCalls()).toHaveLength(0);
    if (r.ok || r.code !== "same_day") throw new Error("expected a same-day warning");
    expect(await editAppointmentAction({ ...nextDay, sameDayAck: r.sameDay.ack })).toMatchObject({ ok: true });
    expect(editCalls()).toHaveLength(1);
  });
  it("does not warn about the visit being edited, or when the day stays the same", async () => {
    state.rpcResult = edited(["time"]);
    state.sameDayRows = [{ ...other, id: APPT }];
    expect(await editAppointmentAction(nextDay)).toMatchObject({ ok: true });
    state.sameDayRows = [{ ...other, starts_at: "2099-01-01T15:00:00.000Z" }];
    expect(await editAppointmentAction({ ...nextDay, localDate: "2099-01-01" })).toMatchObject({ ok: true });
  });
});

describe("editAppointmentAction dates and clock changes", () => {
  const notOnCalendar = { ...input, localDate: "2099-02-30", localTime: "14:00" };
  const on = (localDate: string, localTime: string, occurrence?: string) => ({ ...input, serviceId: SVC15, durationMinutes: 15, localDate, localTime, occurrence });

  it("refuses a date that does not exist", async () => {
    expect(await editAppointmentAction(notOnCalendar)).toMatchObject({ ok: false, code: "invalid" });
    expect(editCalls()).toHaveLength(0);
  });
  it("lists open times for a real date and reads nothing for one that does not exist", async () => {
    const ask = { appointmentId: APPT, durationMinutes: 15, practitionerId: ME };
    const r = await loadEditSlotsAction({ ...ask, localDate: "2099-01-02" });
    expect(r.ok && r.slots.length).toBeGreaterThan(0);
    tableReads.length = 0;
    expect(await loadEditSlotsAction({ ...ask, localDate: "2099-02-30" })).toMatchObject({ ok: false });
    expect(tableReads).toEqual([]);
  });
  it("accepts every length a service can have when it lists open times", async () => {
    const ask = { appointmentId: APPT, localDate: "2099-01-02", practitionerId: ME };
    expect(await loadEditSlotsAction({ ...ask, durationMinutes: 480 })).toMatchObject({ ok: true });
    expect(await loadEditSlotsAction({ ...ask, durationMinutes: 481 })).toEqual({ ok: false, error: "Invalid request." });
  });
  it("gives an archived client's visit no new time and no longer length, and still saves any other change", async () => {
    state.archivedAt = "2098-01-01T00:00:00.000Z";
    expect(await editAppointmentAction({ ...input, localTime: "14:00" })).toEqual({ ok: false, code: "invalid", error: "This client is archived. Unarchive them first." });
    expect(await editAppointmentAction(input)).toEqual({ ok: false, code: "invalid", error: "This client is archived. Unarchive them first." });
    expect(editCalls()).toHaveLength(0);
    expect(await editAppointmentAction({ ...input, durationMinutes: 15 })).toMatchObject({ ok: true });
    state.apptDuration = 45;
    expect(await editAppointmentAction(input)).toMatchObject({ ok: true });
  });
  it("refuses a start the clocks skip", async () => {
    const r = await editAppointmentAction(on("2027-03-14", "02:30"));
    expect(r).toMatchObject({ ok: false, code: "invalid" });
    expect(!r.ok && r.error).toContain("the clocks go forward");
    expect(editCalls()).toHaveLength(0);
  });
  it("asks which one when the start happens twice, and saves the chosen one", async () => {
    state.rpcResult = edited(["time"]);
    state.window = { is_open: true, open_time: "00:00:00", close_time: "22:00:00" };
    const r = await editAppointmentAction(on("2027-11-07", "01:30"));
    expect(!r.ok && r.error).toContain("happens twice");
    expect(await editAppointmentAction({ ...on("2027-11-07", "01:30", "second"), outsideAvailabilityConfirmed: true })).toMatchObject({ ok: true });
    expect(editCalls()[0][1]).toMatchObject({ p_new_starts_at: "2027-11-07T06:30:00.000Z" });
  });
});

describe("editAppointmentAction reminder notice", () => {
  it("returns the move's notice after a time change", async () => {
    reminder.notice = "Synthetic reminder notice.";
    state.rpcResult = edited(["time"]);
    expect(await editAppointmentAction({ ...input, serviceId: SVC15, durationMinutes: 15, localTime: "14:00" })).toMatchObject({ ok: true, reminderNotice: "Synthetic reminder notice." });
    expect(reminder.calls).toEqual([{ studioId: "studio-1", appointmentId: APPT, clientId: "c1", newStartsAt: "2099-01-01T18:00:00.000Z" }]);
  });
  it("asks nothing when the time stays", async () => {
    reminder.notice = "Synthetic reminder notice.";
    expect(await editAppointmentAction(input)).toMatchObject({ ok: true, reminderNotice: null });
    expect(reminder.calls).toEqual([]);
  });
});
