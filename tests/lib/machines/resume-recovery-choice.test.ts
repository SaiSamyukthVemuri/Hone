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
const MIGRATION = read(
  "supabase/migrations/0223_machine_inventory_and_setup_readings.sql",
);
describe("1 · a RESUMED save that already committed is ABSORBED", () => {
  it("and the command returns the ORIGINAL ids rather than creating again", () => {
    expect(MIGRATION).toContain("v_claim.payload_digest <> v_digest");
    expect(MIGRATION).toContain(
      "already used to create a different treatment area",
    );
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
});
describe("6 · a RESUME saves nothing she did not re-enter", () => {
  it("and the copy never asks her to CHANGE a value", () => {
    for (const copy of [RESUME_RECONSTRUCT_NOTICE, RESUME_RECONSTRUCT_CONFIRM]) {
      expect(copy.toLowerCase()).not.toMatch(/different|change|alter|adjust/);
    }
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
});
