import { describe, expect, it } from "vitest";
import { narrowToNoPreference } from "@/lib/booking/no-preference-slots";
import type { Slot } from "@/lib/booking/slots";

// HON-146 (0421): the app keeps exactly the times the database offers for No
// preference, in one read, and a failed read is never an empty day. What the
// database returns is proved in tests/db/no-preference-availability.db.test.ts.

const slot = (iso: string): Slot => ({ start: iso, end: iso, startLabel: iso.slice(11, 16) });

function fakeAdmin(result: { data: unknown; error: unknown }) {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  return {
    calls,
    client: {
      rpc: async (fn: string, args: Record<string, unknown>) => {
        calls.push({ fn, args });
        return result;
      },
    } as never,
  };
}

describe("narrowToNoPreference", () => {
  it("asks once, for the open days only, and keeps the times the database offers (any ISO spelling)", async () => {
    const admin = fakeAdmin({
      data: [
        { local_date: "2026-10-05", starts_at: "2026-10-05T14:00:00+00:00" },
        { local_date: "2026-10-07", starts_at: "2026-10-07T09:00:00+00:00" },
      ],
      error: null,
    });
    const out = await narrowToNoPreference(admin.client, "studio", "service", 30, [
      { date: "2026-10-05", slots: [slot("2026-10-05T13:00:00.000Z"), slot("2026-10-05T14:00:00.000Z")] },
      { date: "2026-10-06", slots: [] },
      { date: "2026-10-07", slots: [slot("2026-10-07T10:00:00.000Z")] },
    ]);
    expect(admin.calls).toEqual([
      {
        fn: "public_no_preference_slot_candidates",
        args: { p_studio_id: "studio", p_service_id: "service", p_local_dates: ["2026-10-05", "2026-10-07"], p_duration_minutes: 30 },
      },
    ]);
    // 13:00 is not offered; 2026-10-07's only slot is not offered, so the day is gone.
    expect(out).toEqual([{ date: "2026-10-05", slots: [slot("2026-10-05T14:00:00.000Z")] }]);
  });

  it("a time on another date does not count", async () => {
    const admin = fakeAdmin({ data: [{ local_date: "2026-10-06", starts_at: "2026-10-05T14:00:00Z" }], error: null });
    expect(
      await narrowToNoPreference(admin.client, "s", "v", 30, [{ date: "2026-10-05", slots: [slot("2026-10-05T14:00:00.000Z")] }]),
    ).toEqual([]);
  });

  it("no open day: no read at all", async () => {
    const admin = fakeAdmin({ data: [], error: null });
    expect(await narrowToNoPreference(admin.client, "s", "v", 30, [{ date: "2026-10-05", slots: [] }])).toEqual([]);
    expect(admin.calls).toEqual([]);
  });

  it.each([
    ["an error", { data: null, error: { code: "42883" } }],
    ["no rows array", { data: null, error: null }],
  ])("a failed read (%s) throws availability_read_failed, never an empty day", async (_label, result) => {
    const admin = fakeAdmin(result);
    await expect(
      narrowToNoPreference(admin.client, "s", "v", 30, [{ date: "2026-10-05", slots: [slot("2026-10-05T14:00:00.000Z")] }]),
    ).rejects.toThrow(/^availability_read_failed:/);
  });
});
