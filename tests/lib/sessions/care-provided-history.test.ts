import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { buildPointOfCareMemory } from "@/lib/sessions/point-of-care-memory";
import { careProvidedLabelsBySession, careProvidedLine } from "@/lib/sessions/care-provided-history";
import { EXPORT_RESOURCE_REGISTRY } from "@/lib/export/resource-registry";

const ROOT = path.resolve(__dirname, "../../..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");
const S1 = "11111111-1111-4111-8111-111111111111";
const S2 = "22222222-2222-4222-8222-222222222222";
const session = { id: S1, started_at: "2026-12-01T15:00:00Z", modality: "electrolysis" };

describe("care provided history: grouping and wording", () => {
  it("groups saved labels per session in recorded order, using the label as saved", () => {
    const map = careProvidedLabelsBySession([
      { session_id: S1, label_snapshot: "Aloe applied", recorded_at: "2026-12-01T15:10:00Z" },
      { session_id: S2, label_snapshot: "Cold compress", recorded_at: "2026-12-01T15:05:00Z" },
      { session_id: S1, label_snapshot: "Used HydraPlus post treatment", recorded_at: "2026-12-01T15:00:00Z" },
    ]);
    expect(map.get(S1)).toEqual(["Used HydraPlus post treatment", "Aloe applied"]);
    expect(map.get(S2)).toEqual(["Cold compress"]);
  });
  it("words the line as \"Care provided: ...\" and gives nothing for an empty list", () => {
    expect(careProvidedLine(["Aloe applied", "Cold compress"])).toBe("Care provided: Aloe applied, Cold compress");
    expect(careProvidedLine([])).toBeNull();
    expect(careProvidedLine(undefined)).toBeNull();
  });
});

describe("the last-visit summary shows past care read-only", () => {
  it("carries the last visit's saved care into the memory", () => {
    const memory = buildPointOfCareMemory({ session, blocks: [], careProvided: ["Aloe applied"] });
    expect(memory.careProvided).toEqual(["Aloe applied"]);
  });
  it("adds nothing when the last visit recorded no care", () => {
    expect(buildPointOfCareMemory({ session, blocks: [] }).careProvided).toBeUndefined();
    expect(buildPointOfCareMemory({ session, blocks: [], careProvided: [] }).careProvided).toBeUndefined();
  });
  it("the chart page loads the LAST visit's care, not this one's, and hands it to the memory", () => {
    const page = read("app/(app)/clients/[id]/sessions/[sessionId]/page.tsx");
    expect(page).toMatch(/loadCareProvidedLabels\(studio\.id, \[lastTreatment\.session\.id\]\)/);
    expect(page).toMatch(/careProvided: lastCare/);
  });
  it("the card renders the line read-only, with no control", () => {
    const card = read("components/last-treatment-memory-card.tsx");
    expect(card).toMatch(/data-testid="last-treatment-care-provided"/);
    expect(card).toMatch(/careProvidedLine\(memory\.careProvided\)/);
    const block = card.slice(card.indexOf("last-treatment-care-provided"), card.indexOf("last-treatment-care-provided") + 400);
    expect(block).not.toMatch(/<button|onClick|<form/);
  });
});

describe("the reader reads saved, live care only", () => {
  const src = read("lib/sessions/care-provided-history.ts");
  it("filters to the studio, the asked sessions and live rows", () => {
    expect(src).toMatch(/\.from\("session_care_actions"\)/);
    expect(src).toMatch(/\.eq\("studio_id", studioId\)/);
    expect(src).toMatch(/\.in\("session_id", chunk\)/);
    expect(src).toMatch(/\.is\("removed_at", null\)/);
  });
  it("never writes", () => {
    expect(src).not.toMatch(/\.(insert|update|upsert|delete)\(|\.rpc\(/);
  });
});

describe("the procedure print shows care provided", () => {
  const print = read("app/(app)/records/print/page.tsx");
  it("loads the printed sessions' care and prints a Care provided line", () => {
    expect(print).toMatch(/loadCareProvidedLabels\(\s*studioId,\s*records\.map\(\(r\) => r\.sessionId\)/);
    expect(print).toMatch(/label="Care provided"/);
  });
  it("says so when care could not be loaded, instead of printing nothing", () => {
    expect(print).toMatch(/Care provided could not be loaded/);
  });
});

describe("the data export carries care provided", () => {
  it("exports session_care_actions with the saved label and removal history", () => {
    const entry = EXPORT_RESOURCE_REGISTRY.session_care_actions;
    expect(entry?.kind).toBe("exported");
    if (entry?.kind !== "exported") return;
    expect(entry.file).toBe("session_care_actions.csv");
    expect(entry.csvHeaders).toEqual([
      "id", "session_id", "shortcut_id", "label_snapshot", "recorded_by_practitioner_id", "recorded_at",
      "removed_at", "removed_by_practitioner_id",
    ]);
  });
  it("declares the shortcut list and the retry ledger", () => {
    expect(EXPORT_RESOURCE_REGISTRY.studio_care_shortcuts?.kind).toBe("exported");
    expect(EXPORT_RESOURCE_REGISTRY.session_care_action_requests?.kind).toBe("excluded");
  });
});
