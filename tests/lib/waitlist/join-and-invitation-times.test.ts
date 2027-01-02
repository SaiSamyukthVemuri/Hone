import { describe, expect, it } from "vitest";
import { joinedAtClaim, joinedAtNote, mayRenderAsWait } from "@/lib/waitlist/entry-provenance";
import { formatSlotDayLabel } from "@/lib/waitlist/invitation-offer";
import { ageLabel } from "@/lib/waitlist/over-invite-progress";

const stamp = "2026-01-01T00:00:00Z";

describe("waitlist join dates", () => {
  it("shows the form submission time without a studio-records qualifier", () => {
    const claim = joinedAtClaim("form", stamp);
    expect(claim).toEqual({ kind: "observed", joinedAt: stamp });
    expect(joinedAtNote(claim)).toBeNull();
  });

  it("identifies a supplied date as coming from studio records when showing the wait", () => {
    const claim = joinedAtClaim("operator_supplied", stamp);
    expect(claim).toEqual({ kind: "asserted", joinedAt: stamp });
    expect(mayRenderAsWait(claim)).toBe(true);
    expect(joinedAtNote(claim)).toBe("from studio records");
  });

  it("labels an unknown join date without calculating a wait from the import time", () => {
    const claim = joinedAtClaim("unknown", stamp);
    expect(mayRenderAsWait(claim)).toBe(false);
    expect(joinedAtNote(claim)).toBe("join date unknown");
  });

  it("withholds the join date when a form lacks a timestamp", () => {
    expect(joinedAtClaim("form", null)).toEqual({ kind: "unknown" });
  });
});

describe("elapsed time since an invitation batch", () => {
  const age = (minutes: number) => ageLabel(stamp, Date.parse(stamp) + minutes * 60_000);

  it("avoids negative minutes when the display clock trails the sender", () => {
    expect(age(-2)).toBe("0 minutes ago");
  });

  it("switches to a singular hour at sixty minutes", () => {
    expect(age(59)).toBe("59 minutes ago");
    expect(age(60)).toBe("1 hour ago");
  });

  it("switches to days only after 48 full hours", () => {
    expect(age(2879)).toBe("47 hours ago");
    expect(age(2880)).toBe("2 days ago");
  });
});

it("shows the correct weekday and date for an opening on leap day", () => {
  expect(formatSlotDayLabel("2024-02-29")).toBe("Thu, Feb 29");
});
