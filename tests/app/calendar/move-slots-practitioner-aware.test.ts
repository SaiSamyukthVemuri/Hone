import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const MOVE = readFileSync(
  join(process.cwd(), "app/(app)/calendar/move-appointment-actions.ts"),
  "utf8",
);

describe("move slots are practitioner-aware", () => {
  it("studioRow carries practitioner_capacity_enabled into getAvailableSlots", () => {
    expect(MOVE).toMatch(/practitioner_capacity_enabled\?: boolean/);
    expect(MOVE).toMatch(/practitioner_capacity_enabled: studio\.practitioner_capacity_enabled/);
  });
  it("both getAvailableSlots call sites pass the resolved slot target (current practitioner or reassignment target)", () => {
    expect((MOVE.match(/duration_minutes, practitioner_id, service_id/g) ?? []).length).toBeGreaterThanOrEqual(1);
    expect((MOVE.match(/slotTarget/g) ?? []).length).toBeGreaterThanOrEqual(3);
    expect(MOVE).toMatch(/const slotTarget = target \?\? appt\.practitioner_id/);
  });
});
