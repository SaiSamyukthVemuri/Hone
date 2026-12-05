import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { countOpenWeeklyDays, readOpenStudioWideWeeklyDays } from "@/lib/booking/public-readiness";

// Codex P2 on #1977. Both public booking commands refuse a studio with no open
// STUDIO-WIDE weekly day (`public_booking_unavailable`, 0170 and 0416), even when
// a practitioner's own weekly hours are open (individual hours on, 0417). Every
// public readiness read counts studio-wide days only, through one query, so the
// page, the day list, "Next available", the range loader and submit refuse
// together. The behaviour against the real commands is proved in
// tests/db/public-choice-display-parity.db.test.ts.

function fakeAdmin() {
  const calls: Array<[string, ...unknown[]]> = [];
  const chain = {
    select: (cols: string) => (calls.push(["select", cols]), chain),
    eq: (col: string, val: unknown) => (calls.push(["eq", col, val]), chain),
    is: (col: string, val: unknown) => (calls.push(["is", col, val]), chain),
  };
  return {
    calls,
    client: { from: (t: string) => (calls.push(["from", t]), chain) } as never,
  };
}

describe("readOpenStudioWideWeeklyDays", () => {
  it("reads the studio's OPEN, STUDIO-WIDE weekly days only", () => {
    const admin = fakeAdmin();
    readOpenStudioWideWeeklyDays(admin.client, "studio-1");
    expect(admin.calls).toEqual([
      ["from", "studio_availability_default"],
      ["select", "is_open,open_time,close_time"],
      ["eq", "studio_id", "studio-1"],
      ["is", "practitioner_id", null],
      ["eq", "is_open", true],
    ]);
  });
});

describe("countOpenWeeklyDays", () => {
  it("counts open days with both times, and nothing else", () => {
    expect(
      countOpenWeeklyDays([
        { is_open: true, open_time: "09:00", close_time: "17:00" },
        { is_open: true, open_time: null, close_time: "17:00" },
        { is_open: false, open_time: "09:00", close_time: "17:00" },
      ]),
    ).toBe(1);
    expect(countOpenWeeklyDays(null)).toBe(0);
  });
});

describe("every public readiness read goes through it", () => {
  const FILES = ["app/book/[slug]/page.tsx", "app/book/[slug]/actions.ts", "lib/booking/public-slot-range.ts"];
  it.each(FILES)("%s reads open days only through readOpenStudioWideWeeklyDays", (file) => {
    const src = readFileSync(file, "utf8");
    expect(src).toContain("readOpenStudioWideWeeklyDays(admin, studio");
    expect(src).not.toMatch(/\.from\(\s*["']studio_availability_default["']\s*\)/);
  });
});
