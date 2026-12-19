import { describe, it, vi } from "vitest";
import { forAll, type Rand } from "@/tests/helpers/mini-pbt";
import {
  BUFFERS, DATES, DURATIONS, ZONES, checkAvailabilityPrecedence, checkLanes, checkNoFreeStretchHidden,
  checkRescheduleExclusion, checkSlotsSafeAndWellFormed, type HoursRow, type SlotCase,
} from "./slot-spec";

// Randomised suites run hundreds of cases; give them room when the whole lane runs in parallel.
vi.setConfig({ testTimeout: 60_000 });

// Scheduling checks driven by a seeded random loop with no dependency (tests/helpers/mini-pbt.ts).
// Set MINI_PBT_SEED to replay one run.

const RUNS = 300;
const slotCase = (r: Rand): SlotCase => ({
  tz: r.pick(ZONES), date: r.pick(DATES),
  openHalfHours: r.weighted([[3, () => r.int(14, 22)], [1, () => r.int(0, 6)], [1, () => r.int(0, 46)]]),
  lengthHalfHours: r.int(1, 30), duration: r.pick(DURATIONS), buffer: r.pick(BUFFERS), pack: r.bool(),
  reservations: r.array(0, 5, () => ({ offsetMin: r.int(0, 160) * 5, lengthMin: r.int(3, 24) * 5, appointment: r.int(0, 3) > 0 })),
  exclude: r.int(0, 4),
});
const hoursRow = (r: Rand): HoursRow => ({ practitioner: r.pick(["studio", "p1", "p2"] as const), kind: r.pick(["default", "override"] as const), open: r.int(0, 3) > 0, openHour: r.int(6, 12), len: r.int(1, 10) });

describe("scheduling properties (plain seeded loop)", () => {
  it("offered slots never overlap a booking or its buffer, stay inside hours, and are well formed", () => forAll(RUNS, slotCase, checkSlotsSafeAndWellFormed));
  it("every free stretch long enough for the appointment offers at least one slot", () => forAll(RUNS, slotCase, checkNoFreeStretchHidden));
  it("rescheduling: excluding the moved appointment equals the day without it", () => forAll(RUNS, slotCase, checkRescheduleExclusion));
  it("calendar lanes: overlapping appointments never share a column", () => forAll(RUNS, (r) => r.array(0, 12, () => ({ top: r.int(0, 200), height: r.int(1, 80) })), checkLanes));
  it("practitioner hours: own override, then studio override, then own week, then studio week", () => forAll(RUNS, (r) => [r.array(0, 6, () => hoursRow(r)), r.bool()] as const, ([rows, cap]) => checkAvailabilityPrecedence(rows, cap)));
});
