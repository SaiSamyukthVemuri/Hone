import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
const page = readFileSync("app/(app)/calendar/page.tsx", "utf8");
const team = page.slice(page.indexOf("async function renderTeamDayView"));
describe("team day view layout contract", () => {
  it("renders no grid when there are no columns", () => {
    expect(team).toMatch(/columns\.length === 0 \? \(/);
  });
});
