import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? files(p) : [p]; });
const screens = ["app/(app)/financials/commissions", "app/(app)/settings/team/commissions", "app/(app)/earnings"].flatMap(files);
const text = screens.map((f) => readFileSync(f, "utf8")).join("\n");

// The simple commission screens replaced a first version. A join of branches must not bring the first version back.
describe("the first version of the commission screens is gone", () => {
  it.each(["Rates today", "Save rates", "How it&apos;s counted", "Uses the rate for everyone", "Set what this person earns from each payment."])("no screen says \"%s\"", (words) => {
    expect(text).not.toContain(words);
  });
  it("the simple ones are there", () => {
    for (const words of ["Set commission", "More conditions", "Finalize without paying", "To pay"]) expect(text).toContain(words);
  });
});
