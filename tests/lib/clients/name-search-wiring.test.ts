import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

const SURFACES = [
  "components/client-search.tsx",
  "lib/clients/drawer-matches.ts", // the booking drawer's list (QuickBookDrawer calls it, pinned below)
  "app/(app)/global-search-actions.ts",
];

describe("client search surfaces share one matcher", () => {
  it.each(SURFACES)("%s imports and calls matchesClientSearch", (rel) => {
    const src = read(rel);
    expect(src).toMatch(/from "@\/lib\/clients\/name-search"/);
    expect(src).toMatch(/matchesClientSearch\(/);
  });

  it.each(SURFACES)("%s no longer hand-rolls a raw name substring match", (rel) => {
    expect(read(rel)).not.toMatch(/\.name \?\? ""\)\.toLowerCase\(\)\.includes\(/);
  });
});

describe("global search orders client matches best-first (HON-58)", () => {
  it("sorts the merged candidates with sortByMatchRank, not by name alone", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("app/(app)/global-search-actions.ts", "utf8");
    expect(src).toMatch(/sortByMatchRank\(rows, query\)\.slice\(0, CLIENT_CAP\)/);
    expect(src).not.toMatch(/rows\.sort\(\(a, b\) => \(a\.name \?\? ""\)/);
  });
});

describe("the booking drawer ranks before it caps", () => {
  const drawer = read("app/(app)/calendar/QuickBookDrawer.tsx");
  it("calls rankDrawerClients and keeps no hand-rolled filter-then-slice", () => {
    expect(drawer).toMatch(/from "@\/lib\/clients\/drawer-matches"/);
    expect(drawer).toMatch(/rankDrawerClients\(allClients, clientQuery, MAX_CLIENT_RESULTS\)/);
    expect(drawer).not.toMatch(/matchesClientSearch/);
    expect(drawer).not.toMatch(/allClients\.filter\(/);
  });
  it("keeps the Showing first N of M line", () => {
    expect(drawer).toMatch(/Showing first \{clientMatches\.length\} of \{totalMatches\}/);
  });
});
