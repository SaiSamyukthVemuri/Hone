import { describe, expect, it } from "vitest";

function submittedStartIsAcceptable(
  newStartsAt: Date,
  now: Date = new Date(),
): boolean {
  if (Number.isNaN(newStartsAt.getTime())) return false;
  return newStartsAt.getTime() > now.getTime();
}

describe("rescheduleAppointmentViaTokenAction submitted-start guard", () => {
  const now = new Date("2026-06-04T15:00:00Z");

  it("accepts a start strictly after now", () => {
    expect(
      submittedStartIsAcceptable(new Date("2026-06-04T15:00:01Z"), now),
    ).toBe(true);
  });

  it("rejects a start exactly at now (strict > comparison)", () => {
    expect(
      submittedStartIsAcceptable(new Date("2026-06-04T15:00:00Z"), now),
    ).toBe(false);
  });

  it("rejects a start one minute before now", () => {
    expect(
      submittedStartIsAcceptable(new Date("2026-06-04T14:59:00Z"), now),
    ).toBe(false);
  });

  it("rejects a start days in the past", () => {
    expect(
      submittedStartIsAcceptable(new Date("2026-06-01T10:00:00Z"), now),
    ).toBe(false);
  });

  it("rejects an invalid date", () => {
    expect(submittedStartIsAcceptable(new Date("not-a-date"), now)).toBe(false);
  });

  it("uses the live clock when `now` is omitted", () => {
    const aMinuteAgo = new Date(Date.now() - 60_000);
    const inAMinute = new Date(Date.now() + 60_000);
    expect(submittedStartIsAcceptable(aMinuteAgo)).toBe(false);
    expect(submittedStartIsAcceptable(inAMinute)).toBe(true);
  });
});
