import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buttonClasses } from "@/components/ui/button";
const ROOT = process.cwd();
const FILES = {
  timeline: "components/client-appointment-timeline.tsx",
  plans: "components/treatment-plans-card.tsx",
  portal: "components/portal-messages-card.tsx",
} as const;
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
describe("Cluster B: the hand-rolled short recipe is gone", () => {
  for (const [name, file] of Object.entries(FILES)) {
    it(`${name} no longer spells the 28-30px recipe by hand`, () => {
      expect(
        read(file),
        "px-3 py-1.5 with text-xs computes to ~30px — under the thumb floor",
      ).not.toMatch(/px-3 py-1\.5/);
    });
  }
});
describe("Cluster B: the primitive supplies what the recipe lacked", () => {
  it("carries the 44px floor on touch and relaxes only for a fine pointer", () => {
    const cls = buttonClasses({ variant: "secondary", size: "sm" });
    expect(cls).toContain("min-h-[44px]");
    expect(cls).toContain("inline-flex");
    expect(cls).toContain("pointer-fine:min-h-8");
    expect(cls).not.toMatch(/\b(sm|md|lg):min-h-/);
  });
  it("adds the focus indicator these thirteen never had", () => {
    const cls = buttonClasses({ variant: "secondary", size: "sm" });
    expect(cls).toContain("focus-visible:ring-2");
    expect(cls).not.toMatch(/(^|\s)focus:/);
  });
  it("adds press acknowledgement, because :hover never fires on touch", () => {
    expect(buttonClasses({ variant: "primary", size: "sm" })).toMatch(/active:/);
    expect(buttonClasses({ variant: "secondary", size: "sm" })).toContain(
      "hone-transition-press",
    );
  });
  it("keeps the type size at 12px — density comes from the box, not the text", () => {
    expect(buttonClasses({ variant: "secondary", size: "sm" })).toContain("text-xs");
  });
});
