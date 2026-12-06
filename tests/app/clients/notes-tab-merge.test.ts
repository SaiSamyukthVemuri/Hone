import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Chloe (via Sam, 6 Dec 2026): the client profile's Treatment and Notes tabs are ONE tab, "Notes". A presentation merge only: every
// section keeps its own card, editing, permissions and history, and nothing stored is read or written differently.
const PAGE = readFileSync("app/(app)/clients/[id]/page.tsx", "utf8");

describe("the Notes tab holds what Treatment held", () => {
  it("renders the clinical notes, budget, treatment plans, pinned notes and personal notes, all on Notes", () => {
    for (const marker of [
      '{activeTab === "notes" && clinicalNoteSections && (',
      '{activeTab === "notes" &&\n        budgetContext &&',
      '{activeTab === "notes" &&\n        budgetContext?.status === "unavailable" && (',
      '{activeTab === "notes" && (\n        <TreatmentPlansCard',
      '{activeTab === "notes" && pinnedNotesCard}',
      '{activeTab === "notes" && (\n        <ClientPersonalNotesEditor',
    ]) {
      expect(PAGE, marker).toContain(marker);
    }
    expect(PAGE).not.toMatch(/activeTab === "treatment"/);
  });
  it("the reads the Treatment tab ran now run for Notes, and the load check names them under notes", () => {
    expect(PAGE).toContain('const needsTreatmentPlans = activeTab === "notes";');
    expect(PAGE).toContain('const needsConsultationNotes = activeTab === "notes";');
    const notesBlock = PAGE.slice(PAGE.indexOf("    notes: {", PAGE.indexOf("requireLoadedForTab(activeTab")));
    expect(notesBlock.slice(0, 400)).toMatch(/treatmentPlans: needsTreatmentPlans/);
    expect(notesBlock.slice(0, 400)).toMatch(/consultationNotes: needsConsultationNotes/);
  });
  it("an old ?tab=treatment link (with create_plan and returnTo) lands on Notes and still opens the plan form", () => {
    expect(PAGE).toContain('if (!resolved.denied && resolved.tab === "notes" && sp.create_plan === "1") q.set("create_plan", "1");');
    expect(PAGE).toContain('if (!resolved.denied && resolved.tab === "notes" && sp.returnTo) q.set("returnTo", sp.returnTo);');
    expect(PAGE).toContain('const autoOpenCreatePlan = sp.create_plan === "1" && activeTab === "notes";');
  });
  it("product links point at Notes directly (no redirect hop)", () => {
    for (const f of [
      "app/(app)/dashboard/page.tsx",
      "app/(app)/clients/[id]/page.tsx",
      "app/(app)/clients/[id]/clinical-notes/print/page.tsx",
      "app/(app)/calendar/[id]/page.tsx",
      "components/clinical-notes-summary.tsx",
      "components/consultation-notes-card.tsx",
      "components/treatment-plans-card.tsx",
    ]) {
      expect(readFileSync(f, "utf8"), f).not.toContain("tab=treatment");
    }
  });
});
