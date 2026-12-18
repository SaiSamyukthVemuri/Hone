import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BUSINESS_MENU_ITEMS, isBusinessPath } from "@/lib/nav/business-menu";

// Sam, 18 Dec 2026: Practice snapshot lives under Business, not on the dashboard. The component itself is unchanged.
const PAGE = "app/(app)/financials/snapshot/page.tsx";

describe("Practice snapshot moves to Business", () => {
  it("Business lists Practice snapshot at /financials/snapshot", () => {
    expect(BUSINESS_MENU_ITEMS.map((i) => [i.href, i.label])).toContainEqual(["/financials/snapshot", "Practice snapshot"]);
    expect(isBusinessPath("/financials/snapshot")).toBe(true);
  });

  it("the page renders the existing snapshot for owners only", () => {
    expect(existsSync(PAGE)).toBe(true);
    const src = readFileSync(PAGE, "utf8");
    expect(src).toMatch(/<PracticeSnapshot\b/);
    expect(src).toMatch(/practitioner\.role !== "owner"/);
  });

  it("the dashboard no longer renders the snapshot, and keeps the Practice capacity link", () => {
    const stack = readFileSync("app/(app)/dashboard/secondary-stack.tsx", "utf8");
    expect(stack).not.toMatch(/<PracticeSnapshot\b/);
    expect(stack).toMatch(/Practice capacity/);
  });
  it("an unreadable clinic setting is said plainly next to the figures, never silently read as false (Codex P2)", () => {
    const src = readFileSync(PAGE, "utf8");
    expect(src).toMatch(/staffManaged === STAFF_MANAGED_UNKNOWN/);
    expect(src).toMatch(/data-testid="staff-managed-unknown"/);
    expect(src).toMatch(/Could not read your client cancel and reschedule settings just now\./);
  });
});
