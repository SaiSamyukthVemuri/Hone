import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { INTAKE_STEPS } from "@/lib/intake/questions";
function read(rel: string): string {
  return readFileSync(join(process.cwd(), rel), "utf8");
}
function codeOnly(src: string): string {
  return src
    .split("\n")
    .filter((l) => !/^\s*\/\//.test(l))
    .join("\n")
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "");
}
const PAGE = read("app/(app)/clients/[id]/intake/page.tsx");
const PAGE_CODE = codeOnly(PAGE);
describe("the review grid asks the projection, not the raw response map", () => {
  it("labels current questionnaire wording and the missing historical snapshot before the answer grid (CLN-008)", () => {
    const notice = PAGE_CODE.indexOf("Question and answer labels below use the current questionnaire.");
    expect(notice).toBeGreaterThan(0);
    expect(notice).toBeLessThan(PAGE_CODE.indexOf("INTAKE_STEPS.map"));
    expect(PAGE_CODE).toContain("The original questionnaire wording was not saved with this intake");
    expect(PAGE_CODE).toContain("and may have been different. Stored answers are unchanged.");
  });
  it("computes a state for every question it renders", () => {
    expect(PAGE_CODE).toMatch(/reviewAnswerState\(q, responses, intake\.status, INTAKE_STEPS\)/);
  });
  it("renders the stored answer ONLY in the answered state", () => {
    expect(PAGE_CODE).toMatch(
      /state === "answered"[\s\S]{0,200}renderResponse\(/,
    );
  });
  it("never falls back to rendering the value for a non-answered state", () => {
    const grid = PAGE_CODE.slice(
      PAGE_CODE.indexOf("reviewAnswerState(q, responses, intake.status, INTAKE_STEPS)"),
      PAGE_CODE.indexOf("</dl>"),
    );
    expect(grid.length).toBeGreaterThan(0);
    expect(grid.match(/renderResponse\(/g) ?? []).toHaveLength(1);
  });
  it("uses the shared copy constants rather than inventing strings", () => {
    expect(PAGE_CODE).toMatch(/REVIEW_ANSWER_COPY\[state\]/);
    expect(PAGE_CODE).toMatch(/REVIEW_ANSWER_COPY\.unanswered/);
  });
  it("still renders a row for every question, including the new ones", () => {
    expect(PAGE_CODE).toMatch(/s\.questions\.map\(\(q\)/);
    const medical = INTAKE_STEPS.find((s) => s.id === 3)!;
    for (const key of ["diabetes_type", "thyroid_type"]) {
      expect(medical.questions.map((q) => q.key)).toContain(key);
    }
  });
});
describe("the review flags do not read the new subtype", () => {
  const FLAGS = read("lib/intake/review-flags.ts");
  it("keeps the conservative diabetes union rather than narrowing by type", () => {
    expect(codeOnly(FLAGS)).not.toContain("diabetes_type");
    expect(codeOnly(FLAGS)).not.toContain("thyroid_type");
    expect(FLAGS).toMatch(
      /"medical_conditions:diabetes":\s*\[\s*"thermolysis",\s*"galvanic",\s*"authorization",\s*"precaution",\s*\]/,
    );
  });
});
