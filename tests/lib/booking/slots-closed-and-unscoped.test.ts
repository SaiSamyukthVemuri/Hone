import { describe, expect, it } from "vitest";
import { getAvailableSlots } from "@/lib/booking/slots";
import { utcInstantFromLocal } from "@/lib/booking/tz";

const TZ = "America/Toronto";
const DATE = "2026-07-06";
const STUDIO = "studio-1";
const P1 = "practitioner-1";
const localISO = (hhmm: string) => utcInstantFromLocal(DATE, hhmm, TZ).toISOString();
const starts = (slots: { start: string }[]) => slots.map((s) => s.start);
type Win = { practitioner_id: string | null; is_open: boolean; open_time: string | null; close_time: string | null };
type Res = { starts_at: string; ends_at: string };
function mock(data: { overrides?: Win[]; defaults?: Win[]; reservationsByKey?: Record<string, Res[]> }) {
  function builder(table: string) {
    const f: Record<string, unknown> = {};
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const b: any = {};
    for (const m of ["select", "lte", "gte", "lt", "gt", "order"]) b[m] = () => b;
    b.eq = (col: string, val: unknown) => {
      f[col] = val;
      return b;
    };
    b.is = (col: string, val: unknown) => {
      f[col] = val;
      return b;
    };
    const resolve = () => {
      if (table === "studio_blockouts") return { data: [] };
      if (table === "studio_availability_overrides" || table === "studio_availability_default") {
        const rows = table === "studio_availability_overrides" ? data.overrides ?? [] : data.defaults ?? [];
        const want = "practitioner_id" in f ? f.practitioner_id : null;
        return { data: rows.find((r) => r.practitioner_id === want) ?? null };
      }
      if (table === "studio_calendar_reservations") {
        const key = ("resource_key" in f ? f.resource_key : f.studio_id) as string;
        return { data: (data.reservationsByKey ?? {})[key] ?? [] };
      }
      return { data: null };
    };
    b.maybeSingle = () => Promise.resolve(resolve());
    b.then = (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) => Promise.resolve(resolve()).then(onF, onR);
    return b;
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { from: (t: string) => builder(t) } as any;
}
const studio = (on: boolean) => ({
  id: STUDIO,
  timezone: TZ,
  default_appointment_duration_minutes: 60,
  buffer_minutes: 0,
  practitioner_capacity_enabled: on,
});
describe("a day marked closed offers nothing even when its row still stores hours", () => {
  it.each([true, false])("closed studio default with stored hours (capacity=%s)", async (on) => {
    const slots = await getAvailableSlots(
      mock({ defaults: [{ practitioner_id: null, is_open: false, open_time: "10:00:00", close_time: "17:00:00" }], reservationsByKey: {} }),
      studio(on),
      DATE,
      60,
      undefined,
      on ? P1 : undefined,
    );
    expect(slots).toEqual([]);
  });
  it("closed override with stored hours beats an open default", async () => {
    const slots = await getAvailableSlots(
      mock({
        defaults: [{ practitioner_id: null, is_open: true, open_time: "10:00:00", close_time: "17:00:00" }],
        overrides: [{ practitioner_id: null, is_open: false, open_time: "10:00:00", close_time: "17:00:00" }],
      }),
      studio(false),
      DATE,
      60,
    );
    expect(slots).toEqual([]);
  });
});
describe("a capacity studio read without a practitioner uses the studio-wide timeline", () => {
  it.each([undefined, null])("practitionerId=%s keeps the studio's own bookings blocked", async (practitionerId) => {
    const slots = await getAvailableSlots(
      mock({
        defaults: [{ practitioner_id: null, is_open: true, open_time: "10:00:00", close_time: "17:00:00" }],
        reservationsByKey: { [STUDIO]: [{ starts_at: localISO("10:00"), ends_at: localISO("11:00") }] },
      }),
      studio(true),
      DATE,
      60,
      undefined,
      practitionerId,
    );
    expect(starts(slots)).not.toContain(localISO("10:00"));
    expect(starts(slots)).toContain(localISO("11:00"));
    expect(starts(slots)).toContain(localISO("16:00"));
  });
});
