import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
vi.mock("server-only", () => ({}));
const h = vi.hoisted(() => ({ range: null as unknown }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/booking/public-slot-range", () => ({ fetchPublicSlotsForDates: async () => h.range }));
const { liveOpeningIo, DEFINITIVE_REFUSALS } = await import("@/lib/waitlist/batch-send-check-live");
const read = (range: unknown) => ((h.range = range), liveOpeningIo().slots({ slug: "s", serviceId: "v", dates: ["2026-12-17"] }));

describe("the live slot read classifies every refusal of the public slot reader", () => {
  it("an unreadable availability is a read failure (retried after the lease)", async () => {
    expect(await read({ ok: false, error: "Availability could not be read." })).toEqual({ ok: false, kind: "unreadable" });
  });
  it("a studio with no open days has nothing bookable", async () => {
    expect(await read({ ok: false, error: "This studio is not accepting bookings online.", reason: "no_open_days" })).toEqual({ ok: false, kind: "no_open_days" });
  });
  it("a missing service, or a studio with no active service, is definitive and left to the admit command, which refuses it", async () => {
    for (const error of ["Service not found.", "This studio is not accepting bookings online."]) {
      expect(await read({ ok: false, error })).toEqual({ ok: false, kind: "not_evaluable" });
    }
  });
  it("any other refusal is unreadable, never a reason to send: the public address changed between the two reads, or a wording this check does not know", async () => {
    for (const error of ["Studio not found.", "Some later refusal."]) {
      expect(await read({ ok: false, error })).toEqual({ ok: false, kind: "unreadable" });
    }
  });
  it("passes the horizon split through", async () => {
    expect(await read({ ok: true, slots: [], scanned: ["a"], skippedOutsideHorizon: ["b"] })).toEqual({ ok: true, slots: [], scanned: ["a"], skippedOutsideHorizon: ["b"] });
  });
  it("the reader still uses the wording of the definitive refusals this mapping depends on", () => {
    const reader = readFileSync("lib/booking/public-slot-range.ts", "utf8");
    for (const error of DEFINITIVE_REFUSALS) expect(reader).toContain(`error: "${error}"`);
  });
});
