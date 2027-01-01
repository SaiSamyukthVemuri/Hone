// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({ loadMachines: vi.fn(), readings: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/clients/c1/sessions/s1",
}));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions", () => ({
  loadMachineSetupContext: actions.loadMachines, readingsForBlockAction: actions.readings,
  rememberMachineSelectionAction: vi.fn(async () => ({ ok: true })), clearMachineSelectionAction: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/block-actions", async (orig) => Object.fromEntries(Object.keys(await orig<Record<string, unknown>>()).map((k) => [k, vi.fn(async () => ({ ok: true }))])));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/actions", async (orig) => Object.fromEntries(Object.keys(await orig<Record<string, unknown>>()).map((k) => [k, vi.fn(async () => ({ ok: true }))])));
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ChartingViewContext } from "@/components/charting-view-context";
import { ChartRailProvider } from "@/app/(app)/clients/[id]/sessions/[sessionId]/chart-rail";
import { PROBE_OPTIONS } from "@/lib/probes";
import { SessionBlocksView } from "@/app/(app)/clients/[id]/sessions/[sessionId]/session-blocks-view";
import * as blockActions from "@/app/(app)/clients/[id]/sessions/[sessionId]/block-actions";
import { MACHINE_CATALOGUE } from "@/lib/machines/catalogue";
import { LEGACY_MACHINE_PROFILE_ID } from "@/lib/machines/legacy-machine";
import { currentProfile } from "@/lib/machines/profile-contract";
import { NO_PERSISTENCE } from "@/lib/machines/selection-store";
import { XCELL_PUR_PROFILE_ID } from "@/lib/machines/xcell-pur";
import { enterBlockDraftScope } from "@/lib/sessions/block-draft-scope";
import { editDraftBase, writeBlockDraft } from "@/lib/sessions/block-draft-store";
import { EMPTY_BLOCK_DRAFT, type BlockDraft } from "@/lib/sessions/block-draft";
import { saved } from "./charting-v11-batch-e.fixture";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView = vi.fn();

const SCOPE = "prac-a:studio-1";
const TEXT = "Synthetic: typed before the reload";
const entry = { id: "p1", block_id: "chin", created_at: "2026-12-13T10:30:00Z", deleted_at: null, area: "Chin", areas: null, mode: "blend", apilus_modality: null, energy_level: null,
  intensity: null, duration_seconds: null, thermolysis_intensity_percent: 57, thermolysis_duration_seconds: 0.08, galvanic_ma: 0.6, galvanic_duration_seconds: null,
  units_of_lye: 4, pulse_count: 1, pulse_delay_seconds: null, hairs_treated: null, observation_chips: [], comments: null };
const chin = { ...saved, id: "chin", sort_order: 1, structured_areas: [{ area: "Chin", laterality: "midline" }], electrolysis_entries: [entry] };
const lip = { ...chin, id: "lip", sort_order: 2, primary_area: "Upper lip", structured_areas: [{ area: "Upper lip", laterality: "midline" }], electrolysis_entries: [{ ...entry, id: "p2", block_id: "lip" }] };
const neck = { ...saved, id: "neck", sort_order: 3, primary_area: "Neck", structured_areas: [{ area: "Neck", laterality: "left" }], mode: null, energy_level: null, studio_machine_id: "unit-1", machine_profile_id: XCELL_PUR_PROFILE_ID, machine_mode_key: "multiplex" };
const reading = (stageKey: string | null, fieldKey: string, value: number, nativeUnit: string, decimals: number) => ({
  blockId: "neck", captureId: "cap", revision: 1, deviceId: "unit-1", profileId: XCELL_PUR_PROFILE_ID, profileVersion: currentProfile(MACHINE_CATALOGUE, XCELL_PUR_PROFILE_ID)!.version,
  modeKey: "multiplex", groupKey: "g1", channels: [], stageKey, fieldKey, nativeUnit, decimals, value: { kind: "value", value }, observationSource: "practitioner-entered", recordedAt: "2026-12-13T10:00:00Z",
});
const nativeReadings = { neck: { readings: [reading("snap", "snap_count", 3, "count", 0), reading(null, "displayed_el", 12, "device-display", 0)], unavailable: false } };
const context = {
  scope: { studioId: "studio", practitionerId: "owner" }, inventoryReason: null, rolloutNotice: null, remembered: null, rememberedUnavailable: null,
  devices: [{ deviceId: "unit-1", studioId: "studio", profileId: XCELL_PUR_PROFILE_ID, profileVersion: 1, displayName: "xCell Pur room 1", installedOptions: [], retiredAt: null }],
  persistence: NO_PERSISTENCE, catalogue: [...MACHINE_CATALOGUE], canManageMachines: true, priorSetup: [], recordedSetup: [], priorSetupUnavailable: false, recordedSetupUnavailable: false,
  unitNames: {}, suggestedMachine: null, clientLastMachine: null, restoredSelection: null, legacyMachine: { profileId: LEGACY_MACHINE_PROFILE_ID, label: "Apilus xCell Pur" }, multiplexRoute: null, defaultMachine: null,
};

let host: HTMLElement;
let root: Root;
async function open(blocks: unknown[], more: object = {}) {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(h(ChartingViewContext.Provider, { value: { view: "new", setView: vi.fn(), notice: null } },
    h(ChartRailProvider, null, h(SessionBlocksView as never, { sessionId: "s1", clientId: "c1", blocks, orphanEntries: [], nativeUnitNames: { "unit-1": "xCell Pur room 1" }, nativeReadings, draftScope: SCOPE, ...more } as never)))));
}
async function close() {
  await act(async () => root.unmount());
  host.remove();
}
const reload = async (blocks: unknown[], more: object = {}) => {
  await close();
  await open(blocks, more);
};
const q = <E extends HTMLElement = HTMLElement>(id: string) => host.querySelector<E>(`[data-testid="${id}"]`);
const press = (el: Element | null | undefined) => act(async () => { (el as HTMLElement).click(); });
const confirmYes = () => press(q("confirm-dialog-confirm"));
const type = (el: Element, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
});
const field = (label: string) => [...host.querySelectorAll("label")].find((l) => l.textContent?.includes(label))?.querySelector("input")?.value;
const notes = () => q<HTMLTextAreaElement>("additional-notes")!;
const note = () => host.querySelector("[data-copy-note]")?.textContent ?? null;
const forms = () => [...host.querySelectorAll("[data-focus-editor]")];
const stored = () => Object.fromEntries(Object.keys(sessionStorage).filter((k) => k.startsWith("hone:block-draft:")).map((k) => [k.split("|").at(-1)!, JSON.parse(sessionStorage.getItem(k)!)]));
const keep = (blockId: string | null, fields: Partial<BlockDraft> = {}, base: string[] = blockId ? editDraftBase(saved.updated_at, blockId === "chin" ? "p1" : blockId === "lip" ? "p2" : null) : ["chin", "lip", "neck"]) => {
  enterBlockDraftScope(SCOPE);
  writeBlockDraft({ scope: SCOPE, clientId: "c1", sessionId: "s1", blockId }, { base, noteFormat: "literal", savedAt: "2026-12-20T10:00:00.000Z", machineKind: "none", fields: { ...EMPTY_BLOCK_DRAFT, comments: TEXT, ...fields } });
};
const nothingSaved = () => {
  for (const fn of Object.values(blockActions)) if (typeof fn === "function" && "mock" in fn) expect(fn).not.toHaveBeenCalled();
};
async function leaveDialog() {
  const link = document.body.appendChild(document.createElement("a"));
  link.href = "/calendar";
  await act(async () => { link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 })); });
  link.remove();
  return document.querySelector('[data-testid="confirm-dialog"]')?.textContent ?? "";
}

beforeEach(() => {
  sessionStorage.clear();
  vi.clearAllMocks();
  actions.loadMachines.mockResolvedValue(context);
});
afterEach(close);

describe("one form is open for a kept draft", () => {
  it("a saved area's editor opens in the place of the blank new block, with its own offer", async () => {
    await open([chin, lip]);
    await press(q("edit-area-chin"));
    await type(notes(), TEXT);
    await reload([chin, lip]);
    expect(forms()).toHaveLength(1);
    expect(host.querySelector("[data-editor-slot]")!.contains(forms()[0])).toBe(true);
    expect(q("area-section-chin")!.dataset.editing).toBe("true");
    expect(forms()[0].textContent).toContain("Edit treatment block");
    await press(q("kept-block-draft-restore"));
    expect(notes().value).toBe(TEXT);
    nothingSaved();
  });

  it("two saved areas and a new one: the first opens, the others stay stored and are offered when opened", async () => {
    keep("chin");
    keep("lip", { comments: "Lip text" });
    keep(null, { comments: "New text" });
    await open([chin, lip]);
    expect(forms()).toHaveLength(1);
    expect(q("area-section-chin")!.dataset.editing).toBe("true");
    expect(Object.keys(stored()).sort()).toEqual(["chin", "lip", "new"]);
    await press(q("edit-area-lip"));
    expect(forms()).toHaveLength(1);
    expect(Object.keys(stored()).sort(), "a form closed with its draft undecided keeps it").toEqual(["chin", "lip", "new"]);
    await press(q("kept-block-draft-restore"));
    expect(notes().value).toBe("Lip text");
  });

  it("a finished chart opens the new block for its kept draft", async () => {
    keep(null);
    await open([chin], { chartFinished: true });
    expect(forms()).toHaveLength(1);
    expect(forms()[0].querySelector('[data-testid="kept-block-draft"]')).not.toBeNull();
  });

  it("an area opened by a link stays open; the other area's draft stays stored", async () => {
    keep("chin");
    await open([chin, lip], { autoEditBlockId: "lip" });
    expect(forms()).toHaveLength(1);
    expect(q("area-section-lip")!.dataset.editing).toBe("true");
    expect(Object.keys(stored())).toEqual(["chin"]);
  });
});

describe("Reuse while a kept draft is undecided", () => {
  const start = async () => {
    keep(null, { areas: [{ area: "Jawline", laterality: "left" }], primaryArea: "Jawline" });
    await open([chin, neck]);
    expect(q("kept-block-draft")!.dataset.restorable).toBe("true");
  };

  it("fills the form, leaves the kept draft as it was, and no Save goes past it", async () => {
    await start();
    const before = stored().new;
    await press(q("reuse-area-chin"));
    expect(field("Galvanic mA")).toBe("0.6");
    expect(q("kept-block-draft")).not.toBeNull();
    expect(stored().new).toEqual(before);
    await press(q("save-treatment-area"));
    expect(host.textContent).toContain("Restore or discard it at the top of the area");
    nothingSaved();
  });

  it("Restore asks first; Cancel keeps both, and Restore puts back the kept text without the copied settings", async () => {
    await start();
    await press(q("reuse-area-chin"));
    await press(q("kept-block-draft-restore"));
    expect(q("confirm-dialog")!.textContent).toContain("Replace the copied settings?");
    await press(q("confirm-dialog-cancel"));
    expect([field("Galvanic mA"), q("kept-block-draft") !== null]).toEqual(["0.6", true]);
    await press(q("kept-block-draft-restore"));
    await confirmYes();
    expect(notes().value).toBe(TEXT);
    expect(field("Galvanic mA")).toBeUndefined();
    expect([note(), q("kept-block-draft")]).toEqual([null, null]);
    expect(stored().new.fields).toMatchObject({ comments: TEXT, galvanicMa: "", mode: "" });
    nothingSaved();
  });

  it("Restore over a copied MultiPlex block takes its machine and readings away too", async () => {
    await start();
    await press(q("reuse-area-neck"));
    expect(q<HTMLInputElement>("reading-snap_count")!.value).toBe("3");
    await press(q("kept-block-draft-restore"));
    await confirmYes();
    expect(notes().value).toBe(TEXT);
    expect(q<HTMLSelectElement>("machine-select")!.value).not.toBe("unit-1");
    expect(q("reading-snap_count")).toBeNull();
    expect(q<HTMLButtonElement>("save-treatment-area")!.disabled).toBe(false);
    await press(q("save-treatment-area"));
    expect(vi.mocked(blockActions.createTreatmentAreaWithEntryAction).mock.calls[0][0]).toMatchObject({ initialSetup: null, machineIdentity: null, primaryArea: "Jawline" });
  });

  it("Discard deletes the kept draft and keeps the copied settings", async () => {
    await start();
    await press(q("reuse-area-chin"));
    await press(q("kept-block-draft-discard"));
    await confirmYes();
    expect(q("kept-block-draft")).toBeNull();
    expect(field("Galvanic mA")).toBe("0.6");
    expect(stored().new.fields).toMatchObject({ comments: "", galvanicMa: "0.6" });
    expect(await leaveDialog()).toContain("Leave without saving?");
  });

  it("a reuse taken with the form closed opens it beside the offer, and Restore still wins only when asked", async () => {
    keep(null);
    await open([chin], { chartFinished: true });
    await press(q("cancel-treatment-area"));
    expect(forms()).toHaveLength(0);
    await press(q("reuse-area-chin"));
    expect(field("Galvanic mA")).toBe("0.6");
    await press(q("kept-block-draft-restore"));
    expect(notes().value).toBe("");
    await confirmYes();
    expect([notes().value, field("Galvanic mA")]).toEqual([TEXT, undefined]);
    expect(await leaveDialog()).toMatch(/This tab keeps them until you come back/);
  });

  it("copied into a saved area: Restore asks, then puts back its kept text", async () => {
    keep("chin", { mode: "blend", galvanicMa: "0.9" });
    await open([chin, { ...lip, energy_level: 21, electrolysis_entries: [{ ...lip.electrolysis_entries[0], galvanic_ma: 0.3 }] }]);
    await press(q("reuse-area-lip"));
    if (q("confirm-dialog")) await confirmYes();
    expect(field("Galvanic mA")).toBe("0.3");
    await press(q("kept-block-draft-restore"));
    await confirmYes();
    expect([field("Galvanic mA"), notes().value, note()]).toEqual(["0.9", TEXT, null]);
    nothingSaved();
  });
});

describe("a reuse on its own", () => {
  it("is kept over a reload, with its machine readings, and offered back", async () => {
    await open([neck], { chartFinished: true });
    await press(q("reuse-area-neck"));
    expect(await leaveDialog()).toMatch(/This tab keeps them until you come back/);
    await reload([neck], { chartFinished: true });
    expect(q("kept-block-draft-readings")!.textContent).toContain("xCell Pur");
    await press(q("reuse-area-neck"));
    await type(q("reading-snap_count")!, "5");
    expect(q("kept-block-draft-readings")!.dataset.fit).toBe("fits");
    await press(q("kept-block-draft-restore"));
    await confirmYes();
    expect(q<HTMLInputElement>("reading-snap_count")!.value).toBe("3");
    expect(q<HTMLSelectElement>("machine-select")!.value).toBe("unit-1");
    nothingSaved();
  });

  it("Cancel, then Discard, throws it away for good", async () => {
    await open([chin], { chartFinished: true });
    await press(q("reuse-area-chin"));
    expect(Object.keys(stored())).toEqual(["new"]);
    await press(q("cancel-treatment-area"));
    await act(async () => { await new Promise((done) => setTimeout(done, 750)); });
    await confirmYes();
    expect(stored()).toEqual({});
    await reload([chin], { chartFinished: true });
    expect(forms()).toHaveLength(0);
  });
});

it("keeps dirty notes on reselect but never offers undone notes after tab storage recovers", async () => {
  const area = { ...chin, probe_key: PROBE_OPTIONS[0].key, probe_lot_number: "LOT-1", probe_lot_confirmed: true };
  await open([area]);
  await press(q("edit-area-chin"));
  const original = notes().value;
  await type(notes(), TEXT);
  await press(q("probe-reselect"));
  expect(q("probe-reselect-hint")?.textContent).toContain("Save or cancel");
  expect(notes().value).toBe(TEXT);
  expect(stored().chin).toBeDefined();
  const blocked = vi.spyOn(window, "sessionStorage", "get").mockImplementation(() => {
    throw new DOMException("Storage blocked", "SecurityError");
  });
  try {
    await type(notes(), original);
  } finally {
    blocked.mockRestore();
  }
  expect(stored().chin.fields.comments).toBe(TEXT);
  await press(q("probe-reselect"));
  expect(forms()).toHaveLength(1);
  expect(q("probe-reselect-notice")).not.toBeNull();
  expect(stored().chin).toBeUndefined();
  await reload([area], { autoEditBlockId: "chin" });
  expect(q("kept-block-draft")).toBeNull();
  expect(notes().value).toBe(original);
  nothingSaved();
});
