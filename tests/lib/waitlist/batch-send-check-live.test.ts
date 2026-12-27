import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
vi.mock("server-only", () => ({}));
const h = vi.hoisted(() => ({ range: null as unknown }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/booking/public-slot-range", () => ({ fetchPublicSlotsForDates: async () => h.range }));
const { liveOpeningIo, SLOT_READ_FAILED } = await import("@/lib/waitlist/batch-send-check-live");
const read = (range: unknown) => ((h.range = range), liveOpeningIo().slots({ slug: "s", serviceId: "v", dates: ["2026-12-17"] }));

describe("the live slot read classifies every refusal of the public slot reader", () => {
  it("only an unreadable availability is a read failure (retried after the lease)", async () => {
    expect(await read({ ok: false, error: SLOT_READ_FAILED })).toEqual({ ok: false, kind: "unreadable" });
  });
  it("a studio with no open days has nothing bookable", async () => {
    expect(await read({ ok: false, error: "This studio is not accepting bookings online.", reason: "no_open_days" })).toEqual({ ok: false, kind: "no_open_days" });
  });
  it("a missing studio or service, or one not accepting bookings, is definitive and left to the admit command", async () => {
    for (const error of ["Studio not found.", "Service not found.", "This studio is not accepting bookings online."]) {
      expect(await read({ ok: false, error })).toEqual({ ok: false, kind: "not_evaluable" });
    }
  });
  it("passes the horizon split through", async () => {
    expect(await read({ ok: true, slots: [], scanned: ["a"], skippedOutsideHorizon: ["b"] })).toEqual({ ok: true, slots: [], scanned: ["a"], skippedOutsideHorizon: ["b"] });
  });
  it("the reader still uses the read-failure wording this mapping depends on", () => {
    expect(readFileSync("lib/booking/public-slot-range.ts", "utf8")).toContain(`error: "${SLOT_READ_FAILED}"`);
  });
});
