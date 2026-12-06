import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

function read(rel: string): string {
  return readFileSync(join(process.cwd(), rel), "utf8");
}

const MODULE = read("lib/intake/review-flags.ts");
const PAGE = read("app/(app)/clients/[id]/intake/page.tsx");
const PUBLIC_INTAKE = read("app/intake/[token]/page.tsx");

const codeOnly = (src: string): string =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter((l) => !l.trim().startsWith("//") && !l.trim().startsWith("*"))
    .join("\n");

describe("review-flags deriver is pure", () => {
  it("does no I/O (no supabase / createClient / fetch)", () => {
    expect(MODULE).not.toMatch(/supabase|createClient|createAdminClient|fetch\(/);
  });

  it("derives only from existing intake question keys (no new field, no _notes parsing)", () => {
    expect(MODULE).toMatch(/@\/lib\/intake\/questions/);
    expect(codeOnly(MODULE)).not.toMatch(/_notes/);
  });
});

describe("forbidden clinical-decision wording (new code only)", () => {
  const forbidden: Array<[string, RegExp]> = [
    ["safe", /\bsafe\b/i],
    ["unsafe", /\bunsafe\b/i],
    ["cleared", /\bcleared\b/i],
    ["approved", /\bapproved\b/i],
    ["do not treat", /do not treat/i],
    ["contraindicated", /contraindicat/i],
    ["diagnosis", /diagnos/i],
    ["clinically verified", /clinically verified/i],
    ["recommended treatment", /recommended treatment/i],
  ];
  for (const [name, re] of forbidden) {
    it(`flags module never uses "${name}"`, () => {
      expect(codeOnly(MODULE)).not.toMatch(re);
    });
    it(`review page never uses "${name}"`, () => {
      expect(codeOnly(PAGE)).not.toMatch(re);
    });
  }
});

describe("allowed wording is present", () => {
  it("module exposes the allowed level wording", () => {
    expect(MODULE).toMatch(/Medical authorization may be required/);
    expect(MODULE).toMatch(/Review before treatment/);
    expect(MODULE).toMatch(/Precaution noted/);
    expect(MODULE).toMatch(/Based on intake response/);
  });

  it("card uses the allowed header + professional-judgment caveat", () => {
    expect(PAGE).toMatch(/Intake review needed/);
    expect(PAGE).toMatch(/Use professional judgment and clinic policy\./);
    expect(PAGE).toMatch(/latest recorded intake/i);
  });
});

describe("practitioner-only surface", () => {
  it("the review page mounts the derived flags card", () => {
    expect(PAGE).toMatch(/deriveIntakeReviewFlags/);
    expect(PAGE).toContain("const catalogue = questionnaireForRow(intake.questionnaire_snapshot)");
    expect(PAGE).toContain("const INTAKE_STEPS = catalogue.steps");
    expect(PAGE).toMatch(/<IntakeReviewFlags responses=\{responses\} steps=\{INTAKE_STEPS\} \/>/);
    expect(PAGE).toContain("deriveIntakeReviewFlags(responses, steps)");
  });

  it("the public client-facing intake route does NOT render review flags", () => {
    expect(PUBLIC_INTAKE).not.toMatch(/deriveIntakeReviewFlags|IntakeReviewFlags/);
  });
});

describe("modality badges (PR #267)", () => {
  it("the module exposes the allowed chart badge wording", () => {
    expect(MODULE).toMatch(/Review before thermolysis/);
    expect(MODULE).toMatch(/Review before continuous\/galvanic current/);
    expect(MODULE).toMatch(/Medical authorization may be required/);
    expect(MODULE).toMatch(/Precaution noted/);
  });

  it("the card renders each flag's badges via MODALITY_WORDING", () => {
    expect(PAGE).toMatch(/MODALITY_WORDING/);
    expect(PAGE).toMatch(/flag\.badges\.map/);
  });

  it("'contraindicated' never reaches the module or card (allowed only in docs/tests)", () => {
    expect(codeOnly(MODULE)).not.toMatch(/contraindicat/i);
    expect(codeOnly(PAGE)).not.toMatch(/contraindicat/i);
  });

  it("the public client-facing route still has no modality badges", () => {
    expect(PUBLIC_INTAKE).not.toMatch(/MODALITY_WORDING|thermolysis|galvanic/i);
  });
});
