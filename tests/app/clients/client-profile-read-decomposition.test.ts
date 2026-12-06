import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { FITZ_QUESTION_KEYS, computeFitzpatrickEstimate } from "@/lib/intake/fitzpatrick";
import { ISSUED_QUESTIONNAIRE, questionnaireForRow } from "@/lib/intake/questionnaire";

const PAGE = path.resolve(__dirname, "../../../app/(app)/clients/[id]/page.tsx");
const SOURCE = readFileSync(PAGE, "utf8");
const SF = ts.createSourceFile(
  PAGE,
  SOURCE,
  ts.ScriptTarget.Latest,
   true,
  ts.ScriptKind.TSX,
);

function pageComponent(): ts.FunctionDeclaration {
  let found: ts.FunctionDeclaration | undefined;
  SF.forEachChild((n) => {
    if (ts.isFunctionDeclaration(n) && n.name?.text === "ClientCheatSheetPage") {
      found = n;
    }
  });
  if (!found) throw new Error("ClientCheatSheetPage not found");
  return found;
}

function containsAwait(node: ts.Node): boolean {
  let has = false;
  const visit = (n: ts.Node) => {
    if (ts.isAwaitExpression(n)) has = true;
    ts.forEachChild(n, visit);
  };
  visit(node);
  return has;
}

function serialWaves(): ts.Statement[] {
  return pageComponent().body!.statements.filter(containsAwait);
}

describe("independent reads run in one parallel wave", () => {
  it("collapses the page to a small number of serial waves", () => {
    const waves = serialWaves();
    expect(waves.length).toBeLessThanOrEqual(9);
  });

  it("attaches structured areas exactly once", () => {
    const calls = SOURCE.match(/attachStructuredAreas\(/g) ?? [];
    expect(
      calls.length,
      "a second attachStructuredAreas call re-reads session_block_areas rows the first already fetched",
    ).toBe(1);
  });

  it("still passes the studio id to the areas read (cross-studio defence in depth)", () => {
    expect(SOURCE).toMatch(/attachStructuredAreas\([\s\S]{0,200}?studio\.id/);
  });

  it("keeps getClientById ahead of the wave, because it gates notFound()", () => {
    const waves = serialWaves();
    const texts = waves.map((w) => w.getText(SF));
    const clientIdx = texts.findIndex((t) => t.includes("getClientById"));
    const waveIdx = texts.findIndex((t) => t.includes("Promise.all"));
    expect(clientIdx).toBeGreaterThanOrEqual(0);
    expect(waveIdx).toBeGreaterThan(clientIdx);
  });

  it("puts the mutually-independent reads in a single Promise.all", () => {
    const waves = serialWaves();
    const wave = waves.find((w) => w.getText(SF).includes("Promise.all"));
    expect(wave, "no Promise.all wave found").toBeTruthy();

    const called = new Set<string>();
    const visit = (n: ts.Node) => {
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
        called.add(n.expression.text);
      }
      ts.forEachChild(n, visit);
    };
    visit(wave as ts.Statement);

    for (const helper of [
      "getAppointmentsForClientProfile",
      "getActiveServices",
      "getLatestIntakeForClient",
      "getPortalAccessSummary",
      "getLatestSubmittedOrReviewedIntakeForClient",
      "getPinnedNotesForClient",
      "getTreatmentPlansForClient",
      "getTotalTreatmentTime",
      "getPortalMessagesForPractitionerView",
      "checkConsentTemplatesForStudio",
      "getActiveCardForStudioClient",
      "getRecentPortalAccessEvents",
    ]) {
      expect(called, `${helper} is not CALLED in the parallel wave`).toContain(helper);
    }
  });

  it("leaves no single-read await stranded outside the wave", () => {
    const allowed = [
      "params",
      "searchParams",
      "client-profile.identity",
      "getClientById",
      "Promise.all",
      "buildClinicalNoteSections",
      "getClientBudgetContext",
      "attachStructuredAreas",
    ];
    for (const w of serialWaves()) {
      const text = w.getText(SF);
      expect(
        allowed.some((a) => text.includes(a)),
        `stranded serial read: ${text.split("\n")[0]}`,
      ).toBe(true);
    }
  });
});

describe("nothing widened", () => {
  it("preserves the #610 measurement span so results stay comparable", () => {
    expect(SOURCE).toContain('startPerfSpan("client-profile.domain")');
    expect(SOURCE).toContain("domain.end()");
    const spanIdx = SOURCE.indexOf('startPerfSpan("client-profile.domain")');
    const waveIdx = SOURCE.indexOf("await Promise.all([");
    const endIdx = SOURCE.indexOf("domain.end()");
    expect(spanIdx).toBeLessThan(waveIdx);
    expect(waveIdx).toBeLessThan(endIdx);
  });

});

describe("profile Fitzpatrick questionnaire provenance", () => {
  function summaryFor(intake: Record<string, unknown> | null) {
    let initializer: ts.Expression | undefined;
    const visit = (node: ts.Node) => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) &&
          node.name.text === "selfReportedFitzpatrick") initializer = node.initializer;
      ts.forEachChild(node, visit);
    };
    visit(pageComponent());
    if (!initializer) throw new Error("Profile summary initializer missing");
    const compiled = ts.transpileModule(
      `const evaluate = (submittedIntake, questionnaireForRow, computeFitzpatrickEstimate) => (${initializer.getText(SF)});`,
      { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } },
    ).outputText;
    const evaluate = new Function(`${compiled}; return evaluate;`)() as (
      intake: Record<string, unknown> | null,
      decode: typeof questionnaireForRow,
      score: typeof computeFitzpatrickEstimate,
    ) => ReturnType<typeof computeFitzpatrickEstimate>;
    return evaluate(intake, questionnaireForRow, computeFitzpatrickEstimate);
  }
  const responses = Object.fromEntries(FITZ_QUESTION_KEYS.map(key => [key, "2"]));
  const expected = { score: 20, type: "III" };

  it("retains the pre-0246 absent-field legacy summary", () => {
    expect(summaryFor({ responses })).toEqual(expected);
  });
  it("retains an explicit NULL legacy summary", () => {
    expect(summaryFor({ responses, questionnaire_snapshot: null })).toEqual(expected);
  });
  it("retains the approved issued questionnaire summary", () => {
    expect(summaryFor({ responses, questionnaire_snapshot: ISSUED_QUESTIONNAIRE })).toEqual(expected);
  });
  it.each([undefined, {}, [], "legacy", { ...ISSUED_QUESTIONNAIRE, schema_version: 99 },
    { ...ISSUED_QUESTIONNAIRE, content_digest: "forged" }])(
    "suppresses valid-looking answers with invalid present provenance %j", snapshot => {
      expect(computeFitzpatrickEstimate(responses)).toEqual(expected);
      expect(summaryFor({ responses, questionnaire_snapshot: snapshot })).toBeNull();
    },
  );
  it("does not create a summary without an intake or complete answers", () => {
    expect(summaryFor(null)).toBeNull();
    expect(summaryFor({ responses: {}, questionnaire_snapshot: ISSUED_QUESTIONNAIRE })).toBeNull();
  });
});
