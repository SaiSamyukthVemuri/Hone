import { describe, it, vi } from "vitest";
import { forAll, type Rand } from "@/tests/helpers/mini-pbt";
import { TZ_ZONES, checkDayStartIsOnThatDay, checkOrderPreserved, checkReminderNeverSilentlyLost, checkRoundTrip, checkSkippedTimeFollowsConvention, type LocalCase, type ReminderCase } from "./tz-spec";

// Randomised suites run hundreds of cases; give them room when the whole lane runs in parallel.
vi.setConfig({ testTimeout: 60_000 });

// Time zone checks driven by a seeded random loop with no dependency (tests/helpers/mini-pbt.ts).
// The check gated by PBT_KNOWN_DEFECTS pins the old skipped-hour convention. The daylight saving policy
// (17 Dec 2026) rejects a skipped time instead of resolving it, so it stays skipped until it is replaced.

const RUNS = 200;
const minute = (r: Rand) => r.weighted([[2, () => r.int(0, 48) * 5], [1, () => r.int(0, 287) * 5]]);
const localCase = (r: Rand): LocalCase => ({ tz: r.pick(TZ_ZONES), dayIndex: r.int(0, 20), minute: minute(r), minute2: minute(r) });
const known = process.env.PBT_KNOWN_DEFECTS === "1" ? it : it.skip;

describe("time zone properties (plain seeded loop)", () => {
  it("a local time that exists converts to UTC and back unchanged", () => forAll(RUNS, localCase, checkRoundTrip));
  it("later local times on the same day are later instants", () => forAll(RUNS, localCase, checkOrderPreserved));
  known("a skipped local time follows Hone's documented convention (one hour before the wall-clock string) in every zone", () =>
    forAll(RUNS, (r) => ({ tz: r.pick(TZ_ZONES), dayIndex: r.int(0, 20), minute: r.int(0, 48) * 5, minute2: 0 }), checkSkippedTimeFollowsConvention));
  it("the start of a local day is an instant on that day", () =>
    forAll(RUNS, (r) => ({ tz: r.pick(TZ_ZONES), dayIndex: r.int(0, 20), minute: 0, minute2: 0 }), checkDayStartIsOnThatDay));
  it("an SMS reminder is sent once inside 8 AM to 9 PM, or its skip is logged, never silently lost", () =>
    forAll(RUNS / 4, (r): ReminderCase => ({ tz: r.pick(TZ_ZONES), dayIndex: r.int(0, 20), minute: r.int(0, 287) * 5, kind: r.pick(["24h", "2h"] as const) }), checkReminderNeverSilentlyLost));
});
