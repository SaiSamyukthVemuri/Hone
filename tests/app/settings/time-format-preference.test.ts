import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { DASHBOARD_WITH_ROWS } from "../dashboard/helpers/dashboard-source";
function read(rel: string): string {
  return readFileSync(path.resolve(__dirname, "../../../", rel), "utf8");
}
const HELPER = read("lib/booking/tz.ts");
const STUDIO_FORM = read("app/(app)/settings/calendar/StudioDisplayPreferencesForm.tsx");
const STUDIO_ACTION = read("app/(app)/settings/studio/actions.ts");
const CAL_PAGE = read("app/(app)/calendar/page.tsx");
const DAYCOL = read("app/(app)/calendar/DayColumn.tsx");
const DASH = DASHBOARD_WITH_ROWS;
const BLOCKS = read("app/(app)/settings/availability/TimedBlocksSection.tsx");
describe("centralized helper (no ad-hoc formatting)", () => {
  it("exposes resolveTimeFormat + formatTimeForStudio + TimeFormat", () => {
    expect(HELPER).toMatch(/export type TimeFormat = "12h" \| "24h"/);
    expect(HELPER).toMatch(/export function resolveTimeFormat/);
    expect(HELPER).toMatch(/export function formatTimeForStudio/);
    expect(HELPER).toMatch(/time_format_preference === "24h" \? "24h" : "12h"/);
  });
});
describe("settings UI + save", () => {
  it("form offers a 12h/24h choice and submits time_format", () => {
    expect(STUDIO_FORM).toMatch(/12-hour · 2:30 PM/);
    expect(STUDIO_FORM).toMatch(/24-hour · 14:30/);
    expect(STUDIO_FORM).toMatch(/fd\.set\("time_format", timeFormat\)/);
    expect(STUDIO_FORM).toMatch(/initialTimeFormat/);
  });
  it("save writes time_format_preference best-effort (pre-migration safe) and defaults to 12h", () => {
    expect(STUDIO_ACTION).toMatch(/time_format_preference: rawTimeFormat/);
    expect(STUDIO_ACTION).toMatch(/rawTimeFormat !== "12h" && rawTimeFormat !== "24h"/);
    expect(STUDIO_ACTION).toMatch(/PGRST204|42703|time_format_preference/);
  });
});
describe("practitioner-facing surfaces use the preference", () => {
  it("calendar threads timeFormat into DayColumn + month labels", () => {
    expect(CAL_PAGE).toMatch(/resolveTimeFormat\(studio\)/);
    expect(CAL_PAGE).toMatch(/timeFormat=\{timeFormat\}/);
    expect(CAL_PAGE).toMatch(/formatTimeForStudio\(new Date\(iso\), tz, timeFormat\)/);
  });
  it("DayColumn formats DISPLAY via the helper but keeps 24h for positioning", () => {
    expect(DAYCOL).toMatch(/formatTimeForStudio\(start, tz, timeFormat\)/);
    expect(DAYCOL).toMatch(/const localTime = localTimeString\(start, tz\);/);
    expect(DAYCOL).toMatch(/localTime\.split\(":"\)\.map\(Number\)/);
  });
  it("dashboard roster uses the preference", () => {
    expect(DASH).toMatch(/formatTimeForStudio\(new Date\(appt\.starts_at\), tz, timeFormat\)/);
    expect(DASH).toMatch(/rows=\{visibleAppointments\.map\(\(appt\) => \(\{[\s\S]*?\n\s+timeFormat: resolveTimeFormat\(studio\),\n/);
  });
  it("availability block DISPLAY uses the preference; the form INPUT stays 24h", () => {
    expect(BLOCKS).toMatch(/const time = formatTimeForStudio\(d, tz, format\)/);
    expect(BLOCKS).toMatch(/DEFAULT_START : localTimeString\(/);
    expect(BLOCKS).toMatch(/DEFAULT_END : localTimeString\(/);
  });
});
