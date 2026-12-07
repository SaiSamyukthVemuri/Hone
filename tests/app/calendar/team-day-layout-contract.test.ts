import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

// HON-48: the Day view takes its geometry from lib/calendar/team-day-layout.ts (columns share the full
// width equally, with a named minimum) and says so when nobody is working or nobody is selected,
// rather than render an empty grid.
const page = readFileSync("app/(app)/calendar/page.tsx", "utf8");
const team = page.slice(page.indexOf("async function renderTeamDayView"));

describe("team day view layout contract", () => {
  it("renders no grid when there are no columns", () => {
    expect(team).toMatch(/columns\.length === 0 \? \(/);
  });
});
