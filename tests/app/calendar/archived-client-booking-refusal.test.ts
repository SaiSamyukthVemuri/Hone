import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ARCHIVED_CLIENT_BOOKING_DB_CODE,
  ARCHIVED_CLIENT_BOOKING_MESSAGE,
  isArchivedClientBookingRefusal,
} from "@/lib/clients/archive-guard";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

// PD-P7B-03: the database refuses an upcoming visit for an archived client
// (0532, P7A02). Every staff path that can create, move or restore one maps
// that refusal to one calm sentence; public pages keep a neutral one.
// Reassigning to another practitioner at the same time is not refused.
describe("archived-client booking refusal", () => {
  it("recognises only the 0532 code", () => {
    expect(ARCHIVED_CLIENT_BOOKING_DB_CODE).toBe("P7A02");
    expect(isArchivedClientBookingRefusal({ code: "P7A02" })).toBe(true);
    for (const e of [null, undefined, {}, { code: "P7A01" }, { code: "23514" }]) expect(isArchivedClientBookingRefusal(e)).toBe(false);
    expect(ARCHIVED_CLIENT_BOOKING_MESSAGE).toBe("This client is archived. Reactivate them first.");
    expect(ARCHIVED_CLIENT_BOOKING_MESSAGE).not.toMatch(/—/);
  });

  it.each([
    "app/(app)/calendar/actions.ts",
    "app/(app)/calendar/move-appointment-actions.ts",
    "app/(app)/calendar/appointment-repair-actions.ts",
    "app/(desk)/desk/booking-actions.ts",
  ])("%s maps the refusal to the staff sentence", (file) => {
    const src = read(file);
    expect(src).toMatch(/isArchivedClientBookingRefusal\(/);
    expect(src).toMatch(/ARCHIVED_CLIENT_BOOKING_MESSAGE/);
  });

  it.each([
    "app/book/[slug]/actions.ts",
    "app/reschedule/[token]/actions.ts",
    "app/portal/rebook-actions.ts",
  ])("%s answers neutrally and never shows the staff sentence", (file) => {
    const src = read(file);
    expect(src).toMatch(/isArchivedClientBookingRefusal\(/);
    expect(src).not.toMatch(/ARCHIVED_CLIENT_BOOKING_MESSAGE/);
  });
});
