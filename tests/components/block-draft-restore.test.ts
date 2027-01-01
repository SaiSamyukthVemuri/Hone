// @vitest-environment jsdom
import { act, createElement as h, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/clients/c1/sessions/s1",
}));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions", async (orig) => Object.fromEntries(Object.keys(await orig<Record<string, unknown>>()).map((k) => [k, k === "loadMachineSetupContext" ? vi.fn(() => new Promise(() => undefined)) : vi.fn(async () => ({ ok: true }))])));
const blockActions = vi.hoisted(() => ({
  updateTreatmentAreaWithEntryAction: vi.fn(),
  createTreatmentAreaWithEntryAction: vi.fn(),
  removeSessionAreaAction: vi.fn(),
}));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/block-actions", () => blockActions);
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/actions", async (orig) => Object.fromEntries(Object.keys(await orig<Record<string, unknown>>()).map((k) => [k, vi.fn(async () => ({ ok: true }))])));
import { ChartingViewContext } from "@/components/charting-view-context";
import { ChartingVisitSaveProvider, useVisitSave, type SectionResult } from "@/components/charting-visit-save";
import { EndIdentityForm } from "@/components/end-identity-form";
import { BlockDraftScope } from "@/components/block-draft-scope";
import { keptDraftLines } from "@/components/kept-block-draft";
import { ChartLeaveGuard } from "@/components/charting-leave-guard";
import { savedAreaOf } from "@/app/(app)/clients/[id]/sessions/[sessionId]/block-setup-form";
import { SessionBlocksView } from "@/app/(app)/clients/[id]/sessions/[sessionId]/session-blocks-view";
import { endBlockDrafts, enterBlockDraftScope } from "@/lib/sessions/block-draft-scope";
import { editDraftBase, writeBlockDraft, type StoredBlockDraft } from "@/lib/sessions/block-draft-store";
import { EMPTY_BLOCK_DRAFT } from "@/lib/sessions/block-draft";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView = vi.fn();

const TEXT = "Synthetic: coarse regrowth, start lower";
const FIRST = "prac-a:studio-1";
const SECOND = "prac-b:studio-1";
const block = (over: Record<string, unknown> = {}) => ({
  id: "b1", studio_id: "studio-1", session_id: "s1", sort_order: 1, mode: null, apilus_modality: null, energy_level: null,
  minutes_performed: null, machine_frequency: null, primary_area: "Upper lip", side: "center", custom_area_detail: null,
  probe_key: null, probe_lot_number: null, probe_lot_confirmed: false, block_notes: null, machine_profile_id: null,
  studio_machine_id: null, machine_mode_key: null, updated_at: "2026-11-06T10:00:00.000Z", deleted_at: null,
  structured_areas: [], electrolysis_entries: [], ...over,
});

let root: Root | null = null;
let host: HTMLElement;
let visit: ReturnType<typeof useVisitSave> = null;
function Probe() {
  visit = useVisitSave();
  return null;
}
async function open(view: "new" | "current", o: { scope?: string; blocks?: unknown[]; extra?: ReactNode } = {}) {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await renderView(view, o);
}
async function renderView(view: "new" | "current", o: { scope?: string; blocks?: unknown[]; extra?: ReactNode } = {}) {
  await act(async () => root!.render(
    h(ChartingViewContext.Provider, { value: { view, setView: vi.fn(), notice: null } },
      h(ChartingVisitSaveProvider, null, h(Probe), o.extra,
        h(SessionBlocksView as never, { sessionId: "s1", clientId: "c1", blocks: o.blocks ?? [], orphanEntries: [], draftScope: o.scope ?? FIRST } as never))),
  ));
}
async function leave() {
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
}
const q = <T extends HTMLElement>(id: string) => host.querySelector<T>(`[data-testid="${id}"]`);
const press = (el: HTMLElement | null) => act(async () => el!.click());
const confirmYes = () => press(q("confirm-dialog-confirm"));
// Constraint: Discard takes a press only after its words stood for 700 ms.
const confirmCancel = async () => {
  await press(q("cancel-treatment-area"));
  await act(async () => { await new Promise((done) => setTimeout(done, 750)); });
  await confirmYes();
};
async function type(text: string) {
  const el = q<HTMLTextAreaElement>("additional-notes")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, text);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const openNew = async () => {
  if (!q("additional-notes")) await press(q("add-settings-block-cta"));
};
const kept = () => Object.keys(sessionStorage).filter((k) => k.startsWith("hone:block-draft:"));
const saves = () => blockActions.updateTreatmentAreaWithEntryAction.mock.calls.length + blockActions.createTreatmentAreaWithEntryAction.mock.calls.length;

beforeEach(() => {
  sessionStorage.clear();
  blockActions.updateTreatmentAreaWithEntryAction.mockReset().mockResolvedValue({ ok: true });
  blockActions.createTreatmentAreaWithEntryAction.mockReset().mockResolvedValue({ ok: true });
});
afterEach(leave);

describe.each(["new", "current"] as const)("unsaved settings-block text in the %s view (HON-263)", (view) => {
  const literal = "No pus, redness, slight swelling";
  const findings = ["Redness (erythema)", "Slight swelling (edema)"];
  const withNote = (comments = literal) => block({
    electrolysis_entries: [{
      id: "e1", session_id: "s1", block_id: "b1", deleted_at: null,
      created_at: block().updated_at, comments, observation_chips: [],
    }],
  });
  const oldDraft = (comments: string, observationChips: string[]) => {
    enterBlockDraftScope(FIRST);
    const key = { scope: FIRST, clientId: "c1", sessionId: "s1", blockId: "b1" };
    expect(writeBlockDraft(key, {
      base: [block().updated_at], savedAt: "2026-11-06T10:01:00.000Z", machineKind: "none",
      fields: {
        ...EMPTY_BLOCK_DRAFT,
        primaryArea: "Upper lip", areas: [{ area: "Upper lip", laterality: "midline" }],
        minutes: "15", comments, observationChips,
      },
    })).toBe(true);
  };

  const pass = (id: string, comments: string, hairs: number) => ({
    id, session_id: "s1", block_id: "b1", deleted_at: null, created_at: block().updated_at,
    comments, hairs_treated: hairs, observation_chips: ["Fine hair"],
  });

  it.each([
    ["replaced", true, true],
    ["removed", true, false],
    ["added", false, true],
  ] as const)("keeps an interrupted edit for copying when the first pass was %s at the same area version", async (_case, hadPass, hasPass) => {
    const initial = block({ electrolysis_entries: hadPass ? [pass("a", "Original", 14)] : [] });
    await open(view, { blocks: [initial] });
    await press(q("edit-area-b1"));
    await type(TEXT);
    await leave();

    const latest = block({ electrolysis_entries: hasPass ? [pass("b", "Replacement", 4)] : [] });
    await open(view, { blocks: [latest] });
    expect(q("kept-block-draft")!.dataset.restorable).toBe("false");
    expect(q("kept-block-draft-restore")).toBeNull();
    expect(q("kept-block-draft-text")!.textContent).toContain(TEXT);
    expect(q<HTMLTextAreaElement>("additional-notes")!.value).toBe(hasPass ? "Replacement" : "");
    await press(q("save-treatment-area"));
    expect(saves()).toBe(0);
    expect(kept()).toHaveLength(1);
    await leave();
    await open(view, { blocks: [latest] });
    expect(q("kept-block-draft-restore")).toBeNull();
    expect(q("kept-block-draft-text")!.textContent).toContain(TEXT);
    expect(saves()).toBe(0);
  });

  it.each([true, false])("cannot reapply findings from an older edit after a pass disappears, with successor %s", async (hasPass) => {
    oldDraft("No pus", findings);
    const latest = block({ electrolysis_entries: hasPass ? [pass("b", "Plain replacement", 4)] : [] });
    await open(view, { blocks: [latest] });
    expect(q("kept-block-draft-restore")).toBeNull();
    expect(q("kept-block-draft-text")!.textContent).toContain("Unconfirmed observations");
    expect(q<HTMLTextAreaElement>("additional-notes")!.value).toBe(hasPass ? "Plain replacement" : "");
    await press(q("save-treatment-area"));
    expect(saves()).toBe(0);
    await press(q("kept-block-draft-discard"));
    await confirmYes();
    await press(q("save-treatment-area"));
    expect(saves()).toBe(1);
    expect(blockActions.updateTreatmentAreaWithEntryAction.mock.calls[0][0]).toMatchObject({
      firstEntryId: hasPass ? "b" : null,
      readings: { observationChips: hasPass ? ["Fine hair"] : [] },
    });
  });

  it("refuses an offered edit if the first pass changes before restoration", async () => {
    const initial = block({ electrolysis_entries: [pass("a", "Original", 14)] });
    const updated = block({ electrolysis_entries: [pass("b", "Replacement", 4)] });
    await open(view, { blocks: [initial] });
    await press(q("edit-area-b1"));
    await type(TEXT);
    await leave();
    await open(view, { blocks: [initial] });
    expect(q("kept-block-draft-restore")).not.toBeNull();
    await renderView(view, { blocks: [updated] });
    expect(q("kept-block-draft-restore")).toBeNull();
    expect(q("kept-block-draft-text")!.textContent).toContain(TEXT);
    await press(q("save-treatment-area"));
    expect(saves()).toBe(0);
  });

  it("refuses a restored edit when the pass changes before Save", async () => {
    const initial = block({ electrolysis_entries: [pass("a", "Original", 14)] });
    const updated = block({ electrolysis_entries: [pass("b", "Replacement", 4)] });
    await open(view, { blocks: [initial] });
    await press(q("edit-area-b1"));
    await type(TEXT);
    await leave();
    await open(view, { blocks: [initial] });
    await press(q("kept-block-draft-restore"));
    await renderView(view, { blocks: [updated] });
    await press(q("save-treatment-area"));
    expect(saves()).toBe(0);
    expect(kept()).toHaveLength(1);
    expect(q<HTMLTextAreaElement>("additional-notes")!.value).toBe(TEXT);
  });

  it("keeps the original pass identity if a refresh replaced it while typing", async () => {
    const initial = block({ electrolysis_entries: [pass("a", "Original", 14)] });
    const latest = block({ electrolysis_entries: [pass("b", "Replacement", 4)] });
    await open(view, { blocks: [initial] });
    await press(q("edit-area-b1"));
    await type(TEXT);
    await renderView(view, { blocks: [latest] });
    await type(TEXT + " after refresh");
    await leave();
    await open(view, { blocks: [latest] });
    expect(q("kept-block-draft-restore")).toBeNull();
    expect(q("kept-block-draft-text")!.textContent).toContain(TEXT + " after refresh");
    await press(q("save-treatment-area"));
    expect(saves()).toBe(0);
  });

  it("keeps a pre-update draft that split a note into findings for review only", async () => {
    oldDraft("No pus", findings);
    await open(view, { blocks: [withNote()] });
    expect(q("kept-block-draft")!.dataset.restorable).toBe("false");
    expect(q("kept-block-draft-restore")).toBeNull();
    expect(q("kept-block-draft")!.textContent).toContain("older draft");
    const copy = q("kept-block-draft-text")!.textContent;
    for (const text of ["15", "No pus", "Unconfirmed observations", ...findings]) expect(copy).toContain(text);
    expect(q<HTMLTextAreaElement>("additional-notes")!.value).toBe(literal);
    await press(q("save-treatment-area"));
    expect(saves()).toBe(0);
    expect(kept()).toHaveLength(1);
    await press(q("kept-block-draft-discard"));
    await confirmYes();
    await press(q("save-treatment-area"));
    expect(blockActions.updateTreatmentAreaWithEntryAction).toHaveBeenCalledTimes(1);
    expect(blockActions.updateTreatmentAreaWithEntryAction.mock.calls[0][0]).toMatchObject({
      readings: { comments: literal, observationChips: [] },
    });
  });

  it("keeps unsaved wording and removals available even if an old draft contains no findings", async () => {
    oldDraft("New wording", []);
    await open(view, { blocks: [withNote()] });
    expect(q("kept-block-draft-restore")).toBeNull();
    expect(q("kept-block-draft-text")!.textContent).toContain("New wording");
    expect(q<HTMLTextAreaElement>("additional-notes")!.value).toBe(literal);
    await leave();
    await open(view, { blocks: [withNote()] });
    expect(q("kept-block-draft-restore")).toBeNull();
    expect(q("kept-block-draft-text")!.textContent).toContain("New wording");
    expect(kept()).toHaveLength(1);
    expect(saves()).toBe(0);
  });

  it("keeps an unbound older edit for copying even when the current note is plain", async () => {
    oldDraft("Practitioner edit", ["Fine hair"]);
    await open(view, { blocks: [withNote("Plain note")] });
    expect(q("kept-block-draft-restore")).toBeNull();
    expect(q("kept-block-draft-text")!.textContent).toContain("Practitioner edit");
    expect(q("kept-block-draft-text")!.textContent).toContain("Fine hair");
    await press(q("save-treatment-area"));
    expect(saves()).toBe(0);
    expect(kept()).toHaveLength(1);
  });

  it("restores an edit bound to the same pass when the saved note is plain", async () => {
    await open(view, { blocks: [withNote("Plain note")] });
    await press(q("edit-area-b1"));
    await type("Practitioner edit");
    await press(q("obs-chip-Fine hair"));
    await leave();
    await open(view, { blocks: [withNote("Plain note")] });
    await press(q("kept-block-draft-restore"));
    expect(q<HTMLTextAreaElement>("additional-notes")!.value).toBe("Practitioner edit");
    expect(saves()).toBe(0);
    await press(q("save-treatment-area"));
    expect(blockActions.updateTreatmentAreaWithEntryAction.mock.calls[0][0]).toMatchObject({
      readings: { comments: "Practitioner edit", observationChips: ["Fine hair"] },
    });
  });

  it("restores a current draft even when the saved note used to be split into findings", async () => {
    const blocks = [withNote()];
    await open(view, { blocks });
    await press(q("edit-area-b1"));
    await type("Practitioner edit");
    await press(q("obs-chip-Fine hair"));
    await leave();
    await open(view, { blocks });
    await press(q("kept-block-draft-restore"));
    expect(q<HTMLTextAreaElement>("additional-notes")!.value).toBe("Practitioner edit");
    expect(saves()).toBe(0);
    await press(q("save-treatment-area"));
    expect(blockActions.updateTreatmentAreaWithEntryAction.mock.calls[0][0]).toMatchObject({
      readings: { comments: "Practitioner edit", observationChips: ["Fine hair"] },
    });
  });

  it("a new area's text is offered on return, restored on request and never saved by the restore", async () => {
    await open(view);
    await openNew();
    await type(TEXT);
    await leave();
    await open(view);
    expect(q("kept-block-draft")!.dataset.restorable).toBe("true");
    expect(q<HTMLTextAreaElement>("additional-notes")!.value).toBe("");
    await press(q("kept-block-draft-restore"));
    expect(q<HTMLTextAreaElement>("additional-notes")!.value).toBe(TEXT);
    expect(q("kept-block-draft")).toBeNull();
    expect(q("kept-block-draft-restored")!.textContent).toMatch(/not saved yet/);
    expect(saves()).toBe(0);
    expect(kept()).toHaveLength(1);
  });

  it("a saved area opens again with its own offer, and Save after the restore sends the text once", async () => {
    await open(view, { blocks: [block()] });
    await press(q("edit-area-b1"));
    await type(TEXT);
    await leave();
    await open(view, { blocks: [block()] });
    expect(q("area-section-b1")!.dataset.editing).toBe("true");
    await press(q("kept-block-draft-restore"));
    expect(saves()).toBe(0);
    await press(q("save-treatment-area"));
    expect(blockActions.updateTreatmentAreaWithEntryAction).toHaveBeenCalledTimes(1);
    expect(blockActions.updateTreatmentAreaWithEntryAction.mock.calls[0][0]).toMatchObject({ blockId: "b1", readings: { comments: TEXT } });
    expect(kept()).toHaveLength(0);
  });

  it("still lets the practitioner restore a literal new area explicitly when no area appeared", async () => {
    const draft = {
      base: [], noteFormat: "literal" as const, savedAt: "2026-11-06T09:01:00.000Z",
      machineKind: "none" as const, fields: { ...EMPTY_BLOCK_DRAFT, comments: "A,B" },
    };
    enterBlockDraftScope(FIRST);
    expect(writeBlockDraft({ scope: FIRST, clientId: "c1", sessionId: "s1", blockId: null }, draft)).toBe(true);
    await open(view);
    expect(q("kept-block-draft")!.dataset.restorable).toBe("true");
    expect(q<HTMLTextAreaElement>("additional-notes")!.value).toBe("");
    await press(q("kept-block-draft-restore"));
    expect(q<HTMLTextAreaElement>("additional-notes")!.value).toBe("A,B");
    expect(saves()).toBe(0);
  });

  for (const edit of [true, false]) {
    it.each([
      ["A,B", "A, B", []],
      [" 1 ", "1", []],
      ["Coarse hair, note", "note", ["Coarse hair"]],
    ] as const)(`retains a literal ${edit ? "edit" : "new area"} when the chart displays %s differently`, async (saved, typed, chips) => {
      const row = block({
        electrolysis_entries: [{
          id: "e1", session_id: "s1", block_id: "b1", deleted_at: null,
          created_at: block().updated_at, comments: saved, observation_chips: [],
        }],
      });
      const { fields } = savedAreaOf(row as unknown as Parameters<typeof savedAreaOf>[0]);
      const draft = {
        base: edit ? ["block:2026-11-06T09:00:00.000Z", "pass:e1"] : [],
        noteFormat: "literal" as const, savedAt: "2026-11-06T09:01:00.000Z", machineKind: "none" as const,
        fields: { ...fields, comments: typed, observationChips: [...chips] },
      };
      enterBlockDraftScope(FIRST);
      const key = { scope: FIRST, clientId: "c1", sessionId: "s1", blockId: edit ? "b1" : null };
      expect(writeBlockDraft(key, draft)).toBe(true);
      const stored = sessionStorage.getItem(kept()[0]);
      expect(stored).not.toBeNull();

      // The page checks a kept draft before the practitioner opens the form.
      await open(view, { blocks: [row] });
      expect(kept()).toHaveLength(1);
      expect(sessionStorage.getItem(kept()[0])).toBe(stored);
      expect(q("kept-block-draft")!.dataset.restorable).toBe("false");
      expect(q("kept-block-draft-text")!.textContent).toContain(typed);
      expect(q("kept-block-draft-restore")).toBeNull();
      expect(saves()).toBe(0);
    });
  }

  it.each([
    ["001", "1"],
    ["  First line\nSecond line  ", "First line\nSecond line"],
  ])("keeps the unsaved note %j for review when the newer note is %j", async (typed, saved) => {
    await open(view, { blocks: [withNote("Earlier note")] });
    await press(q("edit-area-b1"));
    await type(typed);
    await leave();
    await open(view, { blocks: [{ ...withNote(saved), updated_at: "2026-11-06T11:30:00.000Z" }] });
    expect(kept()).toHaveLength(1);
    expect(q("kept-block-draft")!.dataset.restorable).toBe("false");
    expect(q("kept-block-draft-restore")).toBeNull();
    expect(q("kept-block-draft-text")!.textContent).toContain(typed);
    expect(q<HTMLTextAreaElement>("additional-notes")!.value).toBe(saved);
    expect(saves()).toBe(0);
  });

  it("refuses to restore over an area that changed since, but still shows the text to copy", async () => {
    await open(view, { blocks: [block()] });
    await press(q("edit-area-b1"));
    await type(TEXT);
    await leave();
    await open(view, { blocks: [block({ updated_at: "2026-11-06T11:30:00.000Z" })] });
    expect(q("kept-block-draft")!.dataset.restorable).toBe("false");
    expect(q("kept-block-draft-restore")).toBeNull();
    expect(q("kept-block-draft-text")!.textContent).toContain(TEXT);
    expect(q<HTMLTextAreaElement>("additional-notes")!.value).toBe("");
    await press(q("kept-block-draft-discard"));
    await confirmYes();
    expect(q("kept-block-draft")).toBeNull();
    expect(kept()).toHaveLength(0);
  });

  it("refuses to restore a new area once another area was saved after it", async () => {
    await open(view);
    await openNew();
    await type(TEXT);
    await leave();
    await open(view, { blocks: [block()] });
    expect(q("kept-block-draft")!.dataset.restorable).toBe("false");
    expect(q("kept-block-draft-text")!.textContent).toContain(TEXT);
  });
});

describe("the values shown to copy", () => {
  const lines = (over: Partial<typeof EMPTY_BLOCK_DRAFT>) =>
    Object.fromEntries(keptDraftLines({ ...EMPTY_BLOCK_DRAFT, ...over }).map((l) => [l.label, l.value]));

  it.each(["thermo", "blend"])("lists the pulse settings and machine frequency typed in %s", (mode) => {
    expect(lines({ mode, pulseCount: "3", pulseDelay: "0.7", machineFrequency: "27.12 MHz" })).toMatchObject({
      "Thermolysis pulse count": "3", "Pulse delay (s)": "0.7", "Machine frequency": "27.12 MHz",
    });
  });

  it("leaves out a delay the form was not showing, and pulses in a mode that has none", () => {
    expect(lines({ mode: "thermo" })).toMatchObject({ "Thermolysis pulse count": "1" });
    expect(lines({ mode: "thermo" })).not.toHaveProperty("Pulse delay (s)");
    expect(lines({ mode: "galv" })).not.toHaveProperty("Thermolysis pulse count");
    expect(lines({})).toEqual({});
  });
});

describe("what ends a kept draft", () => {
  const typeNewAndLeave = async () => {
    await open("new");
    await type(TEXT);
    await leave();
    expect(kept()).toHaveLength(1);
  };

  it("Discard asks first, then deletes it", async () => {
    await typeNewAndLeave();
    await open("new");
    await press(q("kept-block-draft-discard"));
    expect(kept()).toHaveLength(1);
    await confirmYes();
    expect(kept()).toHaveLength(0);
    await leave();
    await open("new");
    expect(q("kept-block-draft")).toBeNull();
  });

  it("a confirmed create deletes it; a refused one keeps it", async () => {
    blockActions.createTreatmentAreaWithEntryAction.mockResolvedValueOnce({ ok: false, error: "Refused." });
    await open("new");
    await type(TEXT);
    await press(q("save-treatment-area"));
    expect(kept()).toHaveLength(1);
    await press(q("save-treatment-area"));
    expect(kept()).toHaveLength(0);
  });

  it.each(["new", "current"] as const)("keeps an unsubmitted new area for copying when a second tab saves identical text in the %s view", async (view) => {
    await open(view);
    await openNew();
    await type("1");
    await leave();
    const [key] = kept();
    const before = sessionStorage.getItem(key);
    expect(before).toContain('"comments":"1"');
    const other = block({
      primary_area: null, side: null,
      electrolysis_entries: [{ id: "e1", created_at: "2026-11-06T10:00:00.000Z", comments: "1", observation_chips: [], deleted_at: null }],
    });
    await open(view, { blocks: [other] });
    expect(q("kept-block-draft")?.getAttribute("data-restorable")).toBe("false");
    expect(q("kept-block-draft-restore")).toBeNull();
    expect(q("kept-block-draft-text")!.textContent).toContain("1");
    expect(sessionStorage.getItem(key)).toBe(before);
    expect(saves()).toBe(0);
  });

  it("keeps a refused create when a different tab saves the same text", async () => {
    blockActions.createTreatmentAreaWithEntryAction.mockResolvedValueOnce({ ok: false, error: "Refused." });
    await open("new");
    await type(TEXT);
    await press(q("save-treatment-area"));
    await leave();
    const other = block({
      primary_area: null, side: null,
      electrolysis_entries: [{ id: "e1", created_at: "2026-11-06T10:00:00.000Z", comments: TEXT, observation_chips: [], deleted_at: null }],
    });
    await open("new", { blocks: [other] });
    expect(kept()).toHaveLength(1);
    expect(q("kept-block-draft-text")!.textContent).toContain(TEXT);
    expect(q("kept-block-draft-restore")).toBeNull();
    expect(saves()).toBe(1);
  });

  it("a create whose answer was lost is not offered back when the chart already holds it", async () => {
    blockActions.createTreatmentAreaWithEntryAction.mockRejectedValueOnce(new Error("network"));
    await open("new");
    await type(TEXT);
    await press(q("save-treatment-area"));
    await leave();
    const savedAnyway = block({ primary_area: null, side: null, electrolysis_entries: [{ id: "e1", created_at: "2026-11-06T10:00:00.000Z", comments: TEXT, observation_chips: [], deleted_at: null }] });
    await open("new", { blocks: [savedAnyway] });
    expect(q("kept-block-draft"), "the chart already holds this text").toBeNull();
    expect(q("add-settings-block-cta")).not.toBeNull();
    expect(kept()).toHaveLength(0);
  });

  it("the same lost answer with different saved text is shown, never restored beside it", async () => {
    blockActions.createTreatmentAreaWithEntryAction.mockRejectedValueOnce(new Error("network"));
    await open("new");
    await type(TEXT);
    await press(q("save-treatment-area"));
    await leave();
    await open("new", { blocks: [block()] });
    expect(q("kept-block-draft")!.dataset.restorable).toBe("false");
  });

  it("Cancel deletes it, and typing back to the start deletes it", async () => {
    await open("new");
    await type(TEXT);
    await type("");
    expect(kept()).toHaveLength(0);
    await type(TEXT);
    await press(q("cancel-treatment-area"));
    expect(kept(), "the chart asks before it discards").toHaveLength(1);
    await press(q("confirm-dialog-cancel"));
    await confirmCancel();
    expect(kept()).toHaveLength(0);
  });

  it("an undecided offer survives Cancel, new typing and leaving again", async () => {
    await typeNewAndLeave();
    await open("new");
    await type("something newer");
    await confirmCancel();
    expect(q("additional-notes")).toBeNull();
    await leave();
    await open("new");
    await press(q("kept-block-draft-restore"));
    expect(q<HTMLTextAreaElement>("additional-notes")!.value).toBe(TEXT);
  });

  it("Restore asks before it replaces newer typing", async () => {
    await typeNewAndLeave();
    await open("new");
    await type("something newer");
    await press(q("kept-block-draft-restore"));
    expect(q<HTMLTextAreaElement>("additional-notes")!.value).toBe("something newer");
    await confirmYes();
    expect(q<HTMLTextAreaElement>("additional-notes")!.value).toBe(TEXT);
  });

  it("Save block and Save visit wait for the decision, so an offer is never dropped by finishing the chart", async () => {
    await typeNewAndLeave();
    await open("new");
    let results: SectionResult[] | null = null;
    await act(async () => { results = await visit!.saveVisit(); });
    expect(results!.map((r) => r.outcome.status)).toEqual(["held"]);
    await type("something newer");
    await press(q("save-treatment-area"));
    expect(host.textContent).toContain("Restore or discard it");
    expect(saves()).toBe(0);
    expect(kept()).toHaveLength(1);
  });
});

describe("a shared iPad", () => {
  const firstPractitionerTypes = async () => {
    await open("new", { blocks: [block()], extra: h(BlockDraftScope, { scope: FIRST }) });
    await press(q("edit-area-b1"));
    await type(TEXT);
    await leave();
    expect(kept()).toHaveLength(1);
  };
  const secondSeesNothing = async () => {
    await open("new", { scope: SECOND, blocks: [block()], extra: h(BlockDraftScope, { scope: SECOND }) });
    expect(q("kept-block-draft")).toBeNull();
    expect(q("area-section-b1")!.dataset.editing).toBe("false");
    await press(q("edit-area-b1"));
    expect(q("kept-block-draft")).toBeNull();
    expect(document.body.innerHTML).not.toContain("Synthetic");
    expect(JSON.stringify({ ...sessionStorage })).not.toContain("Synthetic");
  };

  it("after sign-out the next practitioner gets nothing", async () => {
    await firstPractitionerTypes();
    await open("new", { blocks: [], extra: h(EndIdentityForm, { action: async () => undefined, children: h("button", { type: "submit" }, "Sign out") }) });
    await act(async () => host.querySelector("form")!.requestSubmit());
    expect(kept()).toHaveLength(0);
    await leave();
    await secondSeesNothing();
  });

  it("without a sign-out (an expired session) the next practitioner still gets nothing, and it is deleted", async () => {
    await firstPractitionerTypes();
    await secondSeesNothing();
    await leave();
    await open("new", { blocks: [block()] });
    expect(q("kept-block-draft")).toBeNull();
  });

  it("any signed-in page of the next practitioner deletes it, not only a chart", async () => {
    await firstPractitionerTypes();
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
    await act(async () => root!.render(h(BlockDraftScope, { scope: SECOND })));
    expect(kept()).toHaveLength(0);
  });

  it("text typed while the sign-out is in flight is not written back", async () => {
    await open("new");
    endBlockDrafts();
    await type(TEXT);
    expect(kept()).toHaveLength(0);
  });

  it("every practitioner sign-out goes through the clearing path", () => {
    for (const f of ["app/(app)/AccountMenu.tsx", "app/(app)/MobileMenu.tsx"]) expect(readFileSync(f, "utf8"), f).toMatch(/onSubmit=\{[\s\S]*endIdentity\(\);\s*endBlockDrafts\(\);/);
    for (const f of ["app/admin/layout.tsx", "app/(auth)/no-access/page.tsx", "app/(auth)/subscription-paused/page.tsx"]) expect(readFileSync(f, "utf8"), f).toMatch(/<EndIdentityForm action=\{signOut(FromGate)?\}>/);
    for (const f of ["app/(app)/layout.tsx", "app/(desk)/layout.tsx"]) expect(readFileSync(f, "utf8"), f).toContain("<BlockDraftScope scope={draftScope(");
  });
});

describe("what a restore puts back", () => {
  const keep = (over: Partial<StoredBlockDraft> & { fields: StoredBlockDraft["fields"] }) => {
    enterBlockDraftScope(FIRST);
    writeBlockDraft({ scope: FIRST, clientId: "c1", sessionId: "s1", blockId: "b1" }, { base: editDraftBase(block().updated_at, null), noteFormat: "literal", savedAt: "2026-12-20T10:00:00.000Z", machineKind: "none", ...over });
  };
  const sent = () => blockActions.updateTreatmentAreaWithEntryAction.mock.calls[0][0];

  it("keeps the typed lot instead of filling in the probe's usual one", async () => {
    keep({ fields: { ...EMPTY_BLOCK_DRAFT, probeKey: "sterex-f3", probeLotNumber: "TYPED-LOT", comments: TEXT } });
    await open("current", { blocks: [block()] });
    await press(q("kept-block-draft-restore"));
    await press(q("save-treatment-area"));
    expect(sent()).toMatchObject({ probeOptionKey: "sterex-f3", probeLotNumber: "TYPED-LOT", readings: { comments: TEXT } });
  });

  it("does not put settings typed without a machine onto an area that now has one", async () => {
    keep({ fields: { ...EMPTY_BLOCK_DRAFT, mode: "thermo", thermolysisIntensityPercent: "40", comments: TEXT } });
    await open("current", { blocks: [block({ studio_machine_id: "m1" })] });
    await press(q("kept-block-draft-restore"));
    await press(q("save-treatment-area"));
    expect(sent()).toMatchObject({ mode: null, readings: { comments: TEXT, thermolysisIntensityPercent: null } });
  });
});

describe("storage that cannot be used", () => {
  it("corrupted text is not offered and the form still opens", async () => {
    await open("new");
    await type(TEXT);
    await leave();
    sessionStorage.setItem(kept()[0], "{broken");
    await open("new");
    expect(q("kept-block-draft")).toBeNull();
    expect(q<HTMLTextAreaElement>("additional-notes")!.value).toBe("");
  });

  it("an oversized note is still typed and saved, just not kept", async () => {
    await open("new");
    await type("x".repeat(120_000));
    expect(kept()).toHaveLength(0);
    await press(q("save-treatment-area"));
    expect(blockActions.createTreatmentAreaWithEntryAction).toHaveBeenCalledTimes(1);
  });

  it("the text never reaches the address bar", async () => {
    await open("new");
    await type(TEXT);
    expect(window.location.href).not.toContain("Synthetic");
    expect(kept()[0]).not.toContain("Synthetic");
  });
});

describe("what the leave dialog says about text this tab keeps", () => {
  const LOST = /will be lost/;
  const KEPT = /This tab keeps them until you come back/;
  async function leaveDialog() {
    const link = document.body.appendChild(document.createElement("a"));
    link.href = "/calendar";
    await act(async () => { link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 })); });
    link.remove();
    return document.querySelector('[data-testid="confirm-dialog"]')?.textContent ?? "";
  }

  it("a kept area: not saved to the chart, and what would lose it", async () => {
    await open("new");
    await type(TEXT);
    const text = await leaveDialog();
    expect(text).toMatch(/not saved to the chart/);
    expect(text).toMatch(KEPT);
    expect(text).toMatch(/close the tab or sign out/);
    expect(text).not.toMatch(LOST);
  });

  it("text too long to keep will be lost, and so will text typed beside an undecided offer", async () => {
    await open("new");
    await type("x".repeat(120_000));
    expect(await leaveDialog()).toMatch(LOST);
    await leave();
    await open("new");
    await type(TEXT);
    await leave();
    await open("new");
    await type("Newer text");
    expect(q("kept-block-draft")).not.toBeNull();
    expect(await leaveDialog()).toMatch(LOST);
  });

  it("a view that keeps nothing says the text will be lost", async () => {
    await open("new", { scope: "" });
    await type(TEXT);
    expect(kept()).toHaveLength(0);
    expect(await leaveDialog()).toMatch(LOST);
  });

  it("a kept area beside another unsaved entry: only the rest will be lost, whichever one asks", async () => {
    await open("new", { extra: h(ChartLeaveGuard, { dirty: true }) });
    await type(TEXT);
    const text = await leaveDialog();
    expect(text).toMatch(/2 places/);
    expect(text).toMatch(/keeps the treatment area changes/);
    expect(text).toMatch(/the rest will be lost/);
  });
});
