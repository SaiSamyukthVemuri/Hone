import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
const REPO = path.resolve(__dirname, "../../..");
const read = (p: string) => readFileSync(path.join(REPO, p), "utf8");
const CARD = read("components/consultation-notes-card.tsx");
const APPT = read("app/(app)/calendar/[id]/page.tsx");
const TABS = read("lib/clients/profile-tabs.ts");
const TAB_MODEL = read("components/profile-tab.ts");
describe("G1 — the appointment reaches the notes", () => {
  it("the card is mounted on the appointment page", () => {
    expect(APPT).toMatch(/import \{ ConsultationNotesCard \}/);
    expect(APPT).toMatch(/<ConsultationNotesCard/);
  });
  it("the CTA deep-links to the EXISTING consultation tab, not a new route", () => {
    expect(CARD).toMatch(
      /href = `\/clients\/\$\{clientId\}\?tab=notes`/,
    );
    expect(CARD).not.toMatch(/\/consultation\/new|\/notes\/new/);
  });
  it("source: the record CTA is the TRUE branch of the isConsultation ternary", () => {
    expect(CARD).toMatch(
      /isConsultation\s*\?\s*"appointment-record-consultation-notes"\s*:\s*"appointment-view-consultation-notes"/,
    );
    expect(CARD).toMatch(/isConsultation\s*\?\s*\n?\s*"Record consultation notes"/);
    expect(APPT).toMatch(
      /isConsultation=\{data\.service\?\.modality === "consultation"\}/,
    );
  });
  it("source: the notes card is added after ChartSessionCard, not in place of it", () => {
    expect(APPT).toMatch(/<ChartSessionCard/);
    const chartAt = APPT.indexOf("<ChartSessionCard");
    const notesAt = APPT.indexOf("<ConsultationNotesCard");
    expect(chartAt).toBeGreaterThan(-1);
    expect(notesAt).toBeGreaterThan(chartAt);
  });
  it("source: a client-less card early-returns null rather than build a link", () => {
    expect(CARD).toMatch(/if \(!clientId\) return null;/);
  });
  it("source: a non-consultation card with no notes early-returns null", () => {
    expect(CARD).toMatch(/if \(!isConsultation && !hasAnyNote\) return null;/);
  });
});
describe("G2 — pre-visit note context reuses the existing authority", () => {
  it("reads through the EXISTING summary helper, adding no new query shape", () => {
    expect(APPT).toMatch(
      /import \{ getClinicalNotesSummary \} from "@\/lib\/clinical-notes\/queries"/,
    );
  });
  it("source: each kind's block is guarded by its own presence check", () => {
    expect(CARD).toMatch(/\{consultation && \(/);
    expect(CARD).toMatch(/\{skinHair && \(/);
    expect(CARD).toMatch(/Consultation note/);
    expect(CARD).toMatch(/Skin\/hair analysis/);
  });
  it("source: the 'latest of N' qualifier sits in the TRUE branch of total > 1", () => {
    expect(CARD).toMatch(/total > 1\s*\?[\s\S]{0,40}latest of \$\{total\}/);
  });
  it("source: BOTH CTA className branches carry the 44px touch target", () => {
    const block = CARD.match(/className=\{[\s\S]*?\n\s*\}/)?.[0] ?? "";
    const branches = block.replace(/\/\/.*$/gm, "").match(/"[^"]+"/g) ?? [];
    expect(branches).toHaveLength(2);
    for (const branch of branches) {
      expect(branch).toContain("min-h-[44px]");
    }
  });
  it("does not truncate clinical text", () => {
    expect(CARD).toMatch(/whitespace-pre-wrap/);
    expect(CARD).not.toMatch(/slice\(0,|substring\(0,|line-clamp/);
  });
});
describe("G3 — the tab says what it holds, without changing its URL", () => {
  it("consultation and skin/hair notes sit under the Notes tab (Treatment merged into Notes, Chloe 6 Dec 2026)", () => {
    expect(TABS).toMatch(/label: "Notes"/);
    expect(TABS).not.toMatch(/label: "Treatment"/);
  });
  it("?tab=consultation is still a working link: it resolves to Notes", () => {
    expect(TABS).toMatch(/consultation: \{ tab: "notes" \}/);
    expect(TAB_MODEL).not.toMatch(/\| "consultation"/);
  });
});
describe("the clinical-note read stays inside the page's parallel wave (source structure)", () => {
  function parallelBlock(): string {
    const open = APPT.indexOf("const wave = Promise.all([");
    const close = APPT.indexOf("\n        ]);", open);
    return open > -1 && close > open ? APPT.slice(open, close) : "";
  }
  it("the page still has exactly one parallel wave to belong to", () => {
    expect(parallelBlock().length).toBeGreaterThan(0);
  });
  it("getClinicalNotesSummary is invoked exactly once on this page", () => {
    expect(APPT.match(/getClinicalNotesSummary\(/g) ?? []).toHaveLength(1);
  });
  it("that single invocation sits INSIDE the Promise.all array", () => {
    expect(parallelBlock()).toMatch(/getClinicalNotesSummary\(clientId\)/);
  });
  it("no standalone `await getClinicalNotesSummary(...)` remains", () => {
    expect(APPT).not.toMatch(/await\s+getClinicalNotesSummary\(/);
  });
  it("its result is consumed from the wave's destructuring, not re-fetched", () => {
    expect(APPT).toMatch(/clinicalNotesRes,/);
    expect(APPT).toMatch(/clinicalNotesSummary = clinicalNotesRes;/);
  });
});
describe("the client wave starts after the join's checks and before the payment reads", () => {
  const at = (needle: string) => {
    const i = APPT.indexOf(needle);
    expect(i, `${needle} must be present`).toBeGreaterThan(-1);
    return i;
  };
  it("starts after the join, its notFound() and its studio scope", () => {
    expect(at("const clientWave")).toBeGreaterThan(at('.eq("studio_id", studio.id)'));
    expect(at("const clientWave")).toBeGreaterThan(at("if (!data) return otherStudioRecordOrNotFound("));
  });
  it("starts before the owner-only payment and repair reads are awaited", () => {
    for (const read of ["getManualFeeChargeEligibility(", "getAppointmentPaymentStates(", "loadAppointmentRepairStateAction("]) {
      expect(at("const clientWave"), `${read} must come after the wave starts`).toBeLessThan(at(read));
    }
  });
  it("is awaited exactly once, where the wave used to run, and a rejection is never left unhandled", () => {
    expect(APPT.match(/await clientWave/g) ?? []).toHaveLength(1);
    expect(at("await clientWave")).toBeGreaterThan(at("loadAppointmentRepairStateAction("));
    expect(APPT).toMatch(/wave\.catch\(\(\) => undefined\);/);
  });
  it("only the CLIENT's id is used to start it", () => {
    const start = at("const clientWave");
    const end = at("wave.catch");
    expect(APPT.slice(start, end)).toMatch(/const clientId = data\.client\.id;/);
  });
});
describe("no second writer", () => {
  it("the card performs no write of any kind", () => {
    for (const forbidden of [
      "insertClinicalNote",
      "createAdminClient",
      "use server",
      ".insert(",
      ".update(",
      ".delete(",
      "supabase",
    ]) {
      expect(CARD, `card must not contain ${forbidden}`).not.toContain(
        forbidden,
      );
    }
  });
  it("the appointment page gained a READ, not a note writer", () => {
    expect(APPT).not.toMatch(/insertClinicalNote/);
    expect(APPT).not.toMatch(/from\("client_clinical_notes"\)/);
  });
});
