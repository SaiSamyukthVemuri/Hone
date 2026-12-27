import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { FITZ_QUESTION_KEYS, computeFitzpatrickEstimate } from "@/lib/intake/fitzpatrick";
import { ISSUED_QUESTIONNAIRE, questionnaireForRow } from "@/lib/intake/questionnaire";

// ===========================================================================
// PERF2 — Client Profile read decomposition.
//
// Production measurement (#610, 38 valid perf_route_timing lines) put
// `client-profile.domain` at p50 584ms / p75 654ms / p95 698ms — five to
// thirteen times every other measured page-domain span, while identity on this
// surface was only ~11% of measured span time. So the fix is decomposition of
// the page's reads, not identity memoisation.
//
// SCOPE: what the REAL-QUERY proof cannot show. This file is a structural
// tripwire, not release authority. Nothing here claims completeness over the
// page's reads; the suites named below are what a release rests on.
//
// tests/db/client-profile-tab-queries.db.test.ts is the authority for which
// reads happen per tab, and for the session_blocks projections: it runs the
// real page against local Supabase and asserts on the PostgREST requests that
// actually leave the process. Tab gating, read counts and data minimisation all
// moved there, and the static harness that used to model them is deleted.
//
// Two properties survive here because no request log shows them.
//
// Tab gating is NOT proved here and no longer can be. Five generations of
// source-level gate proof were defeated in turn — identifier presence, a
// resolved substring, an evaluated predicate blind to branch position, a
// binding-provenance walker, a hand-written React renderer — and that whole
// evidence class is retired rather than extended. The machinery it needed
// (flag resolution, enclosing-condition lookup, call census) is deleted from
// this file along with it.
//
// The authorities that replaced it, all of which run the real page:
//
//   * tests/db/client-profile-tab-queries.db.test.ts — which reads each tab
//     issues, off the wire, against the local stack;
//   * tests/db/client-profile-tab-behaviour.db.test.ts — what a practitioner
//     actually sees on each tab, rendered by real react-dom/server;
//   * app/(app)/clients/[id]/deferred-reads.ts — a dev/test invariant that
//     throws if a tab renders data whose read was deferred.
//
// What remains here are two properties execution genuinely cannot establish:
//
//   1. PARALLELISM — that the independent reads sit in one Promise.all rather
//      than a chain of awaits. Invocation records cannot distinguish those.
//   2. INSTRUMENTATION PLACEMENT — that the #610 span still encloses the
//      domain work, so a remeasurement stays comparable to the 584ms baseline.
// ===========================================================================

const PAGE = path.resolve(__dirname, "../../../app/(app)/clients/[id]/page.tsx");
const SOURCE = readFileSync(PAGE, "utf8");
const SF = ts.createSourceFile(
  PAGE,
  SOURCE,
  ts.ScriptTarget.Latest,
  /* setParentNodes */ true,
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
    // Defining a deferred reader does no I/O. Its invocations still count in the enclosing waves.
    if (ts.isArrowFunction(n) && ts.isVariableDeclaration(n.parent) && n.parent.initializer === n) return;
    if (ts.isAwaitExpression(n)) has = true;
    ts.forEachChild(n, visit);
  };
  visit(node);
  return has;
}

/** Top-level statements of the component that perform any awaited work. */
function serialWaves(): ts.Statement[] {
  return pageComponent().body!.statements.filter(containsAwait);
}

describe("independent reads run in one parallel wave", () => {
  it("collapses the page to a small number of serial waves", () => {
    // Was 14 await-bearing top-level statements (2 framework params + 12 data
    // waves): getClientById, then seven single reads, a ten-way Promise.all,
    // one more read, the tab-gated notes, and two session_blocks blocks.
    //
    // PERF-02A raised this ceiling from 10 to 11, and the direction is worth
    // stating because it looks backwards in a performance change. This counter
    // sees TOP-LEVEL awaits only, so the two `attachStructuredAreas` calls that
    // used to sit INSIDE the two session_blocks if/else branches were never
    // counted. PERF-02A merged them into one call, which is top-level and
    // therefore visible: +1 counted wave, -1 actual session_block_areas read,
    // and the overview tab went from four serial stages in that region to
    // three. The ceiling exists to stop the page drifting back toward 14; it is
    // not a proxy for round trips, and the DB lane
    // (tests/db/client-profile-tab-queries.db.test.ts) is what counts those.
    //
    // PERF-02C lowered it 11 -> 9, and here the counter and the round trips
    // move together. The clinical-notes summary and the two session_blocks
    // reads are mutually independent but ran as three consecutive awaits; they
    // are now one Promise.all, so the overview tail went from four serial
    // stages to two (the wave, then the attach that consumes both block
    // reads). Because the three units are IIFEs INSIDE that one statement,
    // they count as the single wave they actually are.
    //
    // Keep this ceiling equal to the measured count, never slack: a ceiling
    // with headroom stops catching the drift it exists to catch.
    const waves = serialWaves();
    // HON-109 joins clinical notes and budget to the main wave. Reserve
    // one of the remaining stages for dependent machine readings.
    expect(waves.length).toBeLessThanOrEqual(8);
    const machine = waves.filter((w) => w.getText(SF).includes("readMachineSetups"));
    expect(machine).toHaveLength(1);
    expect(machine[0]!.getText(SF)).toContain("isOverview || needsSessionsData");
    expect(SF.getText()).toContain('const needsSessionsData = activeTab === "sessions"');
    expect(machine[0]!.getText(SF)).toContain("visibleTimelineSessionIds.has(b.session_id)");
    expect(machine[0]!.getText(SF)).toContain("timelineAttachmentsTask");
    expect(waves.length - machine.length).toBeLessThanOrEqual(7);
  });

  // PERF-02A. The invariant the ceiling above cannot express, and the one this
  // slice actually establishes: the page attaches structured areas EXACTLY
  // ONCE. `recentSessions` is a strict prefix of the intelligence window and
  // getSessionBlockAreasByBlockIds de-duplicates its ids, so a second call can
  // only ever re-fetch rows the first already has.
  it("attaches structured areas exactly once", () => {
    const calls = SOURCE.match(/attachStructuredAreas\(/g) ?? [];
    expect(
      calls.length,
      "a second attachStructuredAreas call re-reads session_block_areas rows the first already fetched",
    ).toBe(1);
  });

  it("still passes the studio id to the areas read (cross-studio defence in depth)", () => {
    // RLS already scopes it; queries.ts documents this filter as the guard that
    // stops a cross-studio block id surfacing a foreign area row. Merging the
    // two calls must not quietly drop it.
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

    // Collect the helpers ACTUALLY CALLED in the wave, from the AST.
    //
    // This used to assert `waveText.toContain(helper)`, which a mutation walked
    // straight through: replacing `getActiveServices(studio.id)` with
    // `Promise.resolve([] as Awaited<ReturnType<typeof getActiveServices>>)`
    // removes the call while KEEPING the name in the type annotation, so the
    // substring assertion stayed green while the page stopped reading services.
    const called = new Set<string>();
    const visit = (n: ts.Node) => {
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
        called.add(n.expression.text);
      }
      ts.forEachChild(n, visit);
    };
    visit(wave as ts.Statement);

    for (const helper of [
      "buildClinicalNoteSections",
      "getClientBudgetContext",
      "historyReads",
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
    // Anything still serial must be either framework input, the notFound gate,
    // a tab-gated clinical read, or a session_blocks block — never a plain
    // (studio.id, client.id) read that could have joined the wave.
    const allowed = [
      "params",
      "searchParams",
      "client-profile.identity",
      "getClientById",
      "Promise.all",
      // PERF-02C removed "getClinicalNotesSummary", "recentSessions.length"
      // and "sessions.length" from this list. They named three statements that
      // no longer stand alone: the notes summary and the two session_blocks
      // reads are now IIFEs inside the second Promise.all, which this list
      // admits under "Promise.all". Re-adding any of them would re-permit the
      // serial form this ticket removed.
      // PERF-02A: the single structured-areas attach. Genuinely serial — it
      // depends on the output of BOTH session_blocks reads — and it replaced
      // two such stages rather than adding one.
      "attachStructuredAreas",
      // HON-69: machine readings for the last-treatment and intelligence
      // cards. Serial because it needs the blocks the wave returned and the
      // last treatment picked from them; it reads only machine-charted blocks
      // on the Overview and Sessions tabs.
      "readMachineSetups",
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
    // The span must still open before the first domain read and close after
    // the last, or a future remeasurement cannot be compared to the 584ms p50.
    expect(SOURCE).toContain('startPerfSpan("client-profile.domain")');
    expect(SOURCE).toContain("domain.end()");
    const spanIdx = SOURCE.indexOf('startPerfSpan("client-profile.domain")');
    const waveIdx = SOURCE.indexOf("await Promise.all([");
    const endIdx = SOURCE.indexOf("domain.end()");
    expect(spanIdx).toBeLessThan(waveIdx);
    expect(waveIdx).toBeLessThan(endIdx);
  });

});

// Evaluate only the actual pure profile-summary initializer. This is a value
// gate regression, not page rendering, tab-read, RLS or database proof; the
// existing DB suites above remain the authority for those boundaries.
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
  it.each([undefined, {}])(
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
