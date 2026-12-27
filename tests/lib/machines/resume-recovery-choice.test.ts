import { readFileSync } from "node:fs";
import nodePath from "node:path";
import { describe, expect, it } from "vitest";
import {
  RESUME_CHOICE_NEW,
  RESUME_CHOICE_PROMPT,
  RESUME_CHOICE_RESUME,
  RESUME_RECONSTRUCT_CONFIRM,
  RESUME_RECONSTRUCT_NOTICE,
} from "@/lib/machines/pending-setup";
const read = (rel: string) =>
  readFileSync(nodePath.resolve(__dirname, "../../..", rel), "utf8");
const FORM = read(
  "app/(app)/clients/[id]/sessions/[sessionId]/block-setup-form.tsx",
);
const ACTIONS = read(
  "app/(app)/clients/[id]/sessions/[sessionId]/block-actions.ts",
);
describe("1 · a RESUMED save that already committed is ABSORBED", () => {
  it("re-uses the RETAINED key rather than minting a fresh one", () => {
    expect(FORM).toMatch(
      /const chooseResume = \(\) => \{\s*\n\s*setResumeChoice\("resume"\);\s*\n\s*adoptResumedKey\(\);/,
    );
    expect(FORM).toMatch(
      /const adoptResumedKey = \(\) => \{\s*\n\s*if \(resumedSaveKey !== null\) setPendingSaveKey\(resumedSaveKey\);/,
    );
    expect(FORM).toMatch(
      /const key = pendingSaveKey \?\? crypto\.randomUUID\(\)/,
    );
  });
});
describe("2 · a RESUMED save that never committed creates ONCE", () => {
  it("goes through the claiming command, because it carries settings", () => {
    expect(ACTIONS).toMatch(
      /const withSetup\s*=\s*\n?\s*input\.initialSetup != null && input\.initialSetup\.groups\.length > 0;/,
    );
  });
  it("and a SETTINGS-FREE resume cannot reach the action at all", () => {
    expect(ACTIONS, "the claim-only arm is back").not.toMatch(
      /const withClaim/,
    );
    expect(
      FORM,
      "the keyed settings-free save is back",
    ).not.toMatch(/groups: \[\],/);
    expect(FORM).toMatch(
      /const resumedNeedsSettings =\s*\n?\s*resumeUnsettled && resumeChoice === "resume" && !hasSettingsToSend;/,
    );
    expect(FORM).toMatch(/resumedNeedsSettings \|\|/);
    expect(FORM).toMatch(/resumedUnconfirmed/);
  });
});
describe("4 · START NEW creates a SECOND, identical area", () => {
  it("releases the key, so nothing can absorb the new save", () => {
    expect(FORM).toMatch(
      /const chooseStartNew = \(\) => \{\s*\n\s*setResumeChoice\("new"\);\s*\n\s*setPendingSaveKey\(null\);/,
    );
  });
  it("and NOTHING asks her to change a clinical value to get it", () => {
    for (const copy of [
      RESUME_CHOICE_PROMPT,
      RESUME_CHOICE_RESUME,
      RESUME_CHOICE_NEW,
    ]) {
      expect(copy.toLowerCase()).not.toMatch(/different|change|alter|adjust/);
    }
    expect(RESUME_CHOICE_PROMPT).toContain("may still be finishing");
    expect(RESUME_CHOICE_PROMPT.toLowerCase()).not.toMatch(/failed|succeeded/);
  });
  it("and the choice is OFFERED, not inferred", () => {
    expect(FORM).toMatch(/data-testid="initial-save-resume-choice-new"/);
    expect(FORM).toMatch(/onClick=\{chooseStartNew\}/);
    expect(FORM).toMatch(/resumeChoicePending \|\|/);
  });
});
describe("6 · a RESUME saves nothing she did not re-enter", () => {
  it("and the copy never asks her to CHANGE a value", () => {
    for (const copy of [RESUME_RECONSTRUCT_NOTICE, RESUME_RECONSTRUCT_CONFIRM]) {
      expect(copy.toLowerCase()).not.toMatch(/different|change|alter|adjust/);
    }
  });
});
describe("7 · START NEW ends the resumed operation's claim on the key", () => {
  it("ownership stops, not just the key value", () => {
    expect(FORM).toMatch(/resumeChoice !== "new";/);
  });
  it("CONTROL: ownership still holds while the answer is unsettled and unchosen", () => {
    expect(FORM).toMatch(
      /const resumeOwnsKey =\s*\n\s*resume\.state !== "idle" &&\s*\n\s*resume\.state !== "saved" &&/,
    );
  });
});
describe("5 · a SETTLED close clears only its own key", () => {
  it("clears its owned key on settled close and retains keys while unsettled or editing", () => {
    const close =
      /if \(([^)]*)\) \{\s*clearAreaOperationParamIfOwned\(([^;]+)\);\s*\}\s*onCancel\(\);/.exec(
        FORM,
      );
    expect(close, "the form's exit path was not found").toBeTruthy();
    expect(close![1]).toContain("!isEdit");
    expect(close![1]).toContain("!resumeOwnsKey");
    expect(close![2]).toBe('resume.state === "saved" ? resumedSaveKey : pendingSaveKey');
    expect(close![0]).toContain("onCancel()");
    expect(close![0]).not.toContain("syncAreaOperationParam(null)");
  });
  it("and the ownership rule is defined ONCE, with both paths deferring to it", () => {
    expect(FORM).toMatch(
      /const resumeOwnsKey =\s*\n\s*resume\.state !== "idle" &&\s*\n\s*resume\.state !== "saved" &&/,
    );
    expect(FORM).toMatch(/resumeChoice !== "new";/);
    const uses = FORM.match(/resumeOwnsKey/g) ?? [];
    expect(
      uses.length,
      "a path stopped deferring to the single ownership rule",
    ).toBeGreaterThanOrEqual(3);
  });
});
describe("submit() enforces the recovery gates for every caller", () => {
  const gates = FORM.slice(FORM.indexOf("const saveBlocked ="), FORM.indexOf("function runSave()"));
  it("one named predicate holds every gate the Save button had", () => {
    for (const g of [
      "pending",
      'resume.state === "checking"',
      'resume.state === "saved"',
      "resumeChoicePending",
      "resumedNeedsSettings",
      "resumedUnconfirmed",
      "revisionUnresolved",
      "identityWritePending",
    ]) {
      expect(gates, g).toContain(g);
    }
  });
  it("submit() returns before anything else when the predicate holds, so no create (and no unkeyed create) can start", () => {
    expect(FORM).toMatch(/function runSaveFor\(draft: Draft, labelOnlyIdle: boolean\): Promise<SaveOutcome> \{\s*if \(saveBlocked\) return Promise\.resolve\(\{ status: "held"[^\n]*\n(?:[^\n]*\n)*?\s*setError\(null\);/);
    expect(FORM).toMatch(/function submit\(\) \{\s*startTransition\(async \(\) => \{\s*await runSave\(\);/);
  });
});
