import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { getAvailableSlots } from "@/lib/booking/slots";
import { utcInstantFromLocal } from "@/lib/booking/tz";

const TZ = "America/Toronto";
const DATE = "2026-07-06";

function localISO(hhmm: string): string {
  return utcInstantFromLocal(DATE, hhmm, TZ).toISOString();
}
const studio = (bufferMinutes: number) => ({
  id: "s1",
  timezone: TZ,
  default_appointment_duration_minutes: 60,
  buffer_minutes: bufferMinutes,
});

function mockSupabase(d: {
  blockouts?: unknown[];
  override?: unknown | null;
  defaultRow?: unknown | null;
  reservations?: { starts_at: string; ends_at: string; source_kind?: string }[];
}) {
  const results: Record<string, { data: unknown }> = {
    studio_blockouts: { data: d.blockouts ?? [] },
    studio_availability_overrides: { data: d.override ?? null },
    studio_availability_default: { data: d.defaultRow ?? null },
    studio_calendar_reservations: { data: d.reservations ?? [] },
  };
  function builder(table: string) {
    const result = results[table] ?? { data: null };
    const b: Record<string, unknown> = {};
    for (const m of ["select", "eq", "is", "lte", "gte", "lt", "gt", "order"]) {
      b[m] = () => b;
    }
    b.maybeSingle = () => Promise.resolve(result);
    b.then = (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) =>
      Promise.resolve(result).then(onF, onR);
    return b;
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { from: (t: string) => builder(t) } as any;
}

const OPEN_10_17 = { is_open: true, open_time: "10:00:00", close_time: "17:00:00" };
const OPEN_11_18 = { is_open: true, open_time: "11:00:00", close_time: "18:00:00" };
const starts = (slots: { start: string }[]) => slots.map((s) => s.start);

const appt = (startHHMM: string, endHHMM: string) => ({
  starts_at: localISO(startHHMM),
  ends_at: localISO(endHHMM),
  source_kind: "appointment",
});
const block = (startHHMM: string, endHHMM: string) => ({
  starts_at: localISO(startHHMM),
  ends_at: localISO(endHHMM),
  source_kind: "timed_block",
});

describe("smart scheduling: empty day", () => {
  it("offers the opening anchor + a coarse hourly fallback — NOT every 15 minutes", async () => {
    const slots = await getAvailableSlots(
      mockSupabase({ defaultRow: OPEN_10_17, reservations: [] }),
      studio(15),
      DATE,
    );
    const s = starts(slots);
    expect(s).toContain(localISO("10:00"));
    expect(s).toContain(localISO("11:00"));
    expect(s).toContain(localISO("16:00"));
    expect(slots).toHaveLength(7);
    expect(s).not.toContain(localISO("10:15"));
    expect(s).not.toContain(localISO("10:30"));
    expect(s).not.toContain(localISO("11:30"));
    expect(slots.find((x) => x.start === localISO("10:00"))?.startLabel).toBe(
      "10:00 AM",
    );
  });
});

describe("smart scheduling: packs after an existing appointment", () => {
  it("offers the slot immediately after appointment + buffer, not the gappy grid", async () => {
    const slots = await getAvailableSlots(
      mockSupabase({
        defaultRow: OPEN_10_17,
        reservations: [appt("10:00", "11:00")],
      }),
      studio(15),
      DATE,
    );
    const s = starts(slots);
    expect(s).toContain(localISO("11:15"));
    expect(s).not.toContain(localISO("10:00"));
    expect(s).not.toContain(localISO("11:00"));
    expect(s).not.toContain(localISO("10:15"));
    expect(s).not.toContain(localISO("10:30"));
    expect(s).not.toContain(localISO("11:30"));
    expect(s).not.toContain(localISO("11:45"));
    expect(s).toContain(localISO("12:00"));
  });

  it("produces an after-appointment anchor for EACH existing appointment", async () => {
    const slots = await getAvailableSlots(
      mockSupabase({
        defaultRow: OPEN_10_17,
        reservations: [appt("10:00", "11:00"), appt("13:00", "14:00")],
      }),
      studio(15),
      DATE,
    );
    const s = starts(slots);
    expect(s).toContain(localISO("11:15"));
    expect(s).toContain(localISO("14:15"));
  });
});

describe("smart scheduling: packs immediately BEFORE the next appointment (Chloe 11:30)", () => {
  const chloeCase = () =>
    getAvailableSlots(
      mockSupabase({
        defaultRow: OPEN_11_18,
        reservations: [appt("13:00", "14:00")],
      }),
      studio(30),
      DATE,
      60,
    );

  it("produces the exact expected list — 11:30 + 14:30 in, 14:00 out (buffer parity)", async () => {
    const s = starts(await chloeCase());
    expect(s).toEqual([
      localISO("11:00"),
      localISO("11:30"),
      localISO("14:30"),
      localISO("15:00"),
      localISO("16:00"),
      localISO("17:00"),
    ]);
    expect(s).toContain(localISO("11:30"));
    expect(s).toContain(localISO("14:30"));
    expect(s).not.toContain(localISO("12:00"));
    expect(s).not.toContain(localISO("13:00"));
    expect(s).not.toContain(localISO("14:00"));
    expect(s).toEqual([...s].sort());
    expect(new Set(s).size).toBe(s.length);
  });

  it("offers 11:30 identically under per-practitioner scheduling (capacity ON)", async () => {
    const s = starts(
      await getAvailableSlots(
        mockSupabase({
          defaultRow: OPEN_11_18,
          reservations: [appt("13:00", "14:00")],
        }),
        { ...studio(30), practitioner_capacity_enabled: true },
        DATE,
        60,
        undefined,
        "prac-1",
      ),
    );
    expect(s).toContain(localISO("11:30"));
  });

  it("does NOT offer a backward-packed slot that would cross the boundary (buffer respected)", async () => {
    const s = starts(
      await getAvailableSlots(
        mockSupabase({
          defaultRow: OPEN_11_18,
          reservations: [appt("13:00", "14:00")],
        }),
        studio(45),
        DATE,
        60,
      ),
    );
    expect(s).toContain(localISO("11:15"));
    expect(s).not.toContain(localISO("11:30"));
    expect(s).not.toContain(localISO("12:00"));
  });
});

describe("smart scheduling: buffer 0 vs 15", () => {
  it("buffer 0 → next slot is exactly at the appointment end", async () => {
    const slots = await getAvailableSlots(
      mockSupabase({
        defaultRow: OPEN_10_17,
        reservations: [appt("10:00", "11:00")],
      }),
      studio(0),
      DATE,
    );
    expect(starts(slots)).toContain(localISO("11:00"));
  });

  it("buffer 15 → next slot is the appointment end + buffer (11:15), not 11:00", async () => {
    const slots = await getAvailableSlots(
      mockSupabase({
        defaultRow: OPEN_10_17,
        reservations: [appt("10:00", "11:00")],
      }),
      studio(15),
      DATE,
    );
    const s = starts(slots);
    expect(s).toContain(localISO("11:15"));
    expect(s).not.toContain(localISO("11:00"));
  });
});

describe("smart scheduling: duration / fit / overlap / blocks", () => {
  it("does not offer an anchor whose full duration would not fit before close", async () => {
    const slots = await getAvailableSlots(
      mockSupabase({
        defaultRow: OPEN_10_17,
        reservations: [appt("15:30", "16:30")],
      }),
      studio(0),
      DATE,
    );
    const s = starts(slots);
    expect(s).not.toContain(localISO("16:30"));
    expect(s.every((x) => x <= localISO("16:00"))).toBe(true);
  });

  it("rejects candidates overlapping a timed block / recurring break reservation", async () => {
    const slots = await getAvailableSlots(
      mockSupabase({
        defaultRow: OPEN_10_17,
        reservations: [block("12:00", "13:00")],
      }),
      studio(15),
      DATE,
    );
    const s = starts(slots);
    expect(s).not.toContain(localISO("12:00"));
    expect(s).toContain(localISO("13:00"));
  });

  it("returns no slots when the whole day is blocked out", async () => {
    const slots = await getAvailableSlots(
      mockSupabase({
        blockouts: [{ starts_on: DATE, ends_on: DATE }],
        defaultRow: OPEN_10_17,
      }),
      studio(15),
      DATE,
    );
    expect(slots).toHaveLength(0);
  });

  it("returns no slots when the day is closed", async () => {
    const slots = await getAvailableSlots(
      mockSupabase({ defaultRow: { is_open: false, open_time: null, close_time: null } }),
      studio(15),
      DATE,
    );
    expect(slots).toHaveLength(0);
  });
});

describe("smart scheduling: shared generator / source pins", () => {
  const ACTIONS = readFileSync(
    path.resolve(__dirname, "../../../app/book/[slug]/actions.ts"),
    "utf8",
  );
  const SLOTS = readFileSync(
    path.resolve(__dirname, "../../../lib/booking/slots.ts"),
    "utf8",
  );

  it("public booking + re-verify use the SAME getAvailableSlots generator", () => {
    expect(ACTIONS).toMatch(/getAvailableSlots/);
    expect(ACTIONS).toMatch(/publicBookAppointmentAction/);
    const calls = (ACTIONS.match(/getAvailableSlots\(/g) ?? []).length;
    expect(calls).toBeGreaterThanOrEqual(2);
  });

  it("the generator no longer uses a fixed 15-minute grid step", () => {
    expect(SLOTS).not.toMatch(/SLOT_GRANULARITY_MINUTES/);
    expect(SLOTS).toMatch(/FALLBACK_GRANULARITY_MINUTES/);
    expect(SLOTS).toMatch(/candidateMs\.add\(c\.end\)/);
    expect(SLOTS).toMatch(/utcInstantFromLocal\(dateStr, minutesToHHMM\(m\), tz\)/);
  });
});
