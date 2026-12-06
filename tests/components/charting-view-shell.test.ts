// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const prefAction = vi.hoisted(() => ({ setChartingViewAction: vi.fn(async () => ({ ok: true })) }));
vi.mock("@/app/(app)/charting-view-actions", () => prefAction);
const nav = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: nav.replace, push: nav.push, refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/clients/c1/sessions/s1",
}));
const ctxBox = vi.hoisted(() => ({ ctx: null as unknown }));
const actions = vi.hoisted(() => ({
  loadMachineSetupContext: vi.fn(async () => ctxBox.ctx),
  lookupAreaCreateClaimAction: vi.fn(async () => ({ ok: true, status: "absent" })),
  recordSetupSubmissionAction: vi.fn(async () => ({ ok: true })),
  readingsForBlockAction: vi.fn(async () => ({ ok: true, readings: [], unitNames: {} })),
  recordBlockMachineIdentityAction: vi.fn(async () => ({ ok: true })),
  rememberMachineSelectionAction: vi.fn(async () => ({ ok: true })),
  clearMachineSelectionAction: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions", () => actions);
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/block-actions", () => ({
  updateTreatmentAreaWithEntryAction: vi.fn(),
  createTreatmentAreaWithEntryAction: vi.fn(),
}));
import type { MachineProfile } from "@/lib/machines/profile-contract";
import type { StudioDevice } from "@/lib/machines/selection";
function galvanicMode(key: string, nativeLabel: string): MachineProfile["modes"][number] {
  return {
    key,
    nativeLabel,
    family: "galvanic",
    availability: "active",
    verification: "device-confirmed",
    evidence: ["p"],
    stages: [],
    fields: [
      { key: "current", nativeLabel: "Current", quantity: "current", unit: "µA", decimals: 0, optional: false, expectedSource: "practitioner-entered", editable: true, verification: "device-confirmed", evidence: ["p"] },
      { key: "duration", nativeLabel: "Time", quantity: "duration", unit: "s", decimals: 1, optional: false, expectedSource: "practitioner-entered", editable: true, verification: "device-confirmed", evidence: ["p"] },
    ],
  };
}
const PROFILE: MachineProfile = {
  profileId: "fixture:mounted",
  version: 1,
  family: "Synthetic/Demo",
  manufacturer: "Fixture",
  model: "Mounted",
  availability: "active",
  verification: "device-confirmed",
  frequency: { kind: "not-applicable" },
  evidence: [{ id: "p", kind: "studio-device-photo", consultedOn: "2026-10-12", establishes: "A synthetic unit." }],
  openQuestions: [],
  channels: { count: 1, nativeLabel: "Channel", associationRequired: false, supportsDistinctSettingGroups: false, verification: "device-confirmed", evidence: ["p"] },
  modes: [galvanicMode("galvanic", "Galvanic"), galvanicMode("second", "Second")],
};
const DEVICE: StudioDevice = {
  deviceId: "room-9",
  studioId: "studio-synthetic",
  profileId: "fixture:mounted",
  profileVersion: 1,
  displayName: "Room 9 unit",
  installedOptions: [],
  retiredAt: null,
};
const ROOM_10 = { ...DEVICE, deviceId: "room-10", displayName: "Room 10 unit" };
const RETIRED = "2026-01-01T00:00:00.000Z";
const SCOPE = { studioId: "studio-synthetic", practitionerId: "pract-synthetic" };
const { createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { act } = await import("react");
const { BlockSetupForm } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/block-setup-form");
const { ChartingViewShell, ChartingViewToggle, ChartingVisitSummary } = await import("@/components/charting-view-shell");
const blockActions = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/block-actions");
const create = blockActions.createTreatmentAreaWithEntryAction as unknown as ReturnType<typeof vi.fn>;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const CTX = {
  scope: SCOPE,
  devices: [DEVICE],
  remembered: { deviceId: "room-9", modeKey: "galvanic" } as unknown,
  rememberedUnavailable: null as unknown,
  persistence: { kind: "database", persisted: true },
  catalogue: [PROFILE],
  restoredSelection: null,
  legacyMachine: { profileId: "dectro-apilus:xcell", label: "Dectro xCell" },
};
const BLOCK = {
  id: "b1", studio_id: "st1", session_id: "s1", sort_order: 1, mode: null, apilus_modality: null, energy_level: null, minutes_performed: null,
  machine_frequency: null as string | null, primary_area: "Upper lip", side: "center", custom_area_detail: null, probe_key: null, probe_lot_number: null,
  probe_lot_confirmed: false, block_notes: null, machine_profile_id: null, studio_machine_id: null, machine_mode_key: null,
  updated_at: "2026-11-06T10:00:00.000Z", deleted_at: null,
};
const SAVED_ROOM_9 = { studio_machine_id: "room-9", machine_profile_id: "fixture:mounted", machine_mode_key: "galvanic" };
let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement | null = null;
async function unmount() {
  await act(async () => root?.unmount());
  host?.remove();
  root = host = null;
}
afterEach(async () => {
  await unmount();
  ctxBox.ctx = { ...CTX };
  vi.clearAllMocks();
});
type SummaryProps = Parameters<typeof ChartingVisitSummary>[0];
type FormProps = Parameters<typeof BlockSetupForm>[0];
function form(block: unknown, extra: Partial<FormProps> & { key?: string } = {}) {
  return createElement(BlockSetupForm, { sessionId: "s1", clientId: "c1", previousBlock: null, block: block as never, firstEntry: null, onCancel: () => undefined, ...extra });
}
function shell(initialView: "current" | "new", children: ReturnType<typeof createElement>, summary: Partial<SummaryProps> = {}) {
  return createElement(ChartingViewShell, {
    initialView,
    summary: createElement(ChartingVisitSummary, { clientName: "Avery Example", kind: "electrolysis", areas: [], count: 0, nextVisitNoteRecorded: false, ...summary }),
    children,
  });
}
async function render(el: ReturnType<typeof createElement>) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(el));
}
function tree(initialView: "current" | "new") {
  const children = createElement(
    "div",
    null,
    createElement("h1", null, "Electrolysis session"),
    createElement(ChartingViewToggle),
    createElement(
      "form",
      { "data-testid": "sibling-form", onSubmit: (e: { preventDefault: () => void }) => e.preventDefault() },
      createElement("input", { name: "note", defaultValue: "x" }),
      createElement("button", { type: "submit" }, "Save"),
    ),
    form(BLOCK, { initialAreas: [{ area: "Upper lip", side: "center" }] as never }),
  );
  return shell(initialView, children, { areas: ["Upper lip"], count: 1 });
}
function mount(initialView: "current" | "new" = "current") {
  return render(tree(initialView));
}
const toggle = () => host!.querySelector<HTMLButtonElement>('[data-testid="charting-view-toggle"]')!;
const content = () => host!.querySelector<HTMLElement>('[data-testid="charting-view-content"]')!;
const rootEl = () => host!.querySelector<HTMLElement>('[data-testid="charting-view-root"]')!;
const testId = (id: string) => host!.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = (el: Element) => act(async () => (el as HTMLElement).click());
const setInput = async (el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) => {
  const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!;
  await act(async () => {
    set.call(el, value);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
};
const notes = () => host!.querySelector<HTMLTextAreaElement>('[data-testid="additional-notes"]')!;
const reading = () => host!.querySelector<HTMLInputElement>('[data-testid="machine-reading-entry"] input')!;
const machineSelect = () => host!.querySelector<HTMLSelectElement>('[data-testid="machine-select"]')!;
const openPanel = () => click(host!.querySelector('[data-testid="machine-first-open"]')!);
const saveCalls = () =>
  actions.recordSetupSubmissionAction.mock.calls.length +
  actions.recordBlockMachineIdentityAction.mock.calls.length +
  actions.rememberMachineSelectionAction.mock.calls.length +
  actions.clearMachineSelectionAction.mock.calls.length;
ctxBox.ctx = { ...CTX };
describe("the switch itself", () => {
  it("is a small 'New view' switch: Current by default, a native enabled 44px switch outside every form that turns New view (and its summary) on and off and remembers each choice", async () => {
    await mount();
    expect(toggle().getAttribute("role")).toBe("switch");
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    expect(toggle().textContent).toContain("New view");
    expect(toggle().tagName).toBe("BUTTON");
    expect(toggle().type).toBe("button");
    expect(toggle().disabled).toBe(false);
    expect(toggle().className).toContain("min-h-[44px]");
    expect(toggle().closest("form")).toBeNull();
    expect(rootEl().getAttribute("data-charting-view")).toBe("current");
    expect(testId("charting-view-summary")).toBeNull();
    await click(toggle());
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    expect(rootEl().getAttribute("data-charting-view")).toBe("new");
    expect(testId("charting-view-summary")!.textContent).toContain("Upper lip");
    expect(prefAction.setChartingViewAction).toHaveBeenLastCalledWith("new");
    await click(toggle());
    expect(rootEl().getAttribute("data-charting-view")).toBe("current");
    expect(testId("charting-view-summary")).toBeNull();
    expect(prefAction.setChartingViewAction).toHaveBeenLastCalledWith("current");
  });
  it("shows a laser-appropriate summary for a laser visit", async () => {
    await render(shell("new", createElement("div", null, "x"), { kind: "laser", areas: ["Legs"], count: 2, nextVisitNoteRecorded: true }));
    const text = testId("charting-view-summary")!.textContent!;
    expect(text).toContain("Zones treated");
    expect(text).toContain("Passes saved");
    expect(text).toContain("Legs");
    expect(text).not.toContain("None saved yet");
    expect(text).not.toContain("Settings blocks saved");
  });
});
describe("switching never loses or sends anything", () => {
  it("a failed 'remember my choice' shows the notice, switches anyway, and leaves the charting untouched until the page is left", async () => {
    prefAction.setChartingViewAction.mockResolvedValueOnce({ ok: false } as never);
    await mount();
    await setInput(notes(), "kept");
    await click(toggle());
    expect(rootEl().getAttribute("data-charting-view")).toBe("new");
    expect(testId("charting-view-notice")!.textContent).toMatch(/wasn't remembered/);
    expect(testId("charting-view-notice")!.getAttribute("role")).toBe("status");
    expect(notes().value).toBe("kept");
    await unmount();
    await mount("current");
    expect(notes().value).toBe("");
    expect(rootEl().getAttribute("data-charting-view")).toBe("current");
  });
});
const step = (n: number) => testId(`new-view-step-${n}`);
const areasEl = () => testId("selected-areas")!;
const machineOpenEl = () => testId("machine-first-open")!;
const before = (a: Node, b: Node) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
const machineHint = () => testId("new-view-hint-machine");
describe("the one-choice preselect (New view only)", () => {
  async function mountCreate(view: "current" | "new", ctx: Record<string, unknown>) {
    ctxBox.ctx = { ...CTX, remembered: null, legacyMachine: null, ...ctx };
    await render(shell(view, createElement("div", null, createElement(ChartingViewToggle), form(null))));
    if (!testId("machine-select")) {
      const open = testId("machine-first-open");
      if (open) await click(open);
    }
  }
  it.each([
    ["one live unit and nothing else chosen", { devices: [DEVICE] }, "room-9"],
    ["the existing xCell offered alone", { devices: [], legacyMachine: CTX.legacyMachine }, "legacy:xcell"],
  ])("%s: New view opens on the one entry and says so; nothing is saved", async (_name, ctx, chosen) => {
    await mountCreate("new", ctx);
    expect(machineSelect().value).toBe(chosen);
    expect(machineHint()).not.toBeNull();
    expect(saveCalls()).toBe(0);
  });
  describe("Save visit", () => {
    const saveBtn = () => host!.querySelector<HTMLButtonElement>('[data-testid="visit-save-button"]');
    const results = () => testId("visit-save-results")!.textContent;
    const upperLipChip = () => Array.from(host!.querySelectorAll("button")).find((b) => /Upper lip/i.test(b.textContent ?? ""));
    beforeEach(() => {
      create.mockReset();
    });
    it("New view renders it and switching calls no action; F1: a one-choice PRESELECT alone is NOT something to save", async () => {
      await mountCreate("new", { devices: [DEVICE] });
      expect(saveBtn()).not.toBeNull();
      await click(toggle());
      expect(saveBtn()).toBeNull();
      await click(toggle());
      expect(saveBtn()).not.toBeNull();
      expect(blockActions.updateTreatmentAreaWithEntryAction).not.toHaveBeenCalled();
      expect(saveCalls()).toBe(0);
      expect(machineSelect().value, "the preselect applied").toBe("room-9");
      await click(saveBtn()!);
      expect(create).not.toHaveBeenCalled();
      expect(results()).toContain("Nothing entered");
      expect(machineSelect(), "the form is still open").not.toBeNull();
    });
    it("F1: a machine the practitioner PICKED is something to save: Save visit creates the area with it", async () => {
      create.mockResolvedValue({ ok: true });
      await mountCreate("new", { devices: [DEVICE, ROOM_10] });
      await setInput(machineSelect(), "room-10");
      await click(saveBtn()!);
      expect(create).toHaveBeenCalledTimes(1);
      expect(create.mock.calls[0][0].machineIdentity?.machineId).toBe("room-10");
    });
    it("C1 block: while the form's OWN save is pending, Save visit is HELD and the create is called ONCE", async () => {
      let release!: (v: unknown) => void;
      create.mockImplementationOnce(() => new Promise((r) => (release = r)));
      await mountCreate("new", { devices: [DEVICE] });
      await click(upperLipChip()!);
      await click(testId("save-treatment-area")!);
      expect(create).toHaveBeenCalledTimes(1);
      await click(saveBtn()!);
      expect(results()).toContain("Not saved");
      expect(create).toHaveBeenCalledTimes(1);
      await act(async () => release({ ok: true }));
    });
    it("a lost create answer, then Save visit again: the SAME createKey is sent (no second area), exactly as the form's own button does", async () => {
      create.mockRejectedValueOnce(new Error("network")).mockResolvedValue({ ok: true });
      await mountCreate("new", { devices: [DEVICE] });
      expect(upperLipChip(), "an area chip exists").toBeTruthy();
      await click(upperLipChip()!);
      await click(saveBtn()!);
      expect(create).toHaveBeenCalledTimes(1);
      expect(results()).toContain("Result unknown");
      await click(saveBtn()!);
      expect(create).toHaveBeenCalledTimes(2);
      const k1 = create.mock.calls[0][0].createKey;
      expect(k1, "the create is keyed").toBeTruthy();
      expect(create.mock.calls[1][0].createKey).toBe(k1);
    });
  });
  it("Current view is untouched: the same studio opens on no machine, says nothing, and a later switch selects nothing", async () => {
    await mountCreate("current", { devices: [DEVICE] });
    expect(machineSelect().value).toBe("");
    expect(machineHint()).toBeNull();
    await click(toggle());
    expect(machineSelect().value).toBe("");
    expect(saveCalls()).toBe(0);
  });
  it.each([
    ["zero units", { devices: [] }],
    ["a retired unit", { devices: [{ ...DEVICE, retiredAt: RETIRED }] }],
    ["two units", { devices: [DEVICE, ROOM_10] }],
    ["the existing xCell offered beside a unit (two entries)", { devices: [DEVICE], legacyMachine: CTX.legacyMachine }],
  ])("%s: nothing is preselected", async (_name, ctx) => {
    await mountCreate("new", ctx);
    expect(host!.querySelector<HTMLSelectElement>('[data-testid="machine-select"]')?.value ?? "").toBe("");
  });
});
describe("the This visit card follows the open form", () => {
  const sum = () => testId("charting-view-summary")!;
  const row = (id: string) => sum().querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
  it("shows the machine the form actually has selected and the save status, never the typed values, and saves nothing", async () => {
    await mount("new");
    expect(row("visit-summary-machine").textContent, "nothing chosen yet").toBe("None selected");
    await openPanel();
    expect(machineSelect().value).toBe("room-9");
    expect(row("visit-summary-machine").textContent).toContain("Mounted");
    expect(machineHint()?.textContent).toBe("Your machine is already selected.");
    expect(row("visit-summary-status").textContent, "one block saved and nothing unsaved").toBe("Saved");
    await setInput(notes(), "PRIVATE-NOTE-TEXT 4242");
    await setInput(reading(), "7777");
    expect(row("visit-summary-status").textContent).toBe("Not saved yet");
    const markup = sum().outerHTML;
    expect(markup).not.toContain("PRIVATE-NOTE-TEXT");
    expect(markup).not.toContain("4242");
    expect(markup).not.toContain("7777");
    const text = sum().textContent;
    await click(toggle());
    await click(toggle());
    expect(sum().textContent, "a view switch changes nothing the card says").toBe(text);
    expect(saveCalls(), "reading the form saves nothing").toBe(0);
    await setInput(machineSelect(), "");
    expect(machineSelect().value).toBe("");
    expect(machineHint(), "the hint goes away when the machine is cleared").toBeNull();
  });
  it("a registered xCell Pur unit (the native route) reads as the studio's xCell, never as the catalogue's model name", async () => {
    const XPUR = { ...PROFILE, profileId: "dectro-apilus:xcell-pur", manufacturer: "Apilus", model: "xCell Pur" };
    ctxBox.ctx = {
      ...CTX,
      legacyMachine: null,
      catalogue: [XPUR],
      devices: [{ ...DEVICE, profileId: XPUR.profileId, displayName: "Room 9 xCell" }],
    };
    await mount("new");
    await openPanel();
    expect(machineSelect().value).toBe("room-9");
    const text = row("visit-summary-machine").textContent!;
    expect(text).toContain("Dectro xCell");
    expect(text).not.toContain("xCell Pur");
  });
  it("a saved block whose unit is retired still names that unit, as no longer available, and never reads None selected", async () => {
    ctxBox.ctx = { ...CTX, remembered: null, legacyMachine: null, unitNames: { "room-9": "Room 9 unit" }, devices: [{ ...DEVICE, retiredAt: RETIRED }] };
    await render(shell("new", form({ ...BLOCK, ...SAVED_ROOM_9 }), { count: 1 }));
    if (testId("machine-first-open")) await openPanel();
    const text = row("visit-summary-machine").textContent!;
    expect(text).toContain("Room 9 unit");
    expect(text).toContain("no longer available");
  });
  it("with TWO real forms open, the Machine row follows the one last edited: A, then B, then A", async () => {
    const P2 = { ...PROFILE, profileId: "fixture:zeta", model: "Zeta" };
    ctxBox.ctx = {
      ...CTX,
      remembered: null,
      legacyMachine: null,
      catalogue: [PROFILE, P2],
      devices: [DEVICE, { ...ROOM_10, profileId: "fixture:zeta" }],
    };
    const A = { ...BLOCK, id: "bA", ...SAVED_ROOM_9 };
    await render(shell("new", createElement("div", null, form(A, { key: A.id }), form(null, { key: "new" })), { count: 2 }));
    for (let i = 0; i < 6 && host!.querySelectorAll('[data-testid="machine-select"]').length < 2; i++) {
      const open = testId("machine-first-open");
      if (open && !open.hasAttribute("disabled")) await click(open);
      await act(async () => void (await new Promise((r) => setTimeout(r, 30))));
    }
    const sels = Array.from(host!.querySelectorAll<HTMLSelectElement>('[data-testid="machine-select"]'));
    expect(sels.length, "both panels open").toBe(2);
    await setInput(sels[sels.length - 1], "room-10");
    const notesAt = (i: number) => host!.querySelectorAll<HTMLTextAreaElement>('[data-testid="additional-notes"]')[i];
    expect(notesAt(1), "two real forms").toBeTruthy();
    await setInput(notesAt(0), "a");
    expect(row("visit-summary-machine").textContent, "A edited").toContain("Mounted");
    await setInput(notesAt(1), "b");
    expect(row("visit-summary-machine").textContent, "B edited after A").toContain("Zeta");
    await setInput(notesAt(0), "aa");
    expect(row("visit-summary-machine").textContent, "A edited again, B still dirty").toContain("Mounted");
  });
  describe("a failed or unknown-outcome save of machine readings", () => {
    const readingSave = () => host!.querySelector<HTMLButtonElement>('[data-testid="machine-reading-save"]')!;
    async function fillAndSave() {
      await mount("new");
      await openPanel();
      for (const input of Array.from(host!.querySelectorAll<HTMLInputElement>('[data-testid="machine-reading-entry"] input[type="number"], [data-testid="machine-reading-entry"] input:not([type])'))) {
        if (!input.closest('[data-testid^="setting-group-"][data-testid$="no-channels"]')) await setInput(input, "5");
      }
      expect(readingSave().disabled, "the readings can be saved").toBe(false);
      await click(readingSave());
    }
    it("a refused save shows Needs attention, which a save in flight then hides (the pending term)", async () => {
      actions.recordSetupSubmissionAction.mockResolvedValueOnce({ ok: false, error: "Could not save." } as never);
      await fillAndSave();
      expect(row("visit-summary-status").textContent).toBe("Needs attention");
      let release!: (v: unknown) => void;
      actions.recordSetupSubmissionAction.mockImplementationOnce((() => new Promise((r) => (release = r))) as never);
      await click(readingSave());
      expect(row("visit-summary-status").textContent).not.toBe("Needs attention");
      await act(async () => release({ ok: true }));
    });
    it.each([
      ["an unknown-outcome save (the answer was lost)", () => actions.recordSetupSubmissionAction.mockRejectedValueOnce(new Error("network") as never), true],
      ["a successful save", () => undefined, false],
    ])("%s: Needs attention shown = %s", async (_name, arrange, attention) => {
      arrange();
      await fillAndSave();
      expect(row("visit-summary-status").textContent === "Needs attention").toBe(attention);
    });
  });
  it("shows the existing xCell by the picker's own label for a saved legacy block", async () => {
    ctxBox.ctx = { ...CTX, remembered: null, devices: [] };
    await render(shell("new", form({ ...BLOCK, machine_profile_id: "dectro-apilus:xcell" }), { count: 1 }));
    expect(row("visit-summary-machine").textContent).toBe("Dectro xCell");
  });
  it("shows the existing xCell after the practitioner picks it", async () => {
    await mount("new");
    await openPanel();
    await setInput(machineSelect(), "legacy:xcell");
    expect(row("visit-summary-machine").textContent).toBe("Dectro xCell");
  });
  it("editing a saved block shows no Areas in draft (they are saved), and a NEW block shows what is picked but unsaved", async () => {
    await mount("new");
    expect(row("visit-summary-draft-areas").textContent, "the fixture edits a saved block").toBe("None selected");
    await unmount();
    await render(shell("new", form(null, { defaultPrimaryArea: "chin", defaultMachineFrequency: "27.12" })));
    expect(row("visit-summary-draft-areas").textContent!.toLowerCase()).toContain("chin");
    expect(row("visit-summary-status").textContent, "unsaved picks, nothing saved").toBe("Not saved yet");
  });
});
describe('"Your machine is already selected." shows only when a machine really is selected', () => {
  it("New view, NO machine selected: not shown", async () => {
    ctxBox.ctx = { ...CTX, remembered: null, legacyMachine: null };
    await mount("new");
    await openPanel();
    expect(machineSelect().value).toBe("");
    expect(machineHint()).toBeNull();
  });
});
describe("block editing in New view", () => {
  it("Current view is exactly today's order with no step headings or hints: machine first, then the areas", async () => {
    await mount();
    for (const n of [1, 2, 3]) expect(step(n)).toBeNull();
    expect(testId("new-view-hint-areas")).toBeNull();
    expect(before(machineOpenEl(), areasEl()), "machine panel precedes the areas").toBe(true);
    await openPanel();
    expect(machineSelect().value).toBe("room-9");
    expect(machineHint(), "a selected machine is never hinted in Current view").toBeNull();
  });
  it("New view (the saved choice): numbered steps; Areas treated first, then Treatment settings (the machine panel), then Client response", async () => {
    await mount("new");
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    const lis = Array.from(testId("charting-view-summary")!.querySelectorAll('[data-testid="visit-steps"] li'));
    expect(lis.map((li) => li.querySelectorAll("span")[1].textContent)).toEqual(["Choose areas", "Enter settings", "Record response", "Review & finish", "Session payment"]);
    expect(lis.map((li) => li.textContent!.includes("Optional"))).toEqual([false, false, true, false, false]);
    expect(step(1)!.textContent).toContain("Choose areas");
    expect(step(2)!.textContent).toContain("Enter settings");
    expect(step(3)!.textContent).toContain("Record response");
    expect(step(3)!.textContent).toContain("Optional");
    expect(before(step(1)!, areasEl())).toBe(true);
    expect(before(areasEl(), step(2)!)).toBe(true);
    expect(before(step(2)!, machineOpenEl())).toBe(true);
    expect(before(machineOpenEl(), step(3)!)).toBe(true);
    expect(before(step(3)!, notes())).toBe(true);
    const hint = testId("new-view-hint-areas")!;
    expect(hint.textContent).toBe("One settings block can cover several areas.");
    expect(before(step(1)!, hint)).toBe(true);
    expect(before(hint, areasEl())).toBe(true);
  });
  it("switching moves the machine panel and the area editor WITHOUT remounting them: same nodes, typed values kept, nothing submitted or sent", async () => {
    await mount();
    await openPanel();
    expect(machineSelect().value, "control: the remembered unit auto-selected").toBe("room-9");
    const field = reading();
    expect(field, "the settings entry is mounted").not.toBeNull();
    await setInput(field, "120");
    const wrapper = content();
    const select = machineSelect();
    const areas = areasEl();
    const note = notes();
    await setInput(note, "kept note");
    const lot = host!.querySelector<HTMLInputElement>('[data-testid="probe-lot-input"]')!;
    expect(lot, "the lot field is present").not.toBeNull();
    await setInput(lot, "LOT-ABC-123");
    const source = testId("probe-lot-source")?.textContent ?? null;
    const callsBefore = saveCalls();
    expect(host!.querySelectorAll("form").length, "a real form is mounted").toBeGreaterThan(0);
    const submits: Event[] = [];
    const onSubmit = (e: Event) => submits.push(e);
    document.addEventListener("submit", onSubmit, true);
    const requestSubmit = vi.spyOn(HTMLFormElement.prototype, "requestSubmit");
    const submit = vi.spyOn(HTMLFormElement.prototype, "submit").mockImplementation(() => undefined);
    try {
      for (const view of ["new", "current"]) {
        await click(toggle());
        expect(rootEl().getAttribute("data-charting-view")).toBe(view);
        const [first, second] = view === "new" ? [areasEl(), machineSelect()] : [machineSelect(), areasEl()];
        expect(before(first, second), `${view} order`).toBe(true);
        expect(content(), "the content was not remounted").toBe(wrapper);
        expect(areasEl(), "the area editor is the same node").toBe(areas);
        expect(machineSelect(), "the machine select is the same node").toBe(select);
        expect(machineSelect().value).toBe("room-9");
        expect(reading(), "the typed setting's field is the same node").toBe(field);
        expect(reading().value).toBe("120");
        expect(notes()).toBe(note);
        expect(notes().value).toBe("kept note");
        expect(host!.querySelector<HTMLInputElement>('[data-testid="probe-lot-input"]')).toBe(lot);
        expect(lot.value).toBe("LOT-ABC-123");
        expect(testId("probe-lot-source")?.textContent ?? null).toBe(source);
      }
      await click(toggle());
      expect(submits, "a toggle click submits nothing").toEqual([]);
      expect(requestSubmit).not.toHaveBeenCalled();
      expect(submit).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener("submit", onSubmit, true);
      requestSubmit.mockRestore();
      submit.mockRestore();
    }
    expect(saveCalls()).toBe(callsBefore);
    expect(prefAction.setChartingViewAction).toHaveBeenCalledTimes(3);
  });
  it("the editor's controls are the same in both views (same save and cancel controls)", async () => {
    const editorIds = () =>
      Array.from(host!.querySelectorAll("[data-testid]"))
        .map((e) => e.getAttribute("data-testid")!)
        .filter((t) => !t.startsWith("new-view-step") && !t.startsWith("new-view-hint") && !t.startsWith("visit-") && !t.startsWith("charting-view-summary"))
        .sort();
    await mount();
    const idsCurrent = editorIds();
    await click(toggle());
    const idsNew = editorIds();
    expect(idsNew).toEqual(idsCurrent);
    expect(idsNew).toContain("save-treatment-area");
    expect(idsNew).toContain("cancel-treatment-area");
  });
});
describe("blockNothingToSave: the terms", () => {
  it.each([
    [{ dirty: false, identityDirty: false, error: null, saveUnresolved: false }, true],
    [{ dirty: true, identityDirty: false, error: null, saveUnresolved: false }, false],
    [{ dirty: false, identityDirty: true, error: null, saveUnresolved: false }, false],
    [{ dirty: false, identityDirty: false, error: "Could not save.", saveUnresolved: false }, false],
    [{ dirty: false, identityDirty: false, error: null, saveUnresolved: true }, false],
  ])("%j -> %s", async (state, want) => {
    const { blockNothingToSave } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/block-setup-form");
    expect(blockNothingToSave(state)).toBe(want);
  });
});
