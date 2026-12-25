// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => nav,
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/clients/c1/sessions/s1",
}));
const box = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions", () => ({
  loadMachineSetupContext: vi.fn(async () => box.ctx), lookupAreaCreateClaimAction: vi.fn(async () => ({ ok: true, status: "absent" })),
  recordSetupSubmissionAction: vi.fn(async () => ({ ok: true })), readingsForBlockAction: vi.fn(async () => ({ ok: true, readings: [], unitNames: {} })),
  recordBlockMachineIdentityAction: vi.fn(async () => ({ ok: true })), rememberMachineSelectionAction: vi.fn(async () => ({ ok: true })), clearMachineSelectionAction: vi.fn(async () => ({ ok: true })),
}));
const area = vi.hoisted(() => ({ updateTreatmentAreaWithEntryAction: vi.fn(), createTreatmentAreaWithEntryAction: vi.fn(), removeSessionAreaAction: vi.fn() }));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/block-actions", () => area);
const convert = vi.hoisted(() => ({ convertAreaToMultiplexAction: vi.fn(), areaPhotoCountAction: vi.fn(async () => ({ ok: true, count: 0 })), finishMultiplexSwitchAction: vi.fn() }));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/convert-multiplex-actions", () => convert);
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/actions", async (orig) => Object.fromEntries(Object.keys(await orig<Record<string, unknown>>()).map((k) => [k, vi.fn(async () => ({ ok: true }))])));
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ChartingViewContext } from "@/components/charting-view-context";
import { ChartingVisitSaveProvider, useVisitSave, type SectionResult } from "@/components/charting-visit-save";
import * as machineActions from "@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions";
import { SessionBlocksView } from "@/app/(app)/clients/[id]/sessions/[sessionId]/session-blocks-view";
import { MACHINE_CATALOGUE } from "@/lib/machines/catalogue";
import { LEGACY_MACHINE_PROFILE_ID } from "@/lib/machines/legacy-machine";
import { currentProfile } from "@/lib/machines/profile-contract";
import { XCELL_PUR_PROFILE_ID } from "@/lib/machines/xcell-pur";
import { saved } from "./charting-v11-batch-e.fixture";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView = vi.fn();

const VERSION = currentProfile(MACHINE_CATALOGUE, XCELL_PUR_PROFILE_ID)!.version;
const CTX = {
  scope: { studioId: "studio", practitionerId: "owner" }, devices: [{ deviceId: "unit-pur", studioId: "studio", profileId: XCELL_PUR_PROFILE_ID, profileVersion: VERSION, displayName: "Apilus xCell Pur", installedOptions: [], retiredAt: null }],
  inventoryReason: null, rolloutNotice: null, remembered: null, rememberedUnavailable: null, persistence: { kind: "database", persisted: true }, catalogue: MACHINE_CATALOGUE,
  canManageMachines: false, priorSetup: [], recordedSetup: [], priorSetupUnavailable: false, recordedSetupUnavailable: false, unitNames: {}, suggestedMachine: null,
  clientLastMachine: null, restoredSelection: null, legacyMachine: { profileId: LEGACY_MACHINE_PROFILE_ID, label: "Apilus xCell Pur" }, multiplexRoute: { deviceId: "unit-pur", modeKey: "multiplex" }, defaultMachine: null,
};
const entry = { id: "p1", block_id: "chin", created_at: "2026-12-13T10:30:00Z", deleted_at: null, area: "Chin", areas: null, mode: "thermo", apilus_modality: "Picoflash", energy_level: 10,
  intensity: null, duration_seconds: null, thermolysis_intensity_percent: 40, thermolysis_duration_seconds: 0.08, galvanic_ma: null, galvanic_duration_seconds: null,
  units_of_lye: null, pulse_count: 1, pulse_delay_seconds: null, hairs_treated: 12, observation_chips: [], comments: "First note" };
const chin = { ...saved, id: "chin", sort_order: 1, mode: "thermo", apilus_modality: "Picoflash", energy_level: 10, structured_areas: [{ area: "Chin", laterality: "midline" }], electrolysis_entries: [entry] };
const lip = { ...chin, id: "lip", sort_order: 2, primary_area: "Upper lip", structured_areas: [{ area: "Upper lip", laterality: "midline" }], electrolysis_entries: [{ ...entry, id: "p2", block_id: "lip" }] };

let host: HTMLElement;
let root: Root;
let visit: ReturnType<typeof useVisitSave> = null;
function Probe() {
  visit = useVisitSave();
  return null;
}
async function open(blocks: unknown[] = [chin], more: object = {}, view: "new" | "current" = "new") {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(h(ChartingViewContext.Provider, { value: { view, setView: vi.fn(), notice: null } }, h(ChartingVisitSaveProvider, null, h(Probe),
    h(SessionBlocksView as never, { sessionId: "s1", clientId: "c1", blocks, orphanEntries: [], multiplexOffer: { deviceId: "unit-pur" }, chartFinished: true, draftScope: "prac-a:studio", ...more } as never)))));
}
async function close() {
  await act(async () => root.unmount());
  host.remove();
}
const q = <E extends HTMLElement = HTMLElement>(id: string) => host.querySelector<E>(`[data-testid="${id}"]`);
const press = (el: Element | null | undefined) => act(async () => { (el as HTMLElement).click(); });
const enter = (el: Element | null, value: string) => act(async () => {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement : el instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
  Object.getOwnPropertyDescriptor(proto.prototype, "value")!.set!.call(el, value);
  el!.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
});
const modality = () => q<HTMLSelectElement>("modality-select")!;
const notes = () => q<HTMLTextAreaElement>("additional-notes")!;
const field = (label: string) => [...host.querySelectorAll("label")].find((l) => l.textContent?.includes(label))?.querySelector("input")?.value;
const count = () => q<HTMLInputElement>("reading-snap_count");
const fill = async () => {
  for (const [id, value] of [["slow_thermolysis_duration", "1.85"], ["slow_thermolysis_intensity", "35"], ["snap_duration", "0.033"], ["snap_intensity", "62"], ["snap_count", "3"], ["displayed_el", "12"]]) await enter(q(`reading-${id}`), value);
};
const edit = () => press(q("edit-area-chin"));
const save = () => press(q("save-treatment-area"));
const stored = () => Object.keys(sessionStorage).filter((k) => k.startsWith("hone:block-draft:"));
const saveVisit = async () => {
  let out: SectionResult[] | null = null;
  await act(async () => { out = await visit!.saveVisit(); });
  return (out as SectionResult[] | null)!.map((r) => r.outcome.status);
};
const nothingWritten = () => {
  for (const fn of [area.updateTreatmentAreaWithEntryAction, area.createTreatmentAreaWithEntryAction, convert.convertAreaToMultiplexAction, machineActions.recordBlockMachineIdentityAction, machineActions.recordSetupSubmissionAction]) expect(fn).not.toHaveBeenCalled();
};

beforeEach(() => {
  sessionStorage.clear();
  vi.clearAllMocks();
  box.ctx = CTX;
  area.updateTreatmentAreaWithEntryAction.mockResolvedValue({ ok: true });
  convert.convertAreaToMultiplexAction.mockResolvedValue({ ok: true, newBlockId: "n1" });
});
afterEach(close);

describe.each(["new", "current"] as const)("switching a saved area to MultiPlex in the %s view", (view) => {
  const start = async () => {
    await open([chin], {}, view);
    await edit();
    await enter(modality(), "Multiplex");
  };

  it("shows the MultiPlex readings in the same form and writes nothing; Save converts once with them", async () => {
    await start();
    expect(modality().value).toBe("Multiplex");
    expect(count()).not.toBeNull();
    expect(host.querySelectorAll("[data-focus-editor]")).toHaveLength(1);
    nothingWritten();
    await fill();
    expect(q("machine-reading-save"), "one Save button does the whole switch").toBeNull();
    await save();
    expect(host.textContent).not.toContain("typed machine settings that are not saved");
    expect([...host.querySelectorAll("[role=alert]")].map((e) => e.textContent)).toEqual([]);
    expect(convert.convertAreaToMultiplexAction).toHaveBeenCalledTimes(1);
    const sent = convert.convertAreaToMultiplexAction.mock.calls[0][0];
    expect(sent).toMatchObject({ blockId: "chin", multiplexDeviceId: "unit-pur", expectedUpdatedAt: saved.updated_at, legacyPassIds: ["p1"], shared: { readings: { comments: "First note", hairsTreated: 12 } } });
    expect(sent.initialSetup.groups[0].readings).toContainEqual(expect.objectContaining({ fieldKey: "snap_count", value: { kind: "value", value: 3 } }));
    expect(area.updateTreatmentAreaWithEntryAction).not.toHaveBeenCalled();
    expect(host.querySelector("[data-focus-editor]")).toBeNull();
    expect(stored()).toEqual([]);
  });

  it("Save visit converts it too, on the choice alone", async () => {
    await start();
    expect(await saveVisit()).toEqual(["saved"]);
    expect(convert.convertAreaToMultiplexAction).toHaveBeenCalledTimes(1);
  });

  it("leaving MultiPlex clears its machine choice: the settings are back, nothing is unsaved, and Save is the ordinary edit", async () => {
    await start();
    await enter(modality(), "Picoflash");
    expect([field("Thermolysis duration"), field("Thermolysis intensity")]).toEqual(["0.08", "40"]);
    expect(count()).toBeNull();
    expect(stored()).toEqual([]);
    expect(await saveVisit()).toEqual(["nothing"]);
    nothingWritten();
    await enter(notes(), "Changed note");
    await save();
    expect(convert.convertAreaToMultiplexAction).not.toHaveBeenCalled();
    expect(area.updateTreatmentAreaWithEntryAction.mock.calls[0][0]).toMatchObject({ mode: "thermo", apilusModality: "Picoflash", energyLevel: 10, readings: { comments: "Changed note", thermolysisIntensityPercent: 40 } });
  });
});

describe("a kept draft of an area in the middle of the switch", () => {
  const reload = async () => {
    await close();
    await open();
  };

  it("comes back whole: choose MultiPlex, Restore, and Save converts with the readings", async () => {
    await open();
    await edit();
    await enter(modality(), "Multiplex");
    await fill();
    await enter(notes(), "Typed while switching");
    await reload();
    expect(q("area-section-chin")!.dataset.editing).toBe("true");
    expect(modality().value, "the saved area is still what it was").toBe("Picoflash");
    expect(q("kept-block-draft-readings")!.dataset.fit).toBe("choose");
    await enter(modality(), "Multiplex");
    expect(q("kept-block-draft-readings")!.dataset.fit).toBe("fits");
    expect(count()!.value).toBe("");
    await save();
    nothingWritten();
    await press(q("kept-block-draft-restore"));
    expect([count()!.value, notes().value, modality().value]).toEqual(["3", "Typed while switching", "Multiplex"]);
    nothingWritten();
    await save();
    const sent = convert.convertAreaToMultiplexAction.mock.calls[0][0];
    expect(sent.shared.readings.comments).toBe("Typed while switching");
    expect(sent.initialSetup.groups[0].readings).toHaveLength(6);
    expect(stored()).toEqual([]);
  });

  it("leaving MultiPlex after that Restore brings the area's own settings back", async () => {
    await open();
    await edit();
    await enter(modality(), "Multiplex");
    await enter(count(), "3");
    await reload();
    await enter(modality(), "Multiplex");
    await press(q("kept-block-draft-restore"));
    await enter(modality(), "Picoflash");
    expect([field("Thermolysis duration"), field("Thermolysis intensity")]).toEqual(["0.08", "40"]);
  });

  it("restored as text without the switch, it never empties the area's Thermolysis settings, and says MultiPlex is not chosen", async () => {
    await open();
    await edit();
    await enter(notes(), "Typed while switching");
    await enter(modality(), "Multiplex");
    await reload();
    expect(q("kept-block-draft-readings")).toBeNull();
    await press(q("kept-block-draft-restore"));
    expect([field("Thermolysis duration"), field("Thermolysis intensity"), modality().value, notes().value]).toEqual(["0.08", "40", "Picoflash", "Typed while switching"]);
    expect(q("kept-block-draft-restored")!.textContent).toContain("MultiPlex is not chosen. Choose it again to switch this area.");
    await save();
    expect(area.updateTreatmentAreaWithEntryAction.mock.calls[0][0]).toMatchObject({ mode: "thermo", readings: { thermolysisIntensityPercent: 40, comments: "Typed while switching" } });
  });

  it.each(["new", "current"] as const)("in the %s view, a switch whose second step failed shows its Finish offer after the reload, and the kept readings wait behind Edit", async (view) => {
    await open([chin], {}, view);
    await edit();
    await enter(modality(), "Multiplex");
    await fill();
    await close();
    const twin = { ...chin, id: "n1", sort_order: 3, mode: null, apilus_modality: null, energy_level: null, machine_profile_id: XCELL_PUR_PROFILE_ID, studio_machine_id: "unit-pur", machine_mode_key: "multiplex", electrolysis_entries: [] };
    await open([chin, twin], { convertClaims: [{ oldId: "chin", newId: "n1", generation: 1 }], convertClaimsOk: true }, view);
    expect(q("area-section-chin")!.dataset.editing).toBe("false");
    expect(q("multiplex-convert-pending-finish")).not.toBeNull();
    expect(stored()).toHaveLength(1);
    await edit();
    expect(q("kept-block-draft-readings")).not.toBeNull();
  });

  it("Discard forgets it and leaves the area as it is", async () => {
    await open();
    await edit();
    await enter(modality(), "Multiplex");
    await enter(count(), "3");
    await reload();
    await press(q("kept-block-draft-discard"));
    await press(q("confirm-dialog-confirm"));
    expect([stored(), modality().value]).toEqual([[], "Picoflash"]);
    nothingWritten();
  });
});

describe("an area that is MultiPlex by its saved label only", () => {
  const labelled = { ...chin, apilus_modality: "Multiplex" };

  it("opened and not touched it is not unsaved: another area can be opened, and nothing is written", async () => {
    await open([labelled, lip]);
    await edit();
    expect(modality().value).toBe("Multiplex");
    expect(await saveVisit()).toEqual(["nothing"]);
    await press(q("edit-area-lip"));
    expect(q("area-section-chin")!.dataset.editing).toBe("false");
    expect(q("area-section-lip")!.dataset.editing).toBe("true");
    expect(stored()).toEqual([]);
    nothingWritten();
  });

  it("a note kept over a reload is saved with the area's own settings, not with empty ones", async () => {
    await open([labelled]);
    await edit();
    await enter(notes(), "Label note");
    await close();
    await open([labelled]);
    await press(q("kept-block-draft-restore"));
    await save();
    expect(area.updateTreatmentAreaWithEntryAction.mock.calls[0][0]).toMatchObject({ mode: "thermo", apilusModality: "Multiplex", energyLevel: 10, readings: { comments: "Label note", thermolysisIntensityPercent: 40 } });
  });
});

describe("what the leave question says after a machine was picked by hand", () => {
  const ask = async () => {
    const link = document.body.appendChild(document.createElement("a"));
    link.href = "/clients/c1";
    await press(link);
    link.remove();
    return document.querySelector('[data-testid="confirm-dialog"]')?.textContent ?? "";
  };

  it("kept text is not called lost, and only the machine is to be chosen again", async () => {
    await open([]);
    await enter(notes(), "Synthetic note");
    expect(await ask()).not.toMatch(/choose the machine again/);
    await press(q("confirm-dialog-cancel"));
    await press(q("machine-first-open"));
    await enter(q("machine-select"), "legacy:xcell");
    expect(q<HTMLSelectElement>("machine-select")!.value).toBe("legacy:xcell");
    const text = await ask();
    expect(text).toMatch(/This tab keeps them until you come back.*choose the machine again/);
    expect(text).not.toMatch(/will be lost/);
  });

  it("while a save is unanswered the text is not called kept", async () => {
    await open([]);
    await enter(notes(), "Synthetic note");
    await press(q("machine-first-open"));
    await enter(q("machine-select"), "legacy:xcell");
    area.createTreatmentAreaWithEntryAction.mockReturnValue(new Promise(() => undefined));
    await press([...host.querySelectorAll("button")].find((b) => b.textContent === "Upper lip"));
    await save();
    expect(area.createTreatmentAreaWithEntryAction).toHaveBeenCalledTimes(1);
    expect(await ask()).toMatch(/will be lost/);
  });

  it("a machine picked with nothing typed is not kept, so it is called lost", async () => {
    await open([]);
    await press(q("machine-first-open"));
    await enter(q("machine-select"), "legacy:xcell");
    expect(stored()).toEqual([]);
    expect(await ask()).toMatch(/will be lost/);
  });
});
