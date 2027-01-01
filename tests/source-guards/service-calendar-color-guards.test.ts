import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");
const code = (rel: string) =>
  read(rel).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

const ACTIONS = "app/(app)/settings/services/actions.ts";
const COLORS = "lib/calendar/service-colors.ts";

vi.mock("server-only", () => { throw new Error("Server code reached the service editor"); });
vi.mock("next/headers", () => { throw new Error("Request data belongs on the server"); });
vi.mock("@/lib/postcare/visit-aftercare", () => { throw new Error("Aftercare reads belong on the server"); });
vi.mock("@/app/(app)/settings/services/actions", () => { throw new Error("The form supplies the action"); });

it("keeps the repeated fields in a client component without loading server code", async () => {
  expect(code("app/(app)/settings/services/ServiceFields.tsx")).toMatch(/^\s*["']use client["']/);
  const { ServiceFields } = await import("@/app/(app)/settings/services/ServiceFields");
  expect(ServiceFields).toBeTypeOf("function");
});

describe("service calendar color — settings server contract", () => {
  const src = code(ACTIONS);
  it("validates the color against the allowlist (isServiceColorKey), rejecting invalid/rose/red", () => {
    expect(src).toMatch(/import \{ isServiceColorKey \} from "@\/lib\/calendar\/service-colors"/);
    expect(src).toMatch(/if \(!isServiceColorKey\(v\)\)/);
    expect(src).toMatch(/const COLOR_INVALID = "Choose a calendar colour from the list, then save again\."/); // HON-124 item 20: returned, not thrown
    expect(src).toMatch(/if \(calendar_color === null\) return actionFailed\(COLOR_INVALID\)/);
  });
  it("persists calendar_color on both create and update (validated), update scoped to the authed studio", () => {
    expect((src.match(/const calendar_color = parseCalendarColor\(formData\.get\("calendar_color"\)\)/g) ?? []).length).toBeGreaterThanOrEqual(2);
    expect(src).toMatch(/\.insert\(\{ \.\.\.base, calendar_color \}\)/);
    expect(src).toMatch(/\.update\(\{ \.\.\.update, calendar_color \}\)/);
    expect(src).toMatch(/\.eq\("id", id\)/);
    expect(src).toMatch(/\.eq\("studio_id", studioId\)/);
    expect(src).toMatch(/assertOwner\(\)/); // owner-only
    // migration-order write fallback (retry without calendar_color when absent).
    expect(src).toMatch(/isMissingColumnError\(error, "calendar_color"\)/);
  });
  it("does NOT infer color from name, duration, or client history", () => {
    expect(src).not.toMatch(/\.name.*includes|includes\("consult"\)/i);
    expect(src).not.toMatch(/duration.*color|color.*duration/i);
  });
});

describe("service calendar color — canonical mapping is the authority", () => {
  it("the color module never emits rose/red and hashing is no longer the view authority", () => {
    const m = read(COLORS);
    expect(m).toMatch(/export function appointmentCardClasses/);
    expect(m).not.toMatch(/rose-|red-/);
  });
  it("no view imports serviceCardClasses as its normal path (uses appointmentCardClasses)", () => {
    for (const v of ["DayColumn", "MonthView", "MobileDayTimeline"]) {
      const src = read(`app/(app)/calendar/${v}.tsx`);
      expect(src, `${v} uses appointmentCardClasses`).toMatch(/appointmentCardClasses/);
      expect(src).not.toMatch(/serviceCardClasses/);
    }
  });
});
