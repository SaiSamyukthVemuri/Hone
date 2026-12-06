import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

function read(rel: string): string {
  return readFileSync(join(process.cwd(), rel), "utf8");
}
function stripComments(s: string): string {
  return s.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/^\s*\/\/.*$/gm, " ");
}

const PAGES = [
  { path: "/electrolysis-software", file: "app/electrolysis-software/page.tsx" },
  { path: "/features/treatment-memory", file: "app/features/treatment-memory/page.tsx" },
  { path: "/features/booking-calendar", file: "app/features/booking-calendar/page.tsx" },
  { path: "/features/charting-records", file: "app/features/charting-records/page.tsx" },
];

const FORBIDDEN: RegExp[] = [
  /google calendar/i,
  /calendar sync/i,
  /two-way sync/i,
  /form builder/i, // intake builder is NOT_BUILT
  /choose (their|a|your) (own )?practitioner|pick a practitioner|select a practitioner/i, // per-practitioner booking NOT_BUILT
  /legally binding/i,
  /\bHIPAA\b/i,
  /medical.?grade/i,
  /\bSOC ?2\b/i,
  /\bdeposits?\b/i,
  /prepaid|packages?\b/i,
  /multi.?location/i,
  /all.in.one/i,
  /AI.powered/i,
  /\bseamless\b/i,
  /revolutionary/i,
  /trusted by (thousands|hundreds|\d)/i,
  /\btestimonial/i,
];

describe("pillar + feature pages", () => {
  for (const p of PAGES) {
    describe(p.path, () => {
      const raw = read(p.file);
      const scan = stripComments(raw).replace(/\s+/g, " ");

      it("has exactly one H1 (Display)", () => {
        expect((raw.match(/<Display\b/g) ?? []).length).toBe(1);
      });

      it("uses the shared metadata helper for its own path", () => {
        expect(scan).toMatch(new RegExp(`marketingMetadata\\("${p.path.replace(/\//g, "\\/")}"\\)`));
      });

      it("has the truthful walkthrough CTA and internal links", () => {
        expect(scan).toMatch(/WALKTHROUGH/);
        expect(scan).toMatch(/RelatedLinks/);
      });

      it("has no unreleased-capability / Calendar / overclaim language", () => {
        for (const rx of FORBIDDEN) {
          expect(scan, `matched ${rx}`).not.toMatch(rx);
        }
      });
    });
  }

  for (const file of [
    "app/features/charting-records/page.tsx",
    "app/electrolysis-software/page.tsx",
  ]) {
  describe(`${file}: append-only is scoped, never chart-wide`, () => {
    const UNITS: ReadonlyArray<string> = stripComments(read(file))
      .replace(/<[^>]*>/g, "\u0000")
      .split(/[\u0000.!?]+/)
      .map((u) => u.replace(/\s+/g, " ").trim())
      .filter(Boolean);

    const CLAIM = /append-only|never (?:be )?overwritten|not overwritten/i;
    const KIND = /clinical|sterile-item|disinfectant/i;

    it("never promises append-only or no-overwrite without saying what KIND", () => {
      const claiming = UNITS.filter((u) => CLAIM.test(u));
      for (const unit of claiming) {
        expect(
          unit,
          `an unqualified append-only claim: "${unit}" — it must name clinical notes, or the sterile-item / disinfectant log that also has one, IN THE SAME heading or sentence`,
        ).toMatch(KIND);
      }
      expect(
        claiming.length,
        "the page makes no append-only claim, so nothing was checked",
      ).toBeGreaterThan(0);
    });

    it("splits headings apart, so a neighbour cannot qualify them", () => {
      const merged = UNITS.filter((u) => /append-only/i.test(u) && /overwritten/i.test(u));
      expect(
        merged,
        `an eyebrow and a title were flattened into one unit (${merged.join(" | ")}), so either could borrow the other's qualifier`,
      ).toEqual([]);
    });
  });
  }

  describe("charting-records states what is NOT retained", () => {
    const flat = stripComments(read("app/features/charting-records/page.tsx"))
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ");

    it("names the next-treatment note and says the record stays editable", () => {
      expect(flat).toMatch(/next-treatment note/i);
      expect(flat).toMatch(/stay editable|stays editable|remain editable/i);
    });
  });
});
