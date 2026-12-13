import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

import { pendingResources } from "@/lib/export/resource-registry";

const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

// Strip line comments so an explanatory comment quoting the old wording does
// not itself trip the guard. Comments are how the correction records what it
// corrected; the guard is about what the SCREEN says.
function copyOnly(src: string): string {
  return src
    .split("\n")
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .join("\n");
}

// R0: the copy may not out-claim the export. The export carries fifteen files and the registry declares studio-owned
// record types it does not carry (treatment photos among them), so a completeness claim near "export" is banned.
// Constraint: the ban is conditional, active only while something studio-owned is PENDING; when the pending list
// empties the claim becomes true and the guard stops objecting on its own.

const EXPORT_COPY_SURFACES = [
  "app/page.tsx",
  "app/pricing/page.tsx",
  "app/features/charting-records/page.tsx",
  "app/(app)/settings/data/page.tsx",
];

/**
 * Absolute completeness claims. Each is only a problem NEAR the word "export":
 * "everything" in an unrelated sentence is not a claim about the archive.
 */
const ABSOLUTE_CLAIMS = [
  /full\s+(?:data\s+)?export/i,
  /full\s+studio\s+(?:history|data|records?)/i,
  /export\s+everything/i,
  /export[^.]{0,60}\ball\s+(?:your\s+)?records?\b/i,
  /\ball\s+(?:your\s+)?records?\b[^.]{0,60}export/i,
  /export[^.]{0,40}\beverything\b/i,
];

describe("no surface claims a complete export while resources are pending", () => {
  it("something IS still pending, so this guard is live rather than vacuous", () => {
    expect(pendingResources().length).toBeGreaterThan(0);
  });

  for (const surface of EXPORT_COPY_SURFACES) {
    it(`${surface} makes no unqualified completeness claim`, () => {
      const copy = copyOnly(read(surface));
      for (const claim of ABSOLUTE_CLAIMS) {
        expect(copy, `${surface} matches ${claim}`).not.toMatch(claim);
      }
    });
  }

  it("the exporter's own README makes none either", () => {
    const copy = copyOnly(read("app/(app)/settings/data/actions.ts"));
    expect(copy).not.toMatch(/your records leave with you/i);
    for (const claim of ABSOLUTE_CLAIMS) {
      expect(copy, `the README matches ${claim}`).not.toMatch(claim);
    }
  });
});

describe("the settings page states the scope instead of implying it", () => {
  const page = read("app/(app)/settings/data/page.tsx");

  it("renders the included, pending and withheld lists FROM the registry", () => {
    expect(page).toMatch(/from "@\/lib\/export\/resource-registry"/);
    expect(page).toMatch(/exportedResources\(\)/);
    expect(page).toMatch(/pendingResources\(\)/);
    expect(page).toMatch(/excludedResources\(\)/);
  });

  it("keeps no hand-written file list that could drift from the registry", () => {
    // The old page listed files as literal <li> bullets. Any bare ".csv"
    // literal in the JSX would be a second inventory forming again.
    const jsx = page.slice(page.indexOf("export default async function"));
    expect(jsx).not.toMatch(/"[a-z_]+\.csv"/);
  });

  it("says in words that the export is a subset, not the whole studio", () => {
    expect(page).toMatch(/NAMED SUBSET, not everything Hone holds/);
    expect(page).toMatch(/Not included yet/);
  });

  it("names the biggest omissions on the surface, not only behind a disclosure", () => {
    const summary = page.slice(0, page.indexOf("See all {pending.length}"));
    for (const phrase of ["treatment photos", "intake forms", "signed consents", "service\n                menu", "payment records"]) {
      expect(summary, `${phrase} should be named without expanding a details element`).toContain(phrase);
    }
  });

  it("no longer offers the export as a substitute for a backup", () => {
    expect(page).not.toMatch(/keep\s+your own copy of it somewhere safe/i);
    expect(page).toMatch(/It is not a full\s*\n?\s*backup of your studio/);
    expect(page).toMatch(/does not include sessions you have deleted/);
  });
});

// TERMS: deliberately not edited. app/terms/page.tsx sections 6 and 16 promise a copy of Your Data (photos included)
// while the self-serve export carries no photos. Whether section 16 is met by the self-serve subset or by an
// operator-assisted request is a legal-policy decision with a notice process, not a wording fix; this test keeps that
// stop visible in the suite.
describe("terms section 16 is an open legal-policy decision, not a copy fix", () => {
  const terms = read("app/terms/page.tsx");

  it("still defines Your Data to include photos", () => {
    expect(terms).toMatch(/treatment notes, and photos/);
  });

  it("still points a departing studio at the self-serve export", () => {
    expect(terms).toMatch(/Export Your Data\s*\n?\s*before you terminate/);
  });

  it("section 16 describes the in-app owner export and a request route for what it leaves out (HON-216)", () => {
    const s16 = terms.slice(terms.indexOf('id="data-export"'), terms.indexOf('id="changes-to-these-terms"'));
    expect(s16).toMatch(/studio owner can download the\s+studio&rsquo;s records/);
    expect(s16).toMatch(/does\s+not yet carry, such as photos/);
    expect(s16).toMatch(/For anything the export leaves out, email privacy@hone\.care/);
  });

  it("the effective date is unchanged by TRUTH-01A (last updated moved deliberately, most recently for HON-216)", () => {
    expect(terms).toMatch(/effectiveDate="May 22, 2026"/);
    expect(terms).toMatch(/lastUpdated="December 10, 2026"/);
  });
});
