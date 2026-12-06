import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { softwareApplicationLd } from "@/lib/marketing/jsonld";
import {
  FILM,
  MARKETING_PAGES,
  PAYMENT_QUALIFIER,
  POSITIONING,
  WALKTHROUGH,
} from "@/lib/marketing/content";

const ROOT = path.resolve(__dirname, "../../..");

const MARKETING_ROOTS = [
  "lib/marketing",
  "app/page.tsx",
  "app/electrolysis-software",
  "app/features",
  "app/pricing",
  "app/demo",
  "app/resources",
  "app/_components/marketing",
  "app/layout.tsx",
  "app/opengraph-image.tsx",
] as const;

const REQUIRED_IN_CENSUS = [
  "lib/marketing/content.ts",
  "lib/marketing/jsonld.ts",
  "app/page.tsx",
  "app/layout.tsx",
  "app/opengraph-image.tsx",
] as const;

function walk(rel: string, out: string[]): void {
  const full = path.join(ROOT, rel);
  let stat;
  try {
    stat = statSync(full);
  } catch {
    return;
  }
  if (stat.isFile()) {
    if (full.endsWith(".ts") || full.endsWith(".tsx")) out.push(rel);
    return;
  }
  for (const entry of readdirSync(full)) walk(path.join(rel, entry), out);
}

const MARKETING_SOURCES: ReadonlyArray<{ file: string; src: string }> = (() => {
  const files: string[] = [];
  for (const root of MARKETING_ROOTS) walk(root, files);
  return files.map((file) => ({ file, src: readFileSync(path.join(ROOT, file), "utf8") }));
})();

const RETIRED = [
  {
    label: "former heroH1",
    parts: ["remembers", "every treatment"],
    sha256: "74c277654360668f59b27cbb51fcfcaa34c2258b9f7dc3bc59f8ccc50682b890",
  },
  {
    label: "rival-tools claim",
    parts: ["part other", "tools forget"],
    sha256: "40c22797cfed9531f158bc9d75b4f35fb9a766e21e4ea4f21f2250d594c188da",
  },
  {
    label: "former categoryAmbition",
    parts: ["operating system", "for a modern"],
    sha256: "4062ee43720afbb614363f1db9a25540fb4f411e1725fe80fb3bec2355fe65ab",
  },
  {
    label: "former proofLine",
    parts: ["Built around", "real electrolysis workflows"],
    sha256: "f138dca97bc8f0be6c2544946bf55fe3ef399cace8c85bdc2a834ff407b01422",
  },
  {
    label: "v2.2 hero proof strip (MKT-03)",
    parts: ["Built for electrolysis records", "· History by treated area"],
    sha256: "447bf1b629785789753e6d8eb753a733b215cf8164cf720db23fb02699924b91",
  },
  {
    label: "calendar-versus-treatment contrast (MKT-03 r3)",
    parts: ["Your calendar remembers", "the appointment"],
    sha256: "026279ea454ca5dce5e40b477861f990d2a09e860c6c20456bb3d8372ce05868",
  },
  {
    label: "generic-booking-tools claim (MKT-03 r3)",
    parts: ["the part generic", "booking tools forget"],
    sha256: "33e04705de89783bee1897d5263deff6640eac755f0b0d528ac5514136e52d5f",
  },
  {
    label: "homepage trust strip (MKT-03 r3)",
    parts: ["Records isolated by studio", "· Imported history stays marked as imported"],
    sha256: "6e1055e7f2ab4f7825cfb23189587f529c7764575ce16ae88caa9820e819c5b2",
  },
] as const;

const needle = (parts: ReadonlyArray<string>): string => parts.join(" ").toLowerCase();

describe("v2.2 retires strings from THE WHOLE MARKETING SURFACE", () => {
  it("reads a non-trivial set of marketing sources", () => {
    expect(MARKETING_SOURCES.length).toBeGreaterThan(10);
    const files = MARKETING_SOURCES.map((s) => s.file);
    for (const required of REQUIRED_IN_CENSUS) {
      expect(files, `${required} is not being censused`).toContain(required);
    }
  });

  it("no retired line survives in any marketing source, comments included", () => {
    const offenders: string[] = [];
    for (const { file, src } of MARKETING_SOURCES) {
      const hay = src.toLowerCase();
      for (const { label, parts } of RETIRED) {
        if (hay.includes(needle(parts))) offenders.push(`${file} (${label})`);
      }
    }
    expect(offenders, `retired copy still present: ${offenders.join(", ")}`).toEqual([]);
  });

  it("ANTI-VACUITY — each needle matches an INDEPENDENTLY pinned digest", () => {
    for (const { label, parts, sha256 } of RETIRED) {
      const joined = parts.join(" ");
      expect(
        createHash("sha256").update(joined).digest("hex"),
        `the ${label} needle does not match its pinned digest — a fragment was ` +
          `edited, so the absence check above is no longer watching that line`,
      ).toBe(sha256);
    }
    expect(new Set(RETIRED.map((r) => r.sha256)).size).toBe(RETIRED.length);
    expect(RETIRED.length).toBe(8);
  });

  it("the retired keys are gone as KEYS, not merely as values", () => {
    expect("categoryAmbition" in POSITIONING).toBe(false);
    expect("heroSupporting" in POSITIONING).toBe(false);
    expect("proofLine" in POSITIONING).toBe(false);
    expect("trustStrip" in POSITIONING).toBe(false);
    expect("filmClosingLine" in POSITIONING).toBe(false);
  });

  it("no retired copy reaches any route's title or description", () => {
    for (const page of MARKETING_PAGES) {
      const meta = `${page.title ?? ""} ${page.description ?? ""}`.toLowerCase();
      for (const { label, parts } of RETIRED) {
        expect(meta, `${page.path} metadata carries the ${label}`).not.toContain(needle(parts));
      }
    }
  });

  it("STRUCTURED DATA derives its description from the route, not a second copy", () => {
    const ld = softwareApplicationLd() as { description?: string };
    const home = MARKETING_PAGES.find((p) => p.path === "/");
    expect(ld.description).toBe(home?.description);
    for (const { parts } of RETIRED) {
      expect((ld.description ?? "").toLowerCase()).not.toContain(needle(parts));
    }
  });
});

describe("v2.2 hero and CTA constants are the deck's, verbatim", () => {
  it("pins the hero triple", () => {
    expect(POSITIONING.heroEyebrow).toBe("Electrolysis practice software");
    expect(POSITIONING.heroH1).toBe("Start the next treatment where the last one ended");
    expect(POSITIONING.heroSub).toBe(
      "Each treated area keeps its own history. Before a returning client sits down, " +
        "Hone brings forward last time's settings, response and notes.",
    );
  });

  it("pins both CTAs, and the secondary's destination with its label", () => {
    expect(WALKTHROUGH.primaryLabel).toBe("Request a walkthrough");
    expect(WALKTHROUGH.secondaryLabel).toBe("See how treatment memory works");
    expect(WALKTHROUGH.secondaryHref).toBe("/features/treatment-memory");
    const target = MARKETING_PAGES.find((p) => p.path === WALKTHROUGH.secondaryHref);
    expect(target, "the secondary CTA points at a route that is not declared").toBeTruthy();
  });

  it("STATES NO DURATION, on any surface v2.2 governs", () => {
    for (const key of [
      "primaryLabel",
      "primaryLabelShort",
      "secondaryLabel",
      "demoHeading",
    ] as const) {
      expect(WALKTHROUGH[key], `${key} promises a duration`).not.toMatch(/\d+\s*-?\s*minute/i);
    }
    for (const page of MARKETING_PAGES) {
      expect(
        `${page.title ?? ""} ${page.description ?? ""}`,
        `${page.path} metadata promises a duration`,
      ).not.toMatch(/\d+\s*-?\s*minute/i);
    }
  });
});

describe("v2.2 claim constants carry their register obligations", () => {
  it("naming payments obliges the qualifier to exist and be renderable", () => {
    expect(POSITIONING.everyPlanIncludes).toContain("payments");
    expect(PAYMENT_QUALIFIER).toBe("Payments are enabled during guided onboarding.");
  });

  it("the no-caps line claims only the absence that was verified", () => {
    expect(POSITIONING.noCapsLine).toBe(
      "Every plan includes the full treatment workflow, with no cap on clients or appointments.",
    );
    expect(POSITIONING.noCapsLine).not.toMatch(/unlimited/i);
  });

  it("the film label is carried verbatim, because it is burned into the video", () => {
    expect(POSITIONING.demoDataLabel).toBe("Demo data. Actual Hone application.");
    expect(POSITIONING.demoDataLabel).not.toContain("·");
  });

  it("every new line obeys the deck's house style", () => {
    const authored = [
      POSITIONING.heroH1,
      POSITIONING.heroSub,
      POSITIONING.differentiationLine,
      POSITIONING.assuranceLine,
      POSITIONING.noCapsLine,
      POSITIONING.everyPlanIncludes,
      POSITIONING.pricingHeading,
      POSITIONING.recordsHeading,
      POSITIONING.walkthroughHeading,
      POSITIONING.demoDataLabel,
      ...FILM.transcript,
    ];
    for (const line of authored) {
      expect(line, `"${line}" contains an em dash`).not.toContain("—");
      expect(line, `"${line}" contains an en dash`).not.toContain("–");
      expect(line, `"${line}" joins terms with middle dots`).not.toContain(" · ");
      expect(line.toLowerCase()).not.toMatch(/\bpatients?\b|\bclinics?\b|\bplatform\b/);
      expect(line.toLowerCase()).not.toContain("operating system");
    }
  });

  it("no heading constant ends in a full stop", () => {
    for (const heading of [
      POSITIONING.heroH1,
      POSITIONING.differentiationLine,
      POSITIONING.pricingHeading,
      POSITIONING.recordsHeading,
      POSITIONING.walkthroughHeading,
      WALKTHROUGH.demoHeading,
    ]) {
      expect(heading, `"${heading}" ends in a full stop`).not.toMatch(/\.$/);
    }
  });
});
