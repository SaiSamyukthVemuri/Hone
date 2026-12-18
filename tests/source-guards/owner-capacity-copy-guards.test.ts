import { COMPOSED_DASHBOARD } from "../app/dashboard/helpers/composed-dashboard";
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

import { NAV_ENTRIES } from "@/lib/search/navigation-registry";

const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

// Owner capacity: the copy may not out-claim the number. Booking depth counts future TREATMENT appointments
// (`summarizeFutureTreatment` excludes consultations), so a client whose only future booking is a consultation is in
// the zero band, and copy promising "nothing booked" tells the owner the opposite of what the figure means.
// Constraint: scope is the OWNER-CAP surface only; app/(app)/calendar/upcoming/page.tsx counts every appointment, so
// its "Nothing booked" is true there.

const OWNER_CAP_SOURCES = [
  "app/(app)/dashboard/capacity/page.tsx",
  "lib/dashboard/owner-capacity.ts",
  "lib/dashboard/owner-capacity-model.ts",
];

/** The claim, in the shapes it has actually taken on this branch. */
const OVER_BROAD = /nothing\s+(?:booked|on the calendar)|every future appointment/i;

describe("owner capacity copy — never claims more than the figure supports", () => {
  it.each(OWNER_CAP_SOURCES)("%s makes no 'nothing booked' claim anywhere", (rel) => {
    // Comments included on purpose. A comment stating the wrong product rule is
    // how the next person reintroduces it in the UI.
    expect(read(rel).replace(/\s+/g, " ")).not.toMatch(OVER_BROAD);
  });

  it("the capacity page says TREATMENT wherever it describes what it finds", () => {
    // JSX wraps copy across lines, so every phrase is matched
    // whitespace-tolerantly — a guard that a reformat can break is a guard
    // people delete.
    const page = read(OWNER_CAP_SOURCES[0]).replace(/\s+/g, " ");
    expect(page).toMatch(/who has no treatment booked/i);
    expect(page).toMatch(/Future treatment booking depth/);
    expect(page).toMatch(/Counted cumulatively across future treatment appointments only/);
    expect(page).toMatch(/Consultations do not count/);
    expect(page).toMatch(/No treatment booked/);
    expect(page).toMatch(/Current clients’ upcoming treatment time/);
  });

  it("the dashboard entry point to the capacity page does not over-claim", () => {
    // Scoped to the capacity link block, not the whole dashboard: this file is
    // shared with other lanes and a whole-file ban would block them.
    // The secondary stack renders from app/(app)/dashboard/secondary-stack.tsx behind Suspense, so this reads the
    // COMPOSED source (tests/app/dashboard/helpers/composed-dashboard.ts).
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
    // The DESCRIPTION is what the product asserts, so it carries the rule...
    expect(entry!.description).not.toMatch(OVER_BROAD);
    expect(entry!.description).toMatch(/no treatment booked/i);
    // ...while the KEYWORDS are what a person types, so the broader phrase is
    // deliberately kept there. Someone searching "nothing booked" should still
    // find this page; being findable is not the same as claiming.
    expect(entry!.keywords).toContain("nothing booked");
    expect(entry!.keywords).toContain("no treatment booked");
  });
});
