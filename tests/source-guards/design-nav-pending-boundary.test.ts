import { describe, expect, it } from "vitest";
import { countMatches, readSources, type SourceFile } from "./design-guard-scan";

// DESIGN.md contract 2d (NAV-ACK-SHELL-HANDOFF): the `data-nav-pending`
// acknowledgement is bounded to the two transient shell surfaces. Anywhere a
// navigation control survives its own press, contract 2c (PendingLink) is the
// leaf; widening 2d is UX-03's decision, which has not been made.

const BOUNDED_TO = ["app/(app)/GlobalSearch.tsx", "app/(app)/MobileMenu.tsx"];

const NAV_PENDING = /data-nav-pending|dataNavPending/g;

function navPendingFaults(files: readonly SourceFile[]): string[] {
  const users = Object.keys(countMatches(files, NAV_PENDING));
  return [
    ...users
      .filter((f) => !BOUNDED_TO.includes(f))
      .map((f) => `${f}: uses data-nav-pending, which DESIGN.md contract 2d bounds to ${BOUNDED_TO.join(" + ")}. Use PendingLink (contract 2c) instead.`),
    ...BOUNDED_TO.filter((f) => !users.includes(f)).map(
      (f) => `${f}: no longer uses data-nav-pending. Remove it from BOUNDED_TO and update DESIGN.md contract 2d.`,
    ),
  ].sort();
}

describe("data-nav-pending stays bounded to MobileMenu + GlobalSearch (DESIGN.md contract 2d)", () => {
  const files = readSources(["app", "components", "lib"]);

  it("scans the real tree", () => {
    expect(files.length).toBeGreaterThan(1000);
  });

  it("only the two bounded surfaces use the mechanism", () => {
    expect(navPendingFaults(files)).toEqual([]);
  });

  it("reports a new user and a dropped bounded surface; ignores comments", () => {
    const fixture: SourceFile[] = [
      ["app/(app)/GlobalSearch.tsx", `<span data-nav-pending="true" />`],
      ["components/new-drawer.tsx", `<span data-nav-pending="true" />`],
      ["components/explains.tsx", `// unlike data-nav-pending, this uses PendingLink`],
    ];
    expect(navPendingFaults(fixture)).toEqual([
      "app/(app)/MobileMenu.tsx: no longer uses data-nav-pending. Remove it from BOUNDED_TO and update DESIGN.md contract 2d.",
      `components/new-drawer.tsx: uses data-nav-pending, which DESIGN.md contract 2d bounds to ${BOUNDED_TO.join(" + ")}. Use PendingLink (contract 2c) instead.`,
    ]);
  });
});
