// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

// Saving another field of a recorded area leaves its note and findings as stored.
// Only a change by the practitioner stores them anew.
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/clients/c1/sessions/s1",
}));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions", () => ({
  loadMachineSetupContext: vi.fn(async () => null),
  lookupAreaCreateClaimAction: vi.fn(async () => ({ ok: true, status: "absent" })),
  recordSetupSubmissionAction: vi.fn(),
  readingsForBlockAction: vi.fn(async () => ({ ok: true, readings: [], unitNames: {} })),
  recordBlockMachineIdentityAction: vi.fn(),
  rememberMachineSelectionAction: vi.fn(),
  clearMachineSelectionAction: vi.fn(),
}));
const saves = vi.hoisted(() => ({ updateTreatmentAreaWithEntryAction: vi.fn(), createTreatmentAreaWithEntryAction: vi.fn() }));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/block-actions", () => saves);

const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { BlockSetupForm } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/block-setup-form");
const { ChartingVisitSaveProvider } = await import("@/components/charting-visit-save");
const { ChartingVisitDraftProvider } = await import("@/components/charting-visit-draft");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView = vi.fn();

const BLOCK = {
  id: "b1", studio_id: "studio", session_id: "s1", sort_order: 1, mode: "thermo", apilus_modality: null, energy_level: null, minutes_performed: 10,
  machine_frequency: null, primary_area: "Chin", side: "left", custom_area_detail: null, probe_key: null, probe_lot_number: null,
  probe_lot_confirmed: false, block_notes: null, reaction_type: null, updated_at: "2026-11-06T10:00:00.000Z", deleted_at: null,
};
const NOTE = "No pus, redness, slight swelling";

let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement | null = null;
function close() {
  act(() => root?.unmount());
  host?.remove();
  root = host = null;
  vi.clearAllMocks();
}
afterEach(close);

async function open(entry: { comments: string | null; observation_chips: string[] } | null, block: object = BLOCK) {
  saves.updateTreatmentAreaWithEntryAction.mockResolvedValue({ ok: true, block: { updated_at: "2026-11-06T10:05:00.000Z" } });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await refreshPass(entry, block);
}
async function refreshPass(entry: object | null, block: object = BLOCK) {
  await act(async () => root!.render(
    createElement(ChartingVisitDraftProvider, null,
      createElement(ChartingVisitSaveProvider, null,
        createElement(BlockSetupForm, {
          sessionId: "s1", clientId: "c1", previousBlock: null, block, onCancel: () => {},
          firstEntry: entry && { id: "e1", block_id: "b1", session_id: "s1", deleted_at: null, created_at: "2026-11-06T10:00:00.000Z", ...entry },
          initialAreas: [{ area: "Chin", laterality: "left" }],
        } as never))),
  ));
}
async function type(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const minutes = () => [...host!.querySelectorAll("input")].find((i) => i.value === "10")!;
const note = () => host!.querySelector<HTMLTextAreaElement>('textarea[placeholder="Add any details not covered by the findings above"]')!;
const chip = (label: string) => host!.querySelector<HTMLButtonElement>(`[data-testid="obs-chip-${label}"]`)!;
async function save() {
  await act(async () => { host!.querySelector<HTMLButtonElement>('[data-testid="save-treatment-area"]')!.click(); });
  expect(saves.updateTreatmentAreaWithEntryAction).toHaveBeenCalledTimes(1);
  return saves.updateTreatmentAreaWithEntryAction.mock.calls[0]![0] as {
    firstEntryId: string | null; minutesPerformed: number; reactionType: string | null; readings: { comments: string | null; observationChips: string[] };
  };
}

describe("the first pass changes while a note is open", () => {
  const opening = { comments: NOTE, observation_chips: [] };
  it.each([
    { name: "a different first pass", before: opening, after: { ...opening, id: "e2" } },
    { name: "a removed pass", before: opening, after: null },
    { name: "a newly recorded pass", before: null, after: opening },
    { name: "a newer note", before: opening, after: { ...opening, comments: "Saved elsewhere" } },
    { name: "a newer finding", before: opening, after: { ...opening, observation_chips: ["Swelling"] } },
    { name: "a newer reading", before: opening, after: { ...opening, pulse_count: 2 } },
  ])("holds the original draft after $name without sending it", async ({ before, after }) => {
    await open(before);
    await type(note(), "My unsaved draft");
    await refreshPass(after);
    await act(async () => { host!.querySelector<HTMLButtonElement>('[data-testid="save-treatment-area"]')!.click(); });
    expect(saves.updateTreatmentAreaWithEntryAction).not.toHaveBeenCalled();
    expect(note().value).toBe("My unsaved draft");
    expect(host!.textContent).toContain("changed elsewhere");
  });

  it("allows saving after an unchanged refresh", async () => {
    await open(opening);
    await type(note(), "New comments");
    await refreshPass({ observation_chips: [], comments: NOTE });
    expect(await save()).toMatchObject({ firstEntryId: "e1", readings: { comments: "New comments" } });
  });
});

describe("changing only the minutes", () => {
  it("sends the typed note word for word and adds no finding", async () => {
    await open({ comments: NOTE, observation_chips: [] });
    await type(minutes(), "15");
    const sent = await save();
    expect(sent.minutesPerformed).toBe(15);
    expect(sent.readings.comments).toBe(NOTE);
    expect(sent.readings.observationChips).toEqual([]);
  });

  it("sends chosen findings and their note as they were", async () => {
    await open({ comments: "tender near jaw", observation_chips: ["Coarse hair"] });
    await type(minutes(), "15");
    const sent = await save();
    expect(sent.readings).toMatchObject({ comments: "tender near jaw", observationChips: ["Coarse hair"] });
  });

  it("keeps a recorded skin response", async () => {
    await open({ comments: NOTE, observation_chips: [] }, { ...BLOCK, reaction_type: "swelling" });
    await type(minutes(), "15");
    const sent = await save();
    expect(sent.reactionType).toBe("swelling");
    expect(sent.readings).toMatchObject({ comments: NOTE, observationChips: [] });
  });
});

describe("changing the findings", () => {
  it("adds a custom chip without submitting the form, reopens it and removes it independently", async () => {
    await open({ comments: NOTE, observation_chips: ["Fine hair"] });
    const input = host!.querySelector<HTMLInputElement>('input[aria-label="Custom finding"]')!;
    await type(input, "  Dry   skin ");
    await act(async () => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    expect(saves.updateTreatmentAreaWithEntryAction).not.toHaveBeenCalled();
    await type(input, "dry skin");
    expect(host!.textContent).toContain("Already selected.");
    await type(input, "");
    const sent = await save();
    expect(sent.readings).toMatchObject({ comments: NOTE, observationChips: ["Fine hair", "Custom: Dry skin"] });
    close();
    await open({ comments: NOTE, observation_chips: sent.readings.observationChips });
    const custom = host!.querySelector<HTMLButtonElement>('[data-testid="custom-finding"]')!;
    expect(custom.textContent).toBe("Dry skin");
    await act(async () => custom.click());
    expect((await save()).readings).toMatchObject({ comments: NOTE, observationChips: ["Fine hair"] });
  });

  it("stores the findings that the practitioner sees selected", async () => {
    await open({ comments: "tender near jaw", observation_chips: ["Fine hair"] });
    await act(async () => chip("Coarse hair").click());
    const sent = await save();
    expect(sent.readings.comments).toBe("tender near jaw");
    expect([...sent.readings.observationChips].sort()).toEqual(["Coarse hair", "Fine hair"]);
  });

  it("stores a changed note", async () => {
    await open({ comments: "tender near jaw", observation_chips: [] });
    await type(note(), "tender near chin");
    expect((await save()).readings.comments).toBe("tender near chin");
  });

  it("counts a finding chosen and unchosen again as no change", async () => {
    await open({ comments: NOTE, observation_chips: [] });
    await act(async () => chip("Coarse hair").click());
    await act(async () => chip("Coarse hair").click());
    expect((await save()).readings).toMatchObject({ comments: NOTE, observationChips: [] });
  });
});

describe("recorded notes and explicit choices", () => {
  it.each([NOTE, "  Recorded detail  ", "Detail 0,25", "Step one,\nstep two", "Coarse hair, slight edema"])("keeps the complete note visible and unselected: %s", async comments => {
    await open({ comments, observation_chips: [] });
    expect(note().value).toBe(comments);
    expect(host!.querySelectorAll('[data-testid^="obs-chip-"][aria-pressed=true]')).toHaveLength(0);
  });

  it("does not turn a negated list into findings on a comment-only change", async () => {
    await open({ comments: NOTE, observation_chips: [] });
    await type(note(), "Updated note only");
    expect((await save()).readings).toMatchObject({ comments: "Updated note only", observationChips: [] });
  });

  it("keeps explicitly selected findings when changing a note", async () => {
    await open({ comments: NOTE, observation_chips: ["Fine hair"] });
    await type(note(), "Updated note only");
    expect((await save()).readings).toMatchObject({ comments: "Updated note only", observationChips: ["Fine hair"] });
  });

  it("adds only the selected finding and retains the original note", async () => {
    await open({ comments: NOTE, observation_chips: [] });
    await act(async () => chip("Coarse hair").click());
    expect((await save()).readings).toMatchObject({ comments: NOTE, observationChips: ["Coarse hair"] });
  });

  it("does not copy a recorded skin response into observations on a note edit", async () => {
    await open({ comments: NOTE, observation_chips: [] }, { ...BLOCK, reaction_type: "swelling" });
    await type(note(), "Updated note only");
    const result = await save();
    expect(result.reactionType).toBe("swelling");
    expect(result.readings.observationChips).toEqual([]);
  });
});

it("withholds a save that would silently discard an unrecognized recorded finding", async () => {
  await open({ comments: NOTE, observation_chips: ["Unknown historical finding"] });
  await type(minutes(), "15");
  await act(async () => { host!.querySelector<HTMLButtonElement>('[data-testid="save-treatment-area"]')!.click(); });
  expect(saves.updateTreatmentAreaWithEntryAction).not.toHaveBeenCalled();
  expect(host!.textContent).toContain("Some recorded findings could not be loaded");
});

it("retains the recorded response separately when another finding is added", async () => {
  await open({ comments: NOTE, observation_chips: [] }, { ...BLOCK, reaction_type: "swelling" });
  await act(async () => chip("Coarse hair").click());
  const sent = await save();
  expect(sent.reactionType).toBe("swelling");
  expect(sent.readings).toMatchObject({ comments: NOTE, observationChips: ["Coarse hair"] });
});

describe("a block with a skin response and no first entry", () => {
  const block = { ...BLOCK, reaction_type: "swelling" };

  it("keeps the response on the block when changing only minutes", async () => {
    await open(null, block);
    expect(chip("Swelling").getAttribute("aria-pressed")).toBe("true");
    await type(minutes(), "15");
    expect(await save()).toMatchObject({
      firstEntryId: null, minutesPerformed: 15, reactionType: "swelling",
      readings: { comments: "", observationChips: [] },
    });
  });

  it("keeps a first note separate from the response", async () => {
    await open(null, block);
    await type(note(), NOTE);
    expect(await save()).toMatchObject({
      firstEntryId: null, reactionType: "swelling", readings: { comments: NOTE, observationChips: [] },
    });
  });

  it("records only the chosen finding on the first entry", async () => {
    await open(null, block);
    await act(async () => chip("Coarse hair").click());
    expect(await save()).toMatchObject({
      firstEntryId: null, reactionType: "swelling", readings: { observationChips: ["Coarse hair"] },
    });
  });

  it("leaves only the original response after a finding is chosen and removed", async () => {
    await open(null, block);
    await act(async () => chip("Coarse hair").click());
    await act(async () => chip("Coarse hair").click());
    expect(await save()).toMatchObject({
      firstEntryId: null, reactionType: "swelling", readings: { observationChips: [] },
    });
  });

  it("allows the practitioner to clear the response without adding a finding", async () => {
    await open(null, block);
    await act(async () => chip("Swelling").click());
    expect(await save()).toMatchObject({
      firstEntryId: null, reactionType: null, readings: { observationChips: [] },
    });
  });
});

it("records a newly selected Swelling finding when there was no block response", async () => {
  await open(null);
  await act(async () => chip("Swelling").click());
  expect(await save()).toMatchObject({
    firstEntryId: null, reactionType: null, readings: { observationChips: ["Swelling"] },
  });
});

it("keeps the exact note and explicit findings across repeated saves and reopens", async () => {
  const revised = "  Absent findings: redness, slight swelling,\n0,25  ";
  async function saveAndReopen(comments: string, observationChips: string[]) {
    const sent = await save();
    expect(sent).toMatchObject({ firstEntryId: "e1", reactionType: "swelling", readings: { comments, observationChips } });
    close();
    await open(
      { comments: sent.readings.comments, observation_chips: sent.readings.observationChips },
      { ...BLOCK, reaction_type: sent.reactionType, minutes_performed: sent.minutesPerformed },
    );
    expect(note().value).toBe(comments);
    expect(chip("Swelling").getAttribute("aria-pressed")).toBe("true");
    expect(chip("Coarse hair").getAttribute("aria-pressed")).toBe(String(observationChips.includes("Coarse hair")));
    expect(host!.querySelectorAll('[data-testid^="obs-chip-"][aria-pressed=true]')).toHaveLength(observationChips.length + 1);
  }

  await open({ comments: NOTE, observation_chips: [] }, { ...BLOCK, reaction_type: "swelling" });
  await type(note(), revised);
  await saveAndReopen(revised, []);
  await act(async () => chip("Coarse hair").click());
  await saveAndReopen(revised, ["Coarse hair"]);
  await type(minutes(), "15");
  await saveAndReopen(revised, ["Coarse hair"]);
  await act(async () => chip("Coarse hair").click());
  await saveAndReopen(revised, []);
});

describe("explicit skin response selection on an existing chart", () => {
  it.each(["Redness (erythema)", "Slight swelling (edema)", "Sensitive skin"])(
    "clears a block's No visible reaction only when the practitioner selects %s", async (label) => {
      await open({ comments: NOTE, observation_chips: ["Fine hair"] }, { ...BLOCK, reaction_type: "none" });
      expect(chip("No visible reaction").getAttribute("aria-pressed")).toBe("true");
      await act(async () => chip(label).click());
      expect(chip("No visible reaction").getAttribute("aria-pressed")).toBe("false");
      expect(chip(label).getAttribute("aria-pressed")).toBe("true");
      expect(await save()).toMatchObject({
        firstEntryId: "e1", reactionType: null,
        readings: { comments: NOTE, observationChips: ["Fine hair", label] },
      });
    },
  );

  it("removes positive responses on selecting No visible reaction but preserves unrelated observations and text", async () => {
    await open({ comments: NOTE, observation_chips: ["Fine hair", "Slight swelling (edema)", "Redness (erythema)"] });
    await act(async () => chip("No visible reaction").click());
    expect(chip("Slight swelling (edema)").getAttribute("aria-pressed")).toBe("false");
    expect(chip("Redness (erythema)").getAttribute("aria-pressed")).toBe("false");
    expect((await save()).readings).toMatchObject({ comments: NOTE, observationChips: ["Fine hair", "No visible reaction"] });
  });

  it("does not rewrite a historical mismatch on an unrelated note edit", async () => {
    await open({ comments: NOTE, observation_chips: ["Sensitive skin"] }, { ...BLOCK, reaction_type: "none" });
    await type(note(), "new note");
    expect(await save()).toMatchObject({
      reactionType: "none", readings: { comments: "new note", observationChips: ["Sensitive skin"] },
    });
  });
});
