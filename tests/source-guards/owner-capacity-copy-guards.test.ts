import { COMPOSED_DASHBOARD } from "../app/dashboard/helpers/composed-dashboard";
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { NAV_ENTRIES } from "@/lib/search/navigation-registry";
const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");
const OWNER_CAP_SOURCES = [
  "app/(app)/dashboard/capacity/page.tsx",
  "lib/dashboard/owner-capacity.ts",
  "lib/dashboard/owner-capacity-model.ts",
];
const OVER_BROAD = /nothing\s+(?:booked|on the calendar)|every future appointment/i;
describe("owner capacity copy — never claims more than the figure supports", () => {
  it.each(OWNER_CAP_SOURCES)("%s makes no 'nothing booked' claim anywhere", (rel) => {
    expect(read(rel).replace(/\s+/g, " ")).not.toMatch(OVER_BROAD);
  });
  it("the dashboard entry point to the capacity page does not over-claim", () => {
    const dash = COMPOSED_DASHBOARD;
    const at = dash.indexOf("/dashboard/capacity");
    expect(at, "the dashboard must still link to the capacity page").toBeGreaterThan(-1);
    const block = dash.slice(at, at + 600).replace(/\s+/g, " ");
    expect(block).not.toMatch(OVER_BROAD);
    expect(block).toMatch(/no treatment booked/i);
  });
  it("the search entry describes the page truthfully", () => {
    const entry = NAV_ENTRIES.find((e) => e.id === "dashboard-capacity");
    expect(entry, "the capacity entry must stay registered").toBeDefined();
    expect(entry!.description).not.toMatch(OVER_BROAD);
    expect(entry!.description).toMatch(/no treatment booked/i);
    expect(entry!.keywords).toContain("nothing booked");
    expect(entry!.keywords).toContain("no treatment booked");
  });
});
