import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { machineDraftHasEntries } from "@/lib/machines/pending-setup";

describe("machineDraftHasEntries", () => {
  it("no report at all is no draft", () => {
    expect(machineDraftHasEntries(null)).toBe(false);
  });
  it("THE OPEN-PANEL REPORT ({ groups: [], blocking: null }) is NOT a draft", () => {
    expect(machineDraftHasEntries({ groups: [], blocking: null })).toBe(false);
  });
  it("entered values are a draft", () => {
    expect(machineDraftHasEntries({ groups: [{}], blocking: null })).toBe(true);
  });
  it("a half-finished entry (a blocking reason) is a draft", () => {
    expect(machineDraftHasEntries({ groups: [], blocking: "Enter a value for Current." })).toBe(true);
  });
});

describe("the host form's dirty flag", () => {
  const FORM = readFileSync("app/(app)/clients/[id]/sessions/[sessionId]/block-setup-form.tsx", "utf8");
  const dirty = FORM.slice(FORM.indexOf("  const dirty ="), FORM.indexOf("  // THE LEAVE PROMPT"));
  const read = (f: string) => readFileSync(f, "utf8");
  it("counts the machine draft only through machineDraftHasEntries (in its registry owner), never on mere presence", () => {
    expect(dirty).toContain("draftRegistry.view.anyDraft");
    expect(dirty).not.toMatch(/machineDraft !== null/);
    const owner = read("components/machines/machine-setting-draft.tsx");
    expect(owner).toContain("setHasEntries(machineDraftHasEntries(payload))");
    expect(owner).toMatch(/useReportDraft\(\{ draft: hasEntries, unresolved: false \}\)/);
  });
  it("an EXPLICIT machine pick still counts (identityDirty is registered)", () => {
    expect(FORM).toMatch(/useReportDraft\(\{ draft: identityDirty, unresolved: false \}, draftRegistry\.api\)/);
  });
  it("an existing area's reading draft counts (the reading entry registers hasDraft)", () => {
    expect(read("components/machines/machine-reading-entry.tsx")).toMatch(/useReportDraft\(\{ draft: hasDraft, unresolved: transportHold \}\)/);
    expect(FORM).not.toMatch(/\brevisionDraft\b/);
  });
  it("the dirty baseline is rebased through the same cleared() transform on the automatic kind switch", () => {
    expect(FORM).toMatch(/initialDraftJson\.current\s*=\s*JSON\.stringify\(cleared\(JSON\.parse\(initialDraftJson\.current\) as Draft\)\)/);
    expect(FORM).toMatch(/setDraftRef\.current\(\(d\) => \{[^]*?return cleared\(d\);/);
  });
});

describe("switching to a native machine parks the legacy entries and returning restores them", () => {
  const FORM = readFileSync("app/(app)/clients/[id]/sessions/[sessionId]/block-setup-form.tsx", "utf8");
  it("parks before clearing, restores on any non-native kind (legacy xCell or no machine), and Blend/Galvanic select (never toggle off) while MultiPlex is chosen; Thermolysis stays the pressed mode under it", () => {
    expect(FORM).toMatch(/parkedLegacyRef\.current = \{[^}]*mode: d\.mode[^}]*machineFrequency: d\.machineFrequency/);
    expect(FORM).toMatch(/kind !== "native" && parkedLegacyRef\.current/);
    expect(FORM).toMatch(/const selected = multiplexSelected \? m\.value === "thermo" : draft\.mode === m\.value;/);
    expect(FORM).toMatch(/if \(!\(multiplexSelected && m\.value === "thermo"\)\) \{/);
  });
});
