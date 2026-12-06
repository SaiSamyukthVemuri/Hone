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
const MIGRATION = read(
  "supabase/migrations/0223_machine_inventory_and_setup_readings.sql",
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

  it("and the command returns the ORIGINAL ids rather than creating again", () => {
    expect(MIGRATION).toContain("v_claim.payload_digest <> v_digest");
    expect(MIGRATION).toContain(
      "already used to create a different treatment area",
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

describe("3 · a RESUMED save whose reconstruction DIFFERS is refused, and says so", () => {
  it("the command refuses a reused key with a different payload", () => {
    expect(MIGRATION).toContain(
      "already used to create a different treatment area",
    );
    expect(MIGRATION).toContain("errcode = 'unique_violation'");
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

  it("SAVE STAYS HELD on a resume with only a machine group re-entered", () => {
    expect(FORM).toMatch(
      /const resumedUnconfirmed =\s*\n\s*resumeUnsettled && resumeChoice === "resume" && !resumedReconstructed;/,
    );
    const disabled = FORM.slice(
      FORM.indexOf("onClick={submit}"),
      FORM.indexOf('data-testid="save-treatment-area"'),
    );
    expect(
      disabled,
      "the whole-draft hold is not in the save button's disabled list",
    ).toContain("resumedUnconfirmed");
    expect(disabled).toContain("resumedNeedsSettings");
  });

  it("she is TOLD what was lost, not just blocked", () => {
    expect(FORM).toMatch(/RESUME_RECONSTRUCT_NOTICE/);
    expect(FORM).toMatch(/data-testid="initial-save-resume-reconstruct"/);
    expect(FORM).toMatch(/data-testid="initial-save-resume-reconstructed"/);
    expect(RESUME_RECONSTRUCT_NOTICE).toContain("not just the machine settings");
    expect(RESUME_RECONSTRUCT_NOTICE).toContain("Only what is on screen");
  });

  it("and the copy never asks her to CHANGE a value", () => {
    for (const copy of [RESUME_RECONSTRUCT_NOTICE, RESUME_RECONSTRUCT_CONFIRM]) {
      expect(copy.toLowerCase()).not.toMatch(/different|change|alter|adjust/);
    }
  });

  it("CONTROL: an ordinary create is NOT held by any of this", () => {
    expect(FORM).toMatch(/resumeUnsettled && resumeChoice === "resume" &&/);
    const unconfirmed = FORM.slice(
      FORM.indexOf("const resumedUnconfirmed ="),
      FORM.indexOf(";", FORM.indexOf("const resumedUnconfirmed =")),
    );
    expect(
      unconfirmed,
      "the hold is not scoped to a chosen RESUME, so it blocks ordinary saves",
    ).toContain('resumeChoice === "resume"');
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
    expect(FORM).toMatch(/function runSave\(\): Promise<SaveOutcome> \{\s*if \(saveBlocked\) return Promise\.resolve\(\{ status: "held"[^\n]*\n(?:[^\n]*\n)*?\s*setError\(null\);/);
    expect(FORM).toMatch(/function submit\(\) \{\s*startTransition\(async \(\) => \{\s*await runSave\(\);/);
  });

  it("the Save button lists the same flags, and Try again is withheld by the predicate", () => {
    const btn = FORM.slice(FORM.indexOf('data-testid="save-treatment-area"') - 3000, FORM.indexOf('data-testid="save-treatment-area"'));
    for (const g of ["pending", 'resume.state === "checking"', 'resume.state === "saved"', "resumeChoicePending", "resumedNeedsSettings", "resumedUnconfirmed", "revisionUnresolved", "identityWritePending"]) {
      expect(btn, `button: ${g}`).toContain(g);
    }
    expect(FORM).toContain("onRetry={saveBlocked ? undefined : () => submit()}");
  });

  it("the keyed create path is unchanged: the attached setup is still computed once per attempt", () => {
    expect(FORM).toContain("const attachedSetup = machineSetupForSave();");
  });
});
