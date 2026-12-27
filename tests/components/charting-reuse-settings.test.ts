// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({ loadMachines: vi.fn(), history: vi.fn(), readings: vi.fn(), pair: vi.fn(), missing: new Error("unrecognized action") }));
vi.mock("next/navigation", () => ({
  unstable_isUnrecognizedActionError: (e: unknown) => e === actions.missing,
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/clients/c1/sessions/s1",
}));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions", () => ({
  loadMachineSetupContext: actions.loadMachines, readingsForBlockAction: actions.history,
  readingsForCopyBlockAction: actions.readings, readingsForBlockPairAction: actions.pair,
  rememberMachineSelectionAction: vi.fn(async () => ({ ok: true })), clearMachineSelectionAction: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/block-actions", async (orig) => Object.fromEntries(Object.keys(await orig<Record<string, unknown>>()).map((k) => [k, vi.fn(async () => ({ ok: true }))])));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/actions", async (orig) => Object.fromEntries(Object.keys(await orig<Record<string, unknown>>()).map((k) => [k, vi.fn(async () => ({ ok: true }))])));
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { ChartingViewContext } from "@/components/charting-view-context";
import { SessionBlocksView } from "@/app/(app)/clients/[id]/sessions/[sessionId]/session-blocks-view";
import type { MachineSetupContext } from "@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions";
import * as blockActions from "@/app/(app)/clients/[id]/sessions/[sessionId]/block-actions";
import * as entryActions from "@/app/(app)/clients/[id]/sessions/[sessionId]/actions";
import { MACHINE_CATALOGUE } from "@/lib/machines/catalogue";
import { extraReuseProfiles, SYNTHETIC_SINGLE_PROBE } from "@/lib/machines/synthetic-profile";
import { LEGACY_MACHINE_PROFILE_ID } from "@/lib/machines/legacy-machine";
import { currentProfile } from "@/lib/machines/profile-contract";
import { NO_PERSISTENCE } from "@/lib/machines/selection-store";
import { XCELL_PUR_PROFILE_ID } from "@/lib/machines/xcell-pur";
import { getProbeOptionsFor } from "@/lib/probes";
import { ReuseActions } from "@/app/(app)/clients/[id]/sessions/[sessionId]/reuse-actions";
import { recordedForReuse, reuseSources } from "@/lib/sessions/reuse-settings";
import { saved } from "./charting-v11-batch-e.fixture";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView = vi.fn();

const pass = (id: string, minute: number, over: object = {}) => ({
  id, block_id: "lip", created_at: `2026-12-13T10:${minute}:00Z`, deleted_at: null, area: "Upper lip", areas: null, mode: "thermo", apilus_modality: null, energy_level: null,
  intensity: null, duration_seconds: null, thermolysis_intensity_percent: 57, thermolysis_duration_seconds: 0.08, galvanic_ma: null, galvanic_duration_seconds: null,
  units_of_lye: null, pulse_count: 1, pulse_delay_seconds: null, hairs_treated: 165, observation_chips: [], comments: null, ...over,
});
const lip = {
  ...saved, id: "lip", sort_order: 1, primary_area: "Upper lip", side: null, structured_areas: [{ area: "Upper lip", laterality: "midline" }], mode: "thermo", apilus_modality: "PicoFlash",
  energy_level: 42, minutes_performed: 20, machine_profile_id: LEGACY_MACHINE_PROFILE_ID, probe_lot_number: "LOT-OLD",
  electrolysis_entries: [pass("p1", 10), pass("p2", 20, { thermolysis_duration_seconds: 0.1, thermolysis_intensity_percent: 61 })],
};
const chin = { ...saved, id: "chin", sort_order: 2, structured_areas: [{ area: "Chin", laterality: "midline" }], mode: "blend", energy_level: 8, electrolysis_entries: [pass("p3", 30, { block_id: "chin", area: "Chin", mode: "blend", galvanic_ma: 0.6, units_of_lye: 4 })] };
const native = { ...saved, id: "neck", sort_order: 3, primary_area: "Neck", structured_areas: [{ area: "Neck", laterality: "left" }], mode: null, energy_level: null, studio_machine_id: "unit-1", machine_profile_id: XCELL_PUR_PROFILE_ID, machine_mode_key: "multiplex", electrolysis_entries: [] };
const reading = (stageKey: string | null, fieldKey: string, value: number, nativeUnit: string, decimals: number) => ({
  blockId: "neck", captureId: "cap", revision: 1, deviceId: "unit-1", profileId: XCELL_PUR_PROFILE_ID, profileVersion: currentProfile(MACHINE_CATALOGUE, XCELL_PUR_PROFILE_ID)!.version,
  modeKey: "multiplex", groupKey: "g1", channels: [], stageKey, fieldKey, nativeUnit, decimals, value: { kind: "value", value }, observationSource: "practitioner-entered", recordedAt: "2026-12-13T10:00:00Z",
});
const multiplex = [
  reading("slow_thermolysis", "slow_thermolysis_duration", 1.85, "s", 2), reading("slow_thermolysis", "slow_thermolysis_intensity", 35, "%", 0),
  reading("snap", "snap_duration", 0.033, "s", 3), reading("snap", "snap_intensity", 62, "%", 0), reading("snap", "snap_count", 3, "count", 0), reading(null, "displayed_el", 12, "device-display", 0),
];
const unit = { deviceId: "unit-1", studioId: "studio", profileId: XCELL_PUR_PROFILE_ID, profileVersion: 1, displayName: "xCell Pur room 1", installedOptions: [], retiredAt: null };
const context = {
  scope: { studioId: "studio", practitionerId: "owner" }, devices: [unit], inventoryReason: null, rolloutNotice: null, remembered: null, rememberedUnavailable: null,
  persistence: NO_PERSISTENCE, catalogue: [...MACHINE_CATALOGUE], canManageMachines: true, priorSetup: [], recordedSetup: [], priorSetupUnavailable: false, recordedSetupUnavailable: false,
  unitNames: {}, suggestedMachine: null, clientLastMachine: null, restoredSelection: null, legacyMachine: { profileId: LEGACY_MACHINE_PROFILE_ID, label: "Apilus xCell Pur" }, multiplexRoute: null, defaultMachine: null,
} as unknown as MachineSetupContext;

let host: HTMLElement;
let root: ReturnType<typeof createRoot>;
const show = (blocks: unknown[], more: object = {}) => act(async () => root.render(h(ChartingViewContext.Provider, { value: { view: "new", setView: vi.fn(), notice: null } },
  h(SessionBlocksView as never, { sessionId: "s1", clientId: "c1", blocks, orphanEntries: [], nativeUnitNames: { "unit-1": "xCell Pur room 1" }, nativeReadings: { neck: { readings: multiplex, unavailable: false } }, ...more } as never))));
const byId = <E extends HTMLElement = HTMLElement>(id: string) => document.querySelector<E>(`[data-testid="${id}"]`);
const button = (id: string) => byId<HTMLButtonElement>(id)!;
const press = (el: Element | null | undefined) => act(async () => { (el as HTMLElement).click(); });
const choices = () => [...document.querySelectorAll<HTMLButtonElement>('[data-testid="reuse-choice"]')];
const field = (label: string) => [...host.querySelectorAll("label")].find((l) => l.textContent?.includes(label))!.querySelector("input")!;
const type = (el: Element, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
});
const pressed = () => [...host.querySelector("[data-focus-editor]")!.querySelectorAll('button[aria-pressed="true"]')].map((b) => b.textContent!.trim());
const note = () => host.querySelector("[data-copy-note]")?.textContent ?? null;
const answer = (text: string) => press([...byId("confirm-dialog")!.querySelectorAll("button")].find((b) => b.textContent!.includes(text)));
const nothingSaved = () => {
  for (const fn of [...Object.values(blockActions), ...Object.values(entryActions)]) if (typeof fn === "function" && "mock" in fn) expect(fn).not.toHaveBeenCalled();
};

beforeEach(() => {
  vi.clearAllMocks();
  actions.loadMachines.mockResolvedValue(context);
  actions.pair.mockReset();
  actions.readings.mockReset().mockResolvedValue({ ok: true, readings: multiplex, unitNames: { "unit-1": "xCell Pur room 1" } });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  window.history.replaceState(null, "", "/");
});

describe("Copy last visit and Reuse settings in the editor's header", () => {
  it("are both there on a first visit, disabled, each with its reason", async () => {
    await show([]);
    expect([button("copy-last-visit").disabled, button("reuse-settings").disabled]).toEqual([true, true]);
    expect(byId("reuse-unavailable")!.textContent).toBe("There is no earlier visit to copy. Nothing is recorded in this visit yet.");
    for (const id of ["copy-last-visit", "reuse-settings"]) expect(document.getElementById(button(id).getAttribute("aria-describedby")!)).toBe(byId("reuse-unavailable"));
  });

  it("say so when the last visit could not be loaded, instead of claiming there was none", async () => {
    await show([lip], { lastVisit: "unavailable" });
    expect(button("copy-last-visit").disabled).toBe(true);
    expect(byId("reuse-unavailable")!.textContent).toBe("The last visit could not be loaded. Reload to try again.");
  });

  it("offer every recorded block and pass of this visit, with area, modality and energy level", async () => {
    await show([lip, chin, native]);
    await press(button("reuse-settings"));
    expect(choices().map((c) => c.firstElementChild!.textContent)).toEqual([
      "Midline Upper lip, pass 1 · PicoFlash · EL 42", "Midline Upper lip, pass 2 · PicoFlash · EL 42", "Midline Chin · Blend · EL 8", "Left Neck · MultiPlex · EL 12",
    ]);
    expect(choices()[0].textContent).toContain("0.08 s · 57% · 1 pulse");
    expect(choices()[3].textContent).toContain("Slow 1.85 s · 35% · Flash 0.033 s · 62% · 3 pulses");
    nothingSaved();
  });

  it("copy an older pass, keep what was entered for this treatment, clear the lot and save nothing", async () => {
    await show([lip, chin]);
    await press([...host.querySelectorAll("button")].find((b) => b.textContent!.trim() === "Jawline"));
    await type(byId("additional-notes")!, "Typed first.");
    await type(field("Minutes"), "7");
    await press(button("reuse-settings"));
    await press(choices()[0]);
    expect(byId("confirm-dialog")).toBeNull();
    expect([field("Thermolysis duration").value, field("Thermolysis intensity").value]).toEqual(["0.08", "57"]);
    expect(pressed()).toEqual(expect.arrayContaining(["Jawline"]));
    expect(byId<HTMLTextAreaElement>("additional-notes")!.value).toBe("Typed first.");
    expect(field("Minutes").value).toBe("7");
    expect(host.querySelector("[data-focus-editor]")!.innerHTML).not.toContain("LOT-OLD");
    expect(note()).toBe("Settings copied from Midline Upper lip, pass 1. Check the readings. Not saved yet.");
    nothingSaved();
  });

  it("ask before they replace settings that were entered, and change nothing when the answer is no", async () => {
    await show([lip, chin]);
    await press(button("reuse-settings"));
    await press(choices()[0]);
    await press(button("reuse-settings"));
    await press(choices()[1]);
    expect(byId("confirm-dialog")!.textContent).toContain("Replace these settings?");
    expect(byId("confirm-dialog")!.textContent).toContain("Your areas, observations, notes, minutes and hairs stay.");
    await answer("Cancel");
    expect(field("Thermolysis duration").value).toBe("0.08");
    await press(button("reuse-settings"));
    await press(choices()[1]);
    await answer("Copy settings");
    expect([field("Thermolysis duration").value, field("Thermolysis intensity").value]).toEqual(["0.1", "61"]);
    nothingSaved();
  });

  it("copy a MultiPlex block with its machine, mode and readings", async () => {
    await show([native]);
    await press(button("reuse-settings"));
    await press(choices()[0]);
    expect(byId<HTMLSelectElement>("machine-select")!.value).toBe("unit-1");
    expect(byId<HTMLInputElement>("reading-slow_thermolysis_duration")!.value).toBe("1.85");
    expect(byId<HTMLInputElement>("reading-snap_count")!.value).toBe("3");
    nothingSaved();
  });
});

describe("Copy last visit", () => {
  const lastVisit = (blocks: unknown[]) => ({ sessionId: "s0", startedAt: "2026-12-01T10:00:00Z", recorded: recordedForReuse(blocks as never) });

  const previousNeck = { ...native, id: "previous", structured_areas: [{ area: "Neck", laterality: "right" }] };
  const lastNeck = { lastVisit: lastVisit([previousNeck]) };
  const fivePulses = {
    ok: true, unitNames: { "unit-1": "xCell Pur room 1" },
    readings: multiplex.map((r) => ({
      ...r, blockId: previousNeck.id, value: r.fieldKey === "snap_count" ? { kind: "value", value: 5 } : r.value,
    })),
  };
  const selectMachine = (value: string) => act(async () => {
    const machine = byId<HTMLSelectElement>("machine-select")!;
    machine.value = value;
    expect(machine.value).toBe(value);
    machine.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const pulses = () => byId<HTMLInputElement>("reading-snap_count")?.value;
  const chooseLeftNeck = async () => {
    await press(button("reuse-settings"));
    await press(choices()[0]);
  };

  const saveArea = async () => {
    nothingSaved();
    const create = vi.mocked(blockActions.createTreatmentAreaWithEntryAction);
    create.mockResolvedValueOnce({ ok: false, error: "Save rejected", unresolved: false });
    await press([...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Jawline"));
    await press(button("save-treatment-area"));
    expect(create).toHaveBeenCalledTimes(1);
    return create.mock.calls[0][0];
  };

  it("preserves a native machine choice without readings while its details load", async () => {
    const reply = Promise.withResolvers<unknown>();
    const details = Promise.withResolvers<MachineSetupContext>();
    actions.readings.mockReturnValueOnce(reply.promise);
    actions.loadMachines.mockReturnValue(details.promise);
    await show([{ ...native, studio_machine_id: "unit-2" }], {
      ...lastNeck, nativeUnitNames: { "unit-2": "Room B" },
      nativeReadings: { neck: { readings: [], unavailable: false } },
    });
    await press(button("copy-last-visit"));
    await chooseLeftNeck();
    expect(note()).toContain("Left Neck");
    expect(actions.loadMachines).toHaveBeenCalled();
    expect(pulses()).toBeUndefined();
    await act(async () => reply.resolve(fivePulses));
    expect(byId("confirm-dialog")?.textContent ?? "").toContain("Replace these settings?");
    await answer("Cancel");
    await act(async () => details.resolve({
      ...context, devices: [...context.devices, { ...context.devices[0], deviceId: "unit-2", displayName: "Room B" }],
    }));
    expect(byId<HTMLSelectElement>("machine-select")!.value).toBe("unit-2");
    expect(pulses()).toBe("");
    expect(note()).toContain("Left Neck");
    nothingSaved();
  });

  it("copies immediately over an untouched machine default", async () => {
    actions.loadMachines.mockResolvedValue({ ...context, legacyMachine: null, defaultMachine: { kind: "native", deviceId: "unit-1" } });
    actions.readings.mockResolvedValueOnce(fivePulses);
    await show([], lastNeck);
    await press(button("machine-first-open"));
    expect(byId<HTMLSelectElement>("machine-select")!.value).toBe("unit-1");
    expect(pulses()).toBe("");
    await press(button("copy-last-visit"));
    expect(byId("confirm-dialog")).toBeNull();
    expect(pulses()).toBe("5");
    nothingSaved();
  });

  it.each([["Cancel", "3", "Left Neck"], ["Copy settings", "5", "Right Neck"]])(
    "asks before replacing a native choice while machine details load and honors %s",
    async (answerLabel, expected, area) => {
      const reply = Promise.withResolvers<unknown>();
      const details = Promise.withResolvers<MachineSetupContext>();
      actions.readings.mockReturnValueOnce(reply.promise);
      actions.loadMachines.mockReturnValue(details.promise);
      await show([native], lastNeck);
      await press(button("copy-last-visit"));
      await chooseLeftNeck();
      expect(actions.loadMachines).toHaveBeenCalled();
      expect(pulses()).toBeUndefined();
      await act(async () => reply.resolve(fivePulses));
      expect(byId("confirm-dialog")?.textContent ?? "").toContain("Replace these settings?");
      await answer(answerLabel);
      await act(async () => details.resolve(context));
      expect(pulses()).toBe(expected);
      expect(note()).toContain(area);
      nothingSaved();
    },
  );

  it("shows and submits only the confirmed source readings for the same machine and mode", async () => {
    actions.readings.mockResolvedValueOnce(fivePulses);
    await show([native], lastNeck);
    await chooseLeftNeck();
    expect(pulses()).toBe("3");
    await press(button("copy-last-visit"));
    expect(byId("confirm-dialog")?.textContent ?? "").toContain("5 pulses");
    await answer("Copy settings");
    expect(note()).toContain("Right Neck");
    expect(pulses()).toBe("5");
    const sent = await saveArea();
    expect(sent.machineIdentity).toEqual({ machineId: "unit-1", profileId: null, modeKey: "multiplex" });
    expect(sent.initialSetup).toMatchObject({ machineId: "unit-1", modeKey: "multiplex" });
    expect(sent.initialSetup?.groups.flatMap((g) => g.readings).filter((r) => r.fieldKey === "snap_count"))
      .toEqual([expect.objectContaining({ stageKey: "snap", value: { kind: "value", value: 5 } })]);
    expect(pulses()).toBe("5");
  });

  const fourPulses = fivePulses.readings.map((r) =>
    r.fieldKey === "snap_count" ? { ...r, value: { kind: "value", value: 4 } } : r);
  const laterCapture = (overrides: Partial<typeof fivePulses.readings[number]>) =>
    fivePulses.readings.map((r) => ({
      ...r, captureId: "later", groupKey: "g2", recordedAt: "2026-12-14T10:00:00Z", ...overrides,
    }));

  const cardReadings = (extra: readonly (typeof fourPulses[number] | typeof historicalUL)[]) => ({
    nativeReadings: { neck: { readings: [...fourPulses, ...extra].map((r) => ({ ...r, blockId: native.id })), unavailable: false } },
  });
  const historicalUL = { ...reading(null, "displayed_ul", 17, "device-display", 0), value: { kind: "text", value: "17" } };
  const foreign = laterCapture({ deviceId: "unit-2" });

  it.each([
    ["a different unit", foreign, "5 pulses", false],
    ["a retired field", [historicalUL], "UL 17", true],
  ] as const)("reviews the settings before direct Reuse of a card showing %s", async (_, extra, recorded, chartFinished) => {
    await show([native], { ...cardReadings(extra), chartFinished });
    expect(byId("recorded-readings-neck")!.textContent).toContain(recorded);
    const review = byId("reuse-area-neck")!;
    await press(review);
    expect(pulses()).toBeUndefined();
    expect(note()).toBeNull();
    const details = review.closest("details")!;
    expect(details.open).toBe(true);
    expect(details.textContent).toContain("xCell Pur room 1");
    expect(details.textContent).toContain("4 pulses");
    expect(details.textContent).not.toContain(recorded);
    await press(review);
    expect(details.open).toBe(false);
    expect(pulses()).toBeUndefined();
    nothingSaved();
    await press(review);
    await press(details.querySelector("button"));
    expect(pulses()).toBe("4");
    expect(byId("reading-displayed_ul")).toBeNull();
    expect(byId("recorded-readings-neck")!.textContent).toContain(recorded);
    const sent = await saveArea();
    expect(sent.machineIdentity).toMatchObject({ machineId: "unit-1", modeKey: "multiplex" });
    const submitted = sent.initialSetup?.groups.flatMap((g) => g.readings);
    expect(submitted?.filter((r) => r.fieldKey === "snap_count").map((r) => r.value)).toEqual([{ kind: "value", value: 4 }]);
    expect(submitted?.some((r) => r.fieldKey === "displayed_ul")).toBe(false);
  });

  it.each(["chooser", "replacement"])("focuses the unavailable reason when a refresh removes the last Reuse source during a %s", async (step) => {
    await show([native]);
    if (step === "replacement") await press(byId("reuse-area-neck"));
    const opener = button("reuse-settings");
    opener.focus();
    await press(opener);
    expect(document.activeElement).toBe(choices()[0]);
    if (step === "replacement") {
      await press(choices()[0]);
      expect(document.activeElement).toBe(button("confirm-dialog-confirm"));
    }

    await show([]);
    expect(byId("confirm-dialog")).toBeNull();
    expect(button("reuse-settings").disabled).toBe(true);
    const reason = byId("reuse-unavailable")!;
    expect(reason.textContent).toContain("Nothing is recorded in this visit yet.");
    expect(document.activeElement).toBe(reason);
    expect(reason.tabIndex).toBe(-1);
    if (step === "replacement") expect(pulses()).toBe("3");
    nothingSaved();
  });

  it("leaves focus with the editor when a refresh withdraws the Reuse chooser", async () => {
    await show([native]);
    const opener = button("reuse-settings");
    opener.focus();
    await press(opener);
    const notes = byId("additional-notes")!;
    notes.focus();
    expect(document.activeElement).toBe(notes);
    await show([]);
    expect(byId("confirm-dialog")).toBeNull();
    expect(document.activeElement).toBe(notes);
    nothingSaved();
  });

  it.each(["removed", "changed", "unavailable"])("dismisses a Reuse chooser when a treatment is %s", async (change) => {
    await show([chin, native], cardReadings(foreign));
    const opener = button("reuse-settings");
    opener.focus();
    await press(opener);
    const neck = choices().find((c) => c.textContent?.includes("Left Neck"))!;
    expect(neck.textContent).toContain("4 pulses");
    if (change === "removed") await show([chin]);
    else await show([chin, native], change === "unavailable" ? { nativeReadings: {} } : {});
    expect(byId("confirm-dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
    await show([chin, native], cardReadings(foreign));
    expect(byId("confirm-dialog")).toBeNull();
    await press(neck);
    expect(pulses()).toBeUndefined();
    expect(note()).toBeNull();
    nothingSaved();
  });

  it.each([
    ["card", "removed"], ["card", "unavailable"], ["card", "changed"],
    ["chooser", "removed"], ["chooser", "unavailable"], ["chooser", "changed"],
    ["chooser", "new capture"], ["chooser", "new practitioner"],
  ])("withdraws a pending %s replacement on refresh (%s) and keeps the unsaved draft", async (via, change) => {
    await show([chin, native], cardReadings(foreign));
    await press(byId("reuse-area-chin"));
    await type(byId("additional-notes")!, "Still editing.");
    if (via === "card") {
      await press(byId("reuse-area-neck"));
      const opener = byId("reuse-area-neck")!.closest("details")!.querySelector("button")!;
      opener.focus();
      await press(opener);
    } else {
      await press(button("reuse-settings"));
      await press(choices().find((c) => c.textContent?.includes("Left Neck")));
    }
    const confirm = button("confirm-dialog-confirm");
    expect(byId("confirm-dialog")!.textContent).toContain("4 pulses");
    if (change === "removed") await show([chin]);
    if (change === "unavailable") await show([chin, native], { nativeReadings: {} });
    if (change === "changed") await show([chin, native]);
    if (change === "new practitioner") await show([chin, native], { ...cardReadings(foreign), draftScope: "p2:studio" });
    if (change === "new capture") {
      const updated = cardReadings(foreign);
      for (const r of updated.nativeReadings.neck.readings) if (r.deviceId === unit.deviceId) r.captureId = "recaptured";
      await show([chin, native], updated);
    }
    expect(byId("confirm-dialog")).toBeNull();
    if (via === "card" && change === "removed") expect(document.activeElement).toBe(button("reuse-settings"));
    await press(confirm);
    expect(field("Galvanic mA").value).toBe("0.6");
    expect(note()).toContain("Chin");
    expect(pulses()).toBeUndefined();
    if (change === "changed") {
      await press(button("reuse-settings"));
      await press(choices().find((c) => c.textContent?.includes("Left Neck")));
      expect(byId("confirm-dialog")!.textContent).toContain("3 pulses");
      await answer("Copy settings");
      expect(pulses()).toBe("3");
    }
    await show([chin, native], cardReadings(foreign));
    expect(byId("confirm-dialog")).toBeNull();
    expect(byId<HTMLTextAreaElement>("additional-notes")!.value).toBe("Still editing.");
    expect(actions.pair).not.toHaveBeenCalled();
    expect(actions.readings).not.toHaveBeenCalled();
    nothingSaved();
  });

  it("keeps an equivalent Reuse chooser and a selected treatment through unrelated updates until Cancel", async () => {
    await show([chin, native], { ...lastNeck, ...cardReadings(foreign) });
    await press(byId("reuse-area-chin"));
    await press(button("reuse-settings"));
    const focused = document.activeElement;
    await show(structuredClone([chin, native]), { ...structuredClone(lastNeck), ...cardReadings(foreign) });
    expect(document.activeElement).toBe(focused);
    await press(choices().find((c) => c.textContent?.includes("Left Neck")));
    const confirm = button("confirm-dialog-confirm");
    await show([lip, chin, native], { ...lastNeck, ...cardReadings(foreign) });
    expect(document.activeElement).toBe(confirm);
    expect(byId("confirm-dialog")!.textContent).toContain("4 pulses");
    await answer("Cancel");
    expect(field("Galvanic mA").value).toBe("0.6");
    expect(actions.readings).not.toHaveBeenCalled();
    nothingSaved();
  });

  it("keeps last-visit choices and confirmation independent of a refresh to the current visit", async () => {
    const prior = { lastVisit: lastVisit([native, lip]) };
    await show([chin, native], { ...prior, ...cardReadings(foreign) });
    await press(byId("reuse-area-chin"));
    await press(button("copy-last-visit"));
    await show([chin], prior);
    await press(choices().find((c) => c.textContent?.includes("Left Neck")));
    await show([chin, native], { ...prior, nativeReadings: {} });
    expect(byId("confirm-dialog")!.textContent).toContain("3 pulses");
    await answer("Copy settings");
    expect(pulses()).toBe("3");
    expect(actions.readings).toHaveBeenCalledTimes(1);
    expect(actions.pair).not.toHaveBeenCalled();
    nothingSaved();
  });

  it("withdraws a pending Reuse replacement during Save, even if Save is rejected", async () => {
    const create = vi.mocked(blockActions.createTreatmentAreaWithEntryAction);
    const save = Promise.withResolvers<Awaited<ReturnType<typeof create>>>();
    create.mockReturnValueOnce(save.promise);
    await show([chin, native]);
    await press(byId("reuse-area-chin"));
    await press([...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Jawline"));
    await press(byId("reuse-area-neck"));
    expect(byId("confirm-dialog")!.textContent).toContain("3 pulses");
    await press(button("save-treatment-area"));
    const during = byId("confirm-dialog");
    await act(async () => save.resolve({ ok: false, error: "Save rejected", unresolved: false }));
    expect(during).toBeNull();
    expect(byId("confirm-dialog")).toBeNull();
    expect(field("Galvanic mA").value).toBe("0.6");
    expect(pressed()).toContain("Jawline");
    expect(create).toHaveBeenCalledTimes(1);
    create.mockClear();
    nothingSaved();
  });

  it("keeps the existing replacement prompt after reviewing a mixed card", async () => {
    await show([chin, native], cardReadings(foreign));
    await press(byId("reuse-area-chin"));
    await press(byId("reuse-area-neck"));
    expect(byId("confirm-dialog")).toBeNull();
    await press(byId("reuse-area-neck")!.closest("details")!.querySelector("button"));
    expect(byId("confirm-dialog")!.textContent).toContain("4 pulses");
    await answer("Cancel");
    expect(field("Galvanic mA").value).toBe("0.6");
    nothingSaved();
  });

  it("withdraws a direct review if a refresh leaves only readings from another machine", async () => {
    await show([native], cardReadings(foreign));
    await press(byId("reuse-area-neck"));
    expect(byId("reuse-area-neck")!.closest("details")?.open).toBe(true);
    const readings = foreign.map((r) => ({ ...r, blockId: native.id }));
    await show([native], { nativeReadings: { neck: { readings, unavailable: false } } });
    expect(button("reuse-area-neck").disabled).toBe(true);
    expect(host.textContent).not.toContain("4 pulses");
    await press(button("reuse-area-neck"));
    expect(note()).toBeNull();
    nothingSaved();
  });

  it("reuses a matching native card immediately without loading the last visit", async () => {
    await show([native], cardReadings([]));
    await press(byId("reuse-area-neck"));
    expect(pulses()).toBe("4");
    expect(actions.readings).not.toHaveBeenCalled();
    expect(actions.pair).not.toHaveBeenCalled();
    nothingSaved();
  });

  it.each(["Reuse", "Copy"] as const)("%s warns when only absent readings remain after exclusions", async (action) => {
    const absent = multiplex.map((r) => ({ ...r, value: { kind: "absent", reason: "not-legible" } }));
    const readings = [...absent, historicalUL];
    await show([chin, native], { ...lastNeck, nativeReadings: { neck: { readings, unavailable: false } } });
    await press(byId("reuse-area-chin"));
    if (action === "Reuse") {
      await press(byId("reuse-area-neck"));
      const review = byId("reuse-area-neck")!.closest("details")!;
      expect(review.textContent).toContain("Enter the readings again");
      await press(review.querySelector("button"));
    } else {
      actions.readings.mockResolvedValueOnce({ ...fivePulses, readings: readings.map((r) => ({ ...r, blockId: previousNeck.id })) });
      await press(button("copy-last-visit"));
    }
    const prompt = byId("confirm-dialog")!.textContent;
    expect(prompt).toContain("Enter the readings again");
    expect(prompt).toContain("current readings and probe lot are cleared");
    if (action === "Reuse") {
      await answer("Cancel");
      expect(field("Galvanic mA").value).toBe("0.6");
    } else {
      await answer("Copy settings");
      expect(note()).toContain("could not be copied");
    }
    expect(byId("recorded-readings-neck")!.textContent).toContain("UL 17");
    nothingSaved();
  });

  it("shows retired readings only in the recorded history, including when copying the last visit", async () => {
    actions.readings.mockResolvedValueOnce({ ...fivePulses, readings: [...fourPulses, { ...historicalUL, blockId: previousNeck.id }] });
    await show([native], { ...lastNeck, ...cardReadings([historicalUL]) });
    await press(button("reuse-settings"));
    expect(choices()[0].textContent).toContain("4 pulses");
    expect(choices()[0].textContent).not.toContain("UL 17");
    await press(choices()[0]);
    await press(button("copy-last-visit"));
    const preview = byId("confirm-dialog")!.textContent;
    expect(preview).toContain("4 pulses");
    expect(preview).not.toContain("UL 17");
    await answer("Cancel");
    expect(byId("recorded-readings-neck")!.textContent).toContain("UL 17");
    nothingSaved();
  });

  it.each([
    ["no other capture", []],
    ["another unit", laterCapture({ deviceId: "unit-2" })],
    ["another profile", laterCapture({ profileId: "dectro-apilus:senior-3g" })],
    ["another version", laterCapture({ profileVersion: unit.profileVersion + 1 })],
    ["another mode", laterCapture({ modeKey: "flash" })],
  ] as const)("previews, applies and submits the same capture with %s", async (_, newer) => {
    actions.readings.mockResolvedValueOnce({ ...fivePulses, readings: [...fourPulses, ...newer] });
    await show([native], lastNeck);
    await chooseLeftNeck();
    await press(button("copy-last-visit"));
    const preview = byId("confirm-dialog")!.textContent;
    expect(preview).toContain("4 pulses");
    expect(preview).not.toContain("5 pulses");
    await answer("Copy settings");
    expect(pulses()).toBe("4");
    const sent = await saveArea();
    expect(sent.machineIdentity).toMatchObject({ machineId: "unit-1", modeKey: "multiplex" });
    expect(sent.initialSetup?.groups.map((g) => g.readings.find((r) => r.fieldKey === "snap_count")?.value))
      .toEqual([{ kind: "value", value: 4 }]);
  });

  it("keeps all matching groups even when the newest capture is from another unit", async () => {
    const second = laterCapture({ captureId: "second", recordedAt: "2026-12-13T11:00:00Z" });
    const foreign = laterCapture({ deviceId: "unit-2", groupKey: "g3" });
    actions.readings.mockResolvedValueOnce({ ...fivePulses, readings: [...fourPulses, ...second, ...foreign] });
    await show([native], lastNeck);
    await chooseLeftNeck();
    await press(button("copy-last-visit"));
    expect(byId("confirm-dialog")!.textContent).toMatch(/g1 .*Pulse count 4.*g2 .*Pulse count 5/);
    await answer("Copy settings");
    expect(["g1", "g2"].map((id) => byId<HTMLInputElement>(`reading-${id}-snap_count`)!.value)).toEqual(["4", "5"]);
    const sent = await saveArea();
    expect(sent.initialSetup?.groups.map((g) => g.readings.find((r) => r.fieldKey === "snap_count")?.value))
      .toEqual([{ kind: "value", value: 4 }, { kind: "value", value: 5 }]);
  });

  it.each(["copy", "reuse"] as const)("offers a runtime-only machine for %s only when enabled", async (action) => {
    const profile = SYNTHETIC_SINGLE_PROBE;
    const block = { ...native, machine_profile_id: profile.profileId, machine_mode_key: "blend" };
    const previous = { ...block, id: "previous" };
    const capture = { ...reading(null, "current", 0.45, "mA", 2), profileId: profile.profileId, profileVersion: profile.version, modeKey: "blend" };
    const data = { nativeReadings: { neck: { readings: [capture], unavailable: false } }, lastVisit: lastVisit([previous]) };
    actions.loadMachines.mockResolvedValue({
      ...context, catalogue: [...MACHINE_CATALOGUE, profile],
      devices: [{ ...unit, profileId: profile.profileId, profileVersion: profile.version }],
    });
    actions.readings.mockResolvedValue({ ok: true, readings: [{ ...capture, blockId: previous.id }], unitNames: {} });
    const open = () => press(button(action === "copy" ? "copy-last-visit" : "reuse-settings"));
    await show([block], data);
    await open();
    expect(choices().map((c) => c.disabled)).toEqual([true]);
    await answer("Cancel");
    const local = { NODE_ENV: "test", HONE_SYNTHETIC_MACHINE_PROFILE: "1", NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:64821" } as const;
    expect(extraReuseProfiles("studio", { ...local, VERCEL: "1" })).toBeUndefined();
    await show([block], { ...data, extraReuseProfiles: extraReuseProfiles("studio", local) });
    await open();
    if (action === "reuse") {
      expect(choices().map((c) => c.disabled)).toEqual([false]);
      await press(choices()[0]);
    }
    expect(byId<HTMLInputElement>("reading-current")?.value).toBe("0.45");
    nothingSaved();
  });

  it("disables a history with no matching machine instead of guessing or caching it", async () => {
    actions.readings.mockResolvedValueOnce({ ...fivePulses, readings: laterCapture({ deviceId: "unit-2" }) })
      .mockResolvedValueOnce(fivePulses);
    await show([native], lastNeck);
    await chooseLeftNeck();
    await press(button("copy-last-visit"));
    expect(choices().map((c) => c.disabled)).toEqual([true]);
    expect(choices()[0].textContent).not.toContain("5 pulses");
    expect(choices()[0].textContent).toContain("The readings do not match this machine or mode.");
    expect(choices()[0].textContent).not.toContain("Reload");
    await answer("Cancel");
    expect(pulses()).toBe("3");
    await press(button("copy-last-visit"));
    expect(actions.readings).toHaveBeenCalledTimes(2);
    expect(byId("confirm-dialog")!.textContent).toContain("5 pulses");
    await answer("Cancel");
    expect(pulses()).toBe("3");
    nothingSaved();
  });

  it("asks before replacing a draft parked by clearing the machine and keeps it on cancel", async () => {
    actions.readings.mockResolvedValueOnce(fivePulses);
    actions.loadMachines.mockResolvedValue({ ...context, legacyMachine: null });
    await show([], lastNeck);
    await press(button("machine-first-open"));
    await selectMachine("unit-1");
    await type(byId("reading-snap_count")!, "4");
    await selectMachine("");
    expect(pulses()).toBeUndefined();
    await press(button("copy-last-visit"));
    expect(byId("confirm-dialog")?.textContent ?? "").toContain("Replace these settings?");
    await answer("Cancel");
    await selectMachine("unit-1");
    expect(pulses()).toBe("4");
    nothingSaved();
  });

  it("keeps other units and modes parked and restores subsequent edits after a confirmed copy", async () => {
    const senior = { ...unit, deviceId: "senior", profileId: "dectro-apilus:senior-3g", profileVersion: 3, displayName: "Senior room" };
    actions.loadMachines.mockResolvedValue({ ...context, legacyMachine: null, devices: [unit, senior] });
    actions.readings.mockResolvedValueOnce(fivePulses);
    await show([native], lastNeck);
    await chooseLeftNeck();
    const firstInput = () => byId("machine-setting-draft")!.querySelector<HTMLInputElement>('input[type="number"]')!;
    await selectMachine("senior");
    await press(button("machine-mode-flash"));
    await type(firstInput(), "11");
    await press(button("machine-mode-microflash"));
    await type(firstInput(), "22");
    await selectMachine("unit-1");
    expect(pulses()).toBe("3");
    await press(button("copy-last-visit"));
    await answer("Copy settings");
    expect(pulses()).toBe("5");
    await type(byId("reading-snap_count")!, "6");
    await selectMachine("senior");
    await press(button("machine-mode-flash"));
    expect(firstInput().value).toBe("11");
    await press(button("machine-mode-microflash"));
    expect(firstInput().value).toBe("22");
    await selectMachine("unit-1");
    expect(pulses()).toBe("6");
    nothingSaved();
  });

  it.each(["compatible", "incompatible", "edited"] as const)("restores only the current draft after another reuse (%s copy)", async (kind) => {
    actions.loadMachines.mockResolvedValue({ ...context, legacyMachine: null });
    actions.readings.mockResolvedValueOnce(kind === "compatible" ? fivePulses : {
      ...fivePulses, readings: fivePulses.readings.map((r) => ({ ...r, profileVersion: r.profileVersion + 1 })),
    });
    await show([native, chin], lastNeck);
    await chooseLeftNeck();
    expect(pulses()).toBe("3");
    await press(button("copy-last-visit"));
    if (kind !== "compatible") {
      expect(byId("confirm-dialog")!.textContent).not.toContain("5 pulses");
      expect(byId("confirm-dialog")!.textContent).toContain("Enter the readings again");
      await answer("Cancel");
      expect(pulses()).toBe("3");
      await press(button("copy-last-visit"));
    }
    await answer("Copy settings");
    if (kind !== "compatible") {
      expect(note()).toContain("Readings from Right Neck could not be copied");
      expect(host.textContent).toContain("The source settings could not be applied");
    }
    expect(pulses()).toBe(kind === "compatible" ? "5" : "");
    nothingSaved();
    if (kind === "edited") await type(byId("reading-snap_count")!, "6");
    await press(button("reuse-settings"));
    await press(choices().find((choice) => choice.textContent?.includes("Chin")));
    await answer("Copy settings");
    expect(note()).toContain("Chin");
    await selectMachine("unit-1");
    expect(pulses()).toBe({ compatible: "5", incompatible: "", edited: "6" }[kind]);
    nothingSaved();
    if (kind === "incompatible") {
      const sent = await saveArea();
      expect(sent.machineIdentity).toMatchObject({ machineId: "unit-1", modeKey: "multiplex" });
      expect(sent.initialSetup).toBeNull();
    }
  });

  it("copies the only treatment of the last visit at once, into an unsaved draft", async () => {
    await show([], { lastVisit: lastVisit([chin]) });
    await press(button("copy-last-visit"));
    expect(byId("confirm-dialog")).toBeNull();
    expect(pressed()).toContain("Blend");
    expect(note()).toContain("Settings copied from Midline Chin.");
    expect(actions.readings).not.toHaveBeenCalled();
    nothingSaved();
  });

  it("lets the practitioner choose when the last visit had several, and reads machine settings only then", async () => {
    await show([], { lastVisit: lastVisit([lip, native]) });
    expect(actions.readings).not.toHaveBeenCalled();
    await press(button("copy-last-visit"));
    expect(actions.readings).toHaveBeenCalledWith({ blockId: "neck", clientId: "c1", sessionId: "s0" });
    expect(choices().map((c) => c.firstElementChild!.textContent)).toEqual(["Midline Upper lip, pass 1 · PicoFlash · EL 42", "Midline Upper lip, pass 2 · PicoFlash · EL 42", "Left Neck · MultiPlex · EL 12"]);
    await press(choices()[2]);
    expect(byId<HTMLInputElement>("reading-snap_duration")!.value).toBe("0.033");
    nothingSaved();
  });

  const right = { ...native, id: "right", structured_areas: [{ area: "Neck", laterality: "right" }], studio_machine_id: "unit-2" };
  const success = (blockId: string, deviceId: string, el: number) => ({
    ok: true,
    readings: multiplex.map((r) => ({ ...r, blockId, deviceId, value: r.fieldKey === "displayed_el" ? { kind: "value", value: el } : r.value })),
    unitNames: { [deviceId]: deviceId },
  });
  const leftRead = success("neck", "unit-1", 12);
  const rightRead = success("right", "unit-2", 23);

  it("loads pairs on demand, keeps the recorded order across machines and passes, and reuses a complete result", async () => {
    actions.pair.mockResolvedValueOnce({ right: rightRead, neck: leftRead });
    await show([], { lastVisit: lastVisit([native, lip, right]) });
    expect(actions.pair).not.toHaveBeenCalled();
    for (let click = 0; click < 2; click++) {
      await press(button("copy-last-visit"));
      expect(choices().map((c) => c.firstElementChild!.textContent)).toEqual([
        "Left Neck · MultiPlex · EL 12", "Midline Upper lip, pass 1 · PicoFlash · EL 42",
        "Midline Upper lip, pass 2 · PicoFlash · EL 42", "Right Neck · MultiPlex · EL 23",
      ]);
      await answer("Cancel");
    }
    expect(actions.pair).toHaveBeenCalledExactlyOnceWith({ blockIds: ["neck", "right"], clientId: "c1", sessionId: "s0" });
    expect(actions.readings).not.toHaveBeenCalled();
    nothingSaved();
  });

  it.each([{ ok: false, refused: "access" }, { ok: true, readings: [], unitNames: {} }, rightRead])(
    "keeps a failed, empty or misbound choice unavailable until a complete retry", async (bad) => {
      actions.pair.mockResolvedValueOnce({ neck: bad, right: rightRead }).mockResolvedValueOnce({ neck: leftRead, right: rightRead });
      await show([], { lastVisit: lastVisit([native, right]) });
      await press(button("copy-last-visit"));
      expect(choices().map((c) => c.disabled)).toEqual([true, false]);
      expect(choices()[1].textContent).toContain("EL 23");
      await answer("Cancel");
      await press(button("copy-last-visit"));
      expect(choices().map((c) => c.disabled)).toEqual([false, false]);
      expect(actions.pair).toHaveBeenCalledTimes(2);
      expect(actions.readings).not.toHaveBeenCalled();
    },
  );

  const previous = lastVisit([native, right]);
  const current = { lastVisit: previous, draftScope: "p1:studio1" };
  const changed = [
    { change: "visit", props: { lastVisit: { ...previous, sessionId: "older", startedAt: "2026-11-15T10:00:00Z" } } },
    { change: "recorded blocks", props: { lastVisit: lastVisit([right, native]) } },
    { change: "client", props: { clientId: "c2" } },
    { change: "current session", props: { sessionId: "s2" } },
    { change: "practitioner", props: { draftScope: "p2:studio1" } },
    { change: "studio", props: { draftScope: "p1:studio2" } },
  ];
  const refreshed = { neck: success("neck", "unit-1", 45), right: success("right", "unit-2", 56) };
  const energies = () => choices().map((c) => c.textContent?.match(/EL (\d+)/)?.[1]);

  const third = { ...native, id: "third" };
  const three = { ...current, lastVisit: lastVisit([native, right, third]) };
  const five = { ...current, lastVisit: lastVisit([native, right, third, { ...right, id: "fourth" }, { ...native, id: "fifth" }]) };

  it.each(["source", "client", "practitioner", "studio", "unmount"])(
    "stops scheduling pairs and the odd single after a Copy scope change (%s)", async (change) => {
      const first = Promise.withResolvers<unknown>();
      actions.pair.mockReturnValueOnce(first.promise);
      await show([], five);
      await type(byId("additional-notes")!, "Still editing.");
      await press(button("copy-last-visit"));
      expect(actions.pair).toHaveBeenCalledTimes(1);
      if (change === "unmount") await act(async () => root.render(null));
      if (change === "source") await show([], current);
      if (change === "client") await show([], { ...five, clientId: "c2" });
      if (change === "practitioner") await show([], { ...five, draftScope: "p2:studio1" });
      if (change === "studio") await show([], { ...five, draftScope: "p1:studio2" });
      await act(async () => first.resolve({ neck: leftRead, right: rightRead }));
      expect(actions.pair).toHaveBeenCalledTimes(1);
      expect(actions.readings).not.toHaveBeenCalled();
      expect(byId("confirm-dialog")).toBeNull();
      if (change !== "unmount") expect(byId<HTMLTextAreaElement>("additional-notes")!.value).toBe("Still editing.");
      nothingSaved();
    },
  );

  it.each([new Error("reply lost"), actions.missing])("does not start a retired fallback after %s", async (failure) => {
    const first = Promise.withResolvers<unknown>();
    actions.pair.mockReturnValueOnce(first.promise);
    await show([], five);
    await press(button("copy-last-visit"));
    expect(actions.pair).toHaveBeenCalledTimes(1);
    await show([], { ...five, draftScope: "p2:studio2" });
    await act(async () => first.reject(failure));
    expect(actions.readings).not.toHaveBeenCalled();
    expect(actions.history).not.toHaveBeenCalled();
    expect(byId("confirm-dialog")).toBeNull();
    nothingSaved();
  });

  it.each(["switch", "dismiss", "reopen", "active"])("checks for a reader between fallback singles (%s)", async (change) => {
    const sibling = Promise.withResolvers<unknown>();
    actions.pair.mockRejectedValueOnce(new Error("reply lost")).mockResolvedValueOnce(refreshed);
    const fresh = success("third", "unit-1", 67);
    actions.readings.mockReturnValueOnce(sibling.promise).mockResolvedValue(fresh);
    await show([chin], three);
    await press(button("copy-last-visit"));
    expect(actions.readings).toHaveBeenCalledExactlyOnceWith({ blockId: "right", clientId: "c1", sessionId: "s0" });
    if (change === "switch") await show([chin], { ...three, sessionId: "s2" });
    if (change === "dismiss" || change === "reopen") await press(button("cancel-treatment-area"));
    if (change === "reopen") {
      await press(button("add-settings-block-cta"));
      await press(button("copy-last-visit"));
      expect(energies()).toEqual(["45", "56", "67"]);
    }
    await act(async () => sibling.resolve(rightRead));
    const keepReading = change === "active" || change === "reopen";
    expect(actions.readings.mock.calls.map(([args]) => args.blockId)).toEqual(keepReading ? ["right", "third"] : ["right"]);
    if (change === "active") expect(energies()).toEqual([undefined, "23", "67"]);
    else if (change === "reopen") expect(energies()).toEqual(["45", "56", "67"]);
    else expect(byId("confirm-dialog")).toBeNull();
    expect(actions.history).not.toHaveBeenCalled();
    nothingSaved();
  });

  it.each(["complete", "refused"])("a dismissed Copy cannot replace a newer %s result on reopen", async (state) => {
    const first = Promise.withResolvers<unknown>();
    actions.pair.mockReturnValueOnce(first.promise).mockResolvedValueOnce(state === "complete" ? refreshed : null)
      .mockResolvedValueOnce(refreshed);
    await show([chin], current);
    await press(button("copy-last-visit"));
    await press(button("cancel-treatment-area"));
    await press(button("add-settings-block-cta"));
    await press(button("copy-last-visit"));
    expect(energies()).toEqual(state === "complete" ? ["45", "56"] : [undefined, undefined]);
    await act(async () => first.resolve({ neck: leftRead, right: rightRead }));
    await answer("Cancel");
    await press(button("copy-last-visit"));
    expect(energies()).toEqual(["45", "56"]);
    expect(actions.pair).toHaveBeenCalledTimes(state === "complete" ? 2 : 3);
    nothingSaved();
  });

  it("keeps a complete late result reusable after closing and reopening the same editor", async () => {
    const first = Promise.withResolvers<unknown>();
    actions.pair.mockReturnValueOnce(first.promise);
    actions.readings.mockResolvedValueOnce(success("third", "unit-1", 34));
    await show([chin], three);
    await press(button("copy-last-visit"));
    await press(button("cancel-treatment-area"));
    await act(async () => first.resolve({ neck: leftRead, right: rightRead }));
    expect(byId("confirm-dialog")).toBeNull();
    await press(button("add-settings-block-cta"));
    await press(button("copy-last-visit"));
    expect(energies()).toEqual(["12", "23", "34"]);
    expect(actions.pair).toHaveBeenCalledTimes(1);
    expect(actions.readings).toHaveBeenCalledTimes(1);
    nothingSaved();
  });

  it.each(changed)("drops a complete cache when the $change changes", async ({ change, props }) => {
    actions.pair.mockResolvedValueOnce({ neck: leftRead, right: rightRead }).mockResolvedValueOnce(refreshed);
    await show([], current);
    await press(button("copy-last-visit"));
    expect(energies()).toEqual(["12", "23"]);
    await answer("Cancel");
    await show([], { ...current, ...props });
    await press(button("copy-last-visit"));
    expect(energies()).toEqual(change === "recorded blocks" ? ["56", "45"] : ["45", "56"]);
    expect(actions.pair).toHaveBeenCalledTimes(2);
    nothingSaved();
  });

  it.each(changed)("ignores a pending success across a change of $change without losing the draft", async ({ change, props }) => {
    const old = Promise.withResolvers<unknown>();
    actions.pair.mockReturnValueOnce(old.promise).mockResolvedValueOnce(refreshed);
    await show([], current);
    await type(byId("additional-notes")!, "Keep typing");
    await press(button("copy-last-visit"));
    expect(button("copy-last-visit").disabled).toBe(true);
    await show([], { ...current, ...props });
    await act(async () => old.resolve({ neck: leftRead, right: rightRead }));
    expect(byId("confirm-dialog")).toBeNull();
    await press(button("copy-last-visit"));
    expect(energies()).toEqual(change === "recorded blocks" ? ["56", "45"] : ["45", "56"]);
    expect(byId<HTMLTextAreaElement>("additional-notes")!.value).toBe("Keep typing");
    nothingSaved();
  });

  it("keeps the new request pending when an older visit returns during its load", async () => {
    const old = Promise.withResolvers<unknown>();
    const fresh = Promise.withResolvers<unknown>();
    actions.pair.mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise);
    await show([], current);
    await press(button("copy-last-visit"));
    await show([], { ...current, lastVisit: { ...previous, sessionId: "another" } });
    await press(button("copy-last-visit"));
    expect(actions.pair).toHaveBeenLastCalledWith({ clientId: "c1", sessionId: "another", blockIds: ["neck", "right"] });
    await act(async () => old.resolve({ neck: leftRead, right: rightRead }));
    expect(button("copy-last-visit").disabled).toBe(true);
    expect(byId("confirm-dialog")).toBeNull();
    await act(async () => fresh.resolve(refreshed));
    expect(energies()).toEqual(["45", "56"]);
    await answer("Cancel");
    await press(button("copy-last-visit"));
    expect(energies()).toEqual(["45", "56"]);
    expect(actions.pair).toHaveBeenCalledTimes(2);
  });

  it("closes stale choices and replacement prompts without resetting entered settings", async () => {
    actions.pair.mockResolvedValueOnce({ neck: leftRead, right: rightRead }).mockResolvedValueOnce(refreshed);
    await show([lip], current);
    await press(button("reuse-settings"));
    await press(choices()[0]);
    await press(button("copy-last-visit"));
    expect(energies()).toEqual(["12", "23"]);
    await show([lip], { ...current, draftScope: "p2:studio1" });
    expect(byId("confirm-dialog")).toBeNull();
    await press(button("copy-last-visit"));
    await press(choices()[1]);
    expect(byId("confirm-dialog")!.textContent).toContain("Replace these settings?");
    await show([lip], { ...current, lastVisit: null });
    expect(byId("confirm-dialog")).toBeNull();
    expect(field("Thermolysis duration").value).toBe("0.08");
    nothingSaved();
  });

  it("asks before replacing a probe chosen during a single read and preserves the lot on cancel", async () => {
    const reply = Promise.withResolvers<unknown>();
    actions.readings.mockReturnValueOnce(reply.promise);
    await show([], { lastVisit: lastVisit([native]) });
    await press(button("copy-last-visit"));
    const probe = getProbeOptionsFor("Ballet", "Gold")[0];
    for (const label of [probe.brand, probe.material, probe.label]) {
      await press([...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === label));
    }
    const lot = () => byId<HTMLInputElement>("probe-lot-input")!.value;
    await type(byId("probe-lot-input")!, "SYN-17");
    expect(lot()).toBe("SYN-17");
    await act(async () => reply.resolve(leftRead));
    expect(byId("confirm-dialog")?.textContent).toContain("Replace these settings?");
    await answer("Cancel");
    expect(lot()).toBe("SYN-17");
    expect(byId("probe-change")).not.toBeNull();
    expect(note()).toBeNull();
    await press(button("copy-last-visit"));
    await answer("Copy settings");
    expect(byId<HTMLInputElement>("reading-snap_count")!.value).toBe("3");
    expect(lot()).toBe("");
    expect(actions.readings).toHaveBeenCalledTimes(1);
    nothingSaved();
  });

  it("does not apply a late single or open a replacement prompt during a save", async () => {
    const reply = Promise.withResolvers<unknown>();
    const create = vi.mocked(blockActions.createTreatmentAreaWithEntryAction);
    const save = Promise.withResolvers<Awaited<ReturnType<typeof create>>>();
    create.mockReturnValueOnce(save.promise);
    actions.readings.mockReturnValueOnce(reply.promise);
    await show([], { lastVisit: lastVisit([native]) });
    await press(button("copy-last-visit"));
    await press([...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Jawline"));
    await press(button("save-treatment-area"));
    expect(create).toHaveBeenCalledTimes(1);
    await act(async () => reply.resolve(leftRead));
    const during = { disabled: button("copy-last-visit").disabled, copied: note(), dialog: byId("confirm-dialog") };
    await act(async () => save.resolve({ ok: false, error: "Save rejected", unresolved: false }));
    expect(during).toEqual({ disabled: true, copied: null, dialog: null });
    expect(note()).toBeNull();
    expect(byId("reading-snap_count")).toBeNull();
    expect(pressed()).toContain("Jawline");
    expect(create).toHaveBeenCalledTimes(1);
    create.mockClear();
    nothingSaved();
  });

  it("leaves a newer in-visit choice in place while the last visit finishes loading", async () => {
    const reply = Promise.withResolvers<unknown>();
    actions.readings.mockReturnValueOnce(reply.promise);
    await show([lip], { lastVisit: lastVisit([native]) });
    await press(button("copy-last-visit"));
    await press(button("reuse-settings"));
    await act(async () => reply.resolve(leftRead));
    expect(choices()).toHaveLength(2);
    expect(note()).toBeNull();
    await press(choices()[0]);
    expect(field("Thermolysis intensity").value).toBe("57");
    nothingSaved();
  });

  it("uses the current copy handler when the editor is still empty on completion", async () => {
    const sources = reuseSources(lastVisit([chin]).recorded, {}, {});
    const reply = Promise.withResolvers<typeof sources>();
    const last = {
      scope: { clientId: "c1", sessionId: "s1", draftScope: null },
      sources: [], load: () => reply.promise, startedAt: null, none: null, bringAll: null,
    };
    const onAsk = vi.fn();
    const render = (onCopy: () => void) => act(async () => root.render(h(ReuseActions, {
      visit: [], visitNone: null, last, held: false, entered: false, asked: null, onAsk, onCopy,
    })));
    const old = vi.fn();
    const currentCopy = vi.fn();
    await render(old);
    await press(button("copy-last-visit"));
    await render(currentCopy);
    await act(async () => reply.resolve(sources));
    expect(currentCopy).toHaveBeenCalledExactlyOnceWith(sources[0]);
    expect(old).not.toHaveBeenCalled();
    expect(onAsk).not.toHaveBeenCalled();
  });

  it("preserves a newly entered intensity until an explicit replacement", async () => {
    const reply = Promise.withResolvers<unknown>();
    actions.readings.mockReturnValueOnce(reply.promise);
    await show([lip], { lastVisit: lastVisit([native]) });
    await press(button("copy-last-visit"));
    await press(button("reuse-settings"));
    await press(choices()[0]);
    await type(field("Thermolysis intensity"), "59");
    await act(async () => reply.resolve(leftRead));
    expect(byId("confirm-dialog")?.textContent).toContain("Replace these settings?");
    await answer("Cancel");
    expect(field("Thermolysis intensity").value).toBe("59");
    expect(byId("reading-snap_count")).toBeNull();
    nothingSaved();
  });

  it("never applies a single pending source automatically after a visit change", async () => {
    const old = Promise.withResolvers<unknown>();
    actions.readings.mockReturnValueOnce(old.promise);
    await show([], { lastVisit: lastVisit([native]) });
    await press(button("copy-last-visit"));
    await show([], { lastVisit: previous });
    await act(async () => old.resolve(leftRead));
    expect(note()).toBeNull();
    expect(byId("confirm-dialog")).toBeNull();
    nothingSaved();
  });

  it("keeps a partial single fallback retryable after the lost pair finishes late", async () => {
    const server = Promise.withResolvers<unknown>();
    const lost = Promise.withResolvers<never>();
    actions.pair.mockImplementationOnce(() => Promise.race([server.promise, lost.promise]))
      .mockResolvedValueOnce({ neck: leftRead, right: rightRead });
    actions.readings.mockResolvedValueOnce(success("right", "unit-2", 34));
    await show([], { lastVisit: lastVisit([native, right]) });
    await press(button("copy-last-visit"));
    expect(button("copy-last-visit").disabled).toBe(true);
    await act(async () => lost.reject(new Error("reply lost")));
    expect(actions.readings).toHaveBeenCalledExactlyOnceWith({ blockId: "right", clientId: "c1", sessionId: "s0" });
    const state = () => choices().map((c) => [c.disabled, c.textContent?.match(/EL (\d+)/)?.[1]]);
    expect(state()).toEqual([[true, undefined], [false, "34"]]);

    await act(async () => server.resolve({ neck: success("neck", "unit-1", 45), right: success("right", "unit-2", 56) }));
    expect(state()).toEqual([[true, undefined], [false, "34"]]);
    await answer("Cancel");
    await press(button("copy-last-visit"));
    expect(actions.pair).toHaveBeenCalledTimes(2);
    expect(state()).toEqual([[false, "12"], [false, "23"]]);
    expect(actions.readings).toHaveBeenCalledTimes(1);
    nothingSaved();
  });

  it("keeps a refused pair unavailable and rechecks on reopening", async () => {
    const refused = { ok: false, refused: "unavailable" };
    actions.pair.mockResolvedValueOnce(null).mockResolvedValueOnce({ neck: refused, right: refused }).mockResolvedValueOnce(refreshed);
    await show([], current);
    for (let click = 0; click < 2; click++) {
      await press(button("copy-last-visit"));
      expect(choices().map((c) => c.disabled)).toEqual([true, true]);
      expect(energies()).toEqual([undefined, undefined]);
      await answer("Cancel");
    }
    await press(button("copy-last-visit"));
    expect(energies()).toEqual(["45", "56"]);
    expect(actions.pair).toHaveBeenCalledTimes(3);
    expect(actions.readings).not.toHaveBeenCalled();
  });

  it.each(["lost request", "lost reply", "timeout"])(
    "after a %s keeps the first unavailable and reads only the remaining blocks individually", async (failure) => {
      const blocks = [native, right, { ...native, id: "third" }, { ...right, id: "fourth" }];
      actions.pair.mockRejectedValueOnce(new Error(failure));
      actions.readings.mockResolvedValueOnce(rightRead).mockRejectedValueOnce(new Error("offline"))
        .mockResolvedValueOnce(success("fourth", "unit-2", 34));
      await show([], { lastVisit: lastVisit(blocks) });
      await press(button("copy-last-visit"));
      expect(choices().map((c) => c.disabled)).toEqual([true, false, true, false]);
      expect(choices()[3].textContent).toContain("EL 34");
      expect(actions.pair).toHaveBeenCalledTimes(1);
      expect(actions.readings.mock.calls).toEqual(["right", "third", "fourth"].map((blockId) => [{ clientId: "c1", sessionId: "s0", blockId }]));
      nothingSaved();
    },
  );

  it("uses checked singles for both blocks when only the pair action is missing", async () => {
    actions.pair.mockRejectedValueOnce(actions.missing);
    actions.readings.mockResolvedValueOnce(leftRead).mockResolvedValueOnce(rightRead);
    await show([], { lastVisit: lastVisit([native, right]) });
    await press(button("copy-last-visit"));
    expect(choices().map((c) => c.disabled)).toEqual([false, false]);
    expect(actions.readings.mock.calls.map(([args]) => args.blockId)).toEqual(["neck", "right"]);
  });

  it("keeps all choices unavailable when neither action is recognized", async () => {
    actions.pair.mockRejectedValueOnce(actions.missing);
    actions.readings.mockRejectedValueOnce(actions.missing);
    actions.history.mockResolvedValueOnce(leftRead);
    await show([], { lastVisit: lastVisit([native, right]) });
    await press(button("copy-last-visit"));
    expect(choices().map((c) => c.disabled)).toEqual([true, true]);
    expect(actions.readings).toHaveBeenCalledTimes(1);
    expect(actions.history).not.toHaveBeenCalled();
  });

  it.each([actions.missing, { ok: false, refused: "unavailable" }])(
    "keeps a missing or refused single disabled without caching it or asking for history", async (failure) => {
      if (failure === actions.missing) actions.readings.mockRejectedValueOnce(failure);
      else actions.readings.mockResolvedValueOnce(failure);
      await show([], { lastVisit: lastVisit([native]) });
      await press(button("copy-last-visit"));
      expect(choices().map((c) => c.disabled)).toEqual([true]);
      expect(choices()[0].textContent).not.toContain("EL 12");
      expect(actions.history).not.toHaveBeenCalled();
      await answer("Cancel");
      await press(button("copy-last-visit"));
      expect(actions.readings).toHaveBeenCalledTimes(2);
      expect(byId<HTMLInputElement>("reading-snap_count")!.value).toBe("3");
      nothingSaved();
    },
  );

  it("waits for one pair at a time and uses a checked single for the odd block", async () => {
    const first = Promise.withResolvers<unknown>();
    actions.pair.mockReturnValueOnce(first.promise).mockResolvedValueOnce({
      third: success("third", "unit-1", 34), fourth: success("fourth", "unit-2", 45),
    });
    actions.readings.mockResolvedValueOnce(success("fifth", "unit-1", 56));
    await show([], { lastVisit: lastVisit([native, right, { ...native, id: "third" }, { ...right, id: "fourth" }, { ...native, id: "fifth" }]) });
    await press(button("copy-last-visit"));
    expect(button("copy-last-visit").disabled).toBe(true);
    expect(actions.pair).toHaveBeenCalledTimes(1);
    expect(actions.readings).not.toHaveBeenCalled();
    await act(async () => first.resolve({ neck: leftRead, right: rightRead }));
    expect(actions.pair.mock.calls.map(([args]) => args.blockIds)).toEqual([["neck", "right"], ["third", "fourth"]]);
    expect(actions.readings).toHaveBeenCalledExactlyOnceWith({ blockId: "fifth", clientId: "c1", sessionId: "s0" });
    expect(choices().map((c) => c.textContent?.match(/EL (\d+)/)?.[1])).toEqual(["12", "23", "34", "45", "56"]);
  });

  it("offers all areas of the last visit, and says so when that could not be checked", async () => {
    const both = { lastVisit: lastVisit([lip, chin]) };
    const words = "All areas of this visit cannot be copied at once right now. Reload to try again.";
    await show([], { ...both, canCopyLastVisit: true });
    await press(button("copy-last-visit"));
    expect([byId("bring-last-visit")?.textContent, byId("bring-last-visit-unavailable")]).toEqual(["Preview all areas from this visit", null]);
    await show([], { ...both, canCopyLastVisit: "unavailable" });
    expect(byId("bring-last-visit")).toBeNull();
    expect(byId("bring-last-visit-unavailable")?.textContent).toBe(words);
    expect(choices().every((c) => !c.disabled), "one treatment can still be copied").toBe(true);
    await show([], both);
    expect([byId("bring-last-visit"), byId("bring-last-visit-unavailable")]).toEqual([null, null]);
  });

  it("does not offer settings that could not be read, and offers them once they can", async () => {
    actions.readings.mockResolvedValueOnce({ ok: false });
    await show([], { lastVisit: lastVisit([native]) });
    await press(button("copy-last-visit"));
    expect([choices().length, choices()[0].disabled]).toEqual([1, true]);
    expect(choices()[0].textContent).toContain("could not be loaded");
    await answer("Cancel");
    await press(button("copy-last-visit"));
    expect(byId<HTMLInputElement>("reading-snap_duration")!.value).toBe("0.033");
  });
});

describe("Reuse beside a recorded treatment", () => {
  it("copies that one, not the newest one", async () => {
    await show([chin, lip]);
    await press(byId("reuse-area-chin"));
    expect(pressed()).toContain("Blend");
    expect(field("Galvanic mA").value).toBe("0.6");
    expect(note()).toContain("Midline Chin");
    nothingSaved();
  });

  it("stands beside each pass when there are several", async () => {
    await show([lip]);
    expect(byId("reuse-area-lip")).toBeNull();
    await press(byId("reuse-pass-p2"));
    expect(field("Thermolysis intensity").value).toBe("61");
  });

  it("opens a new block with the settings on a finished chart", async () => {
    await show([lip, chin], { chartFinished: true });
    expect(host.querySelector("[data-focus-editor]")).toBeNull();
    await press(byId("reuse-area-chin"));
    expect(field("Galvanic mA").value).toBe("0.6");
    expect(note()).toContain("Midline Chin");
    nothingSaved();
  });

  it("asks first when the open block already has settings, and keeps what was typed", async () => {
    await show([lip, chin]);
    await press(byId("reuse-area-chin"));
    await type(byId("additional-notes")!, "Typed on.");
    await press(byId("reuse-pass-p1"));
    expect(byId("confirm-dialog")!.textContent).toContain("Midline Upper lip, pass 1");
    await answer("Copy settings");
    expect(field("Thermolysis duration").value).toBe("0.08");
    expect(byId<HTMLTextAreaElement>("additional-notes")!.value).toBe("Typed on.");
    nothingSaved();
  });
});

describe("while a saved block is corrected", () => {
  it("offers the other blocks only, and copies into the draft without saving", async () => {
    await show([lip, chin]);
    await press(byId("edit-area-chin"));
    await press(button("reuse-settings"));
    expect(choices().map((c) => c.firstElementChild!.textContent)).toEqual(["Midline Upper lip, pass 1 · PicoFlash · EL 42", "Midline Upper lip, pass 2 · PicoFlash · EL 42"]);
    await press(choices()[1]);
    await answer("Copy settings");
    expect(field("Thermolysis intensity").value).toBe("61");
    nothingSaved();
  });

  it("copies nothing into a saved MultiPlex block, whose settings are stored as they are chosen, and says why", async () => {
    await show([lip, native]);
    await press(byId("edit-area-neck"));
    expect([button("copy-last-visit").disabled, button("reuse-settings").disabled]).toEqual([true, true]);
    expect(byId("reuse-unavailable")!.textContent).toContain("Add a new block to reuse others.");
  });
});

describe("while a pass is added", () => {
  it("withdraws a pending direct pass replacement when the source pass disappears", async () => {
    await show([lip, chin]);
    await press(byId("add-pass-lip"));
    await press(button("reuse-settings"));
    await press(choices()[0]);
    await press(byId("reuse-pass-p2"));
    expect(byId("confirm-dialog")!.textContent).toContain("pass 2");
    await show([{ ...lip, electrolysis_entries: [lip.electrolysis_entries[0]] }, chin]);
    expect(byId("confirm-dialog")).toBeNull();
    expect(field("Thermolysis duration").value).toBe("0.08");
    nothingSaved();
  });

  it("copies the readings of an earlier pass and keeps areas, hairs and notes", async () => {
    await show([lip, chin]);
    await press(byId("add-pass-lip"));
    const form = byId("add-pass-form")!;
    expect(form.textContent).toContain("Add pass · Midline Upper lip");
    await type(byId("additional-notes")!, "Second pass.");
    await press(button("reuse-settings"));
    expect(choices().map((c) => c.firstElementChild!.textContent)).toEqual(["Midline Upper lip, pass 1 · PicoFlash · EL 42", "Midline Upper lip, pass 2 · PicoFlash · EL 42"]);
    await press(choices()[1]);
    expect(field("Thermolysis duration").value).toBe("0.1");
    expect(byId<HTMLTextAreaElement>("additional-notes")!.value).toBe("Second pass.");
    nothingSaved();
  });

  it("takes the area of a treatment with one area, says which, and lets another be chosen", async () => {
    const add = vi.mocked(entryActions.addElectrolysisEntryAction);
    add.mockClear();
    await show([lip, chin]);
    await press(byId("add-pass-lip"));
    const form = byId<HTMLFormElement>("add-pass-form")!;
    expect(form.querySelector("[data-pass-area]")!.textContent).toBe("AreaUpper lipChange");
    await act(async () => form.requestSubmit());
    expect(JSON.parse(String((add.mock.calls[0][0] as FormData).get("areas")))).toEqual(["Upper lip"]);
    await press(byId("add-pass-lip"));
    await press(byId("add-pass-change-area"));
    const chips = [...byId("add-pass-form")!.querySelectorAll("button[aria-pressed]")];
    expect(chips.filter((c) => c.getAttribute("aria-pressed") === "true").map((c) => c.textContent)).toEqual(["Upper lip"]);
  });

  it("asks which area was treated when the treatment has several, and saves nothing without an answer", async () => {
    const add = vi.mocked(entryActions.addElectrolysisEntryAction);
    add.mockClear();
    await show([{ ...lip, structured_areas: [{ area: "Upper lip", laterality: "midline" }, { area: "Chin", laterality: "midline" }] }]);
    await press(byId("add-pass-lip"));
    const form = byId<HTMLFormElement>("add-pass-form")!;
    expect(form.querySelector("[data-pass-area]")).toBeNull();
    await act(async () => form.requestSubmit());
    expect(add).not.toHaveBeenCalled();
    expect(form.querySelector('[role="alert"]')!.textContent).toBe("Pick at least one area.");
  });

  it("closes an untouched pass at once, and asks before it throws away an entered one", async () => {
    await show([lip, chin]);
    await press(byId("add-pass-lip"));
    await press(byId("add-pass-close"));
    expect(byId("add-pass-form")).toBeNull();
    await press(byId("add-pass-lip"));
    await type(byId("additional-notes")!, "Second pass.");
    await press(byId("add-pass-close"));
    expect(byId("confirm-dialog")!.textContent).toContain("Discard this pass?");
    await press(byId("confirm-dialog-cancel"));
    expect(byId<HTMLTextAreaElement>("additional-notes")!.value).toBe("Second pass.");
    await press(byId("add-pass-close"));
    await press(byId("confirm-dialog-confirm"));
    expect(byId("add-pass-form")).toBeNull();
    nothingSaved();
  });

  it("keeps an unsaved pass open when another block is opened", async () => {
    await show([lip, chin]);
    await press(byId("add-pass-lip"));
    await type(byId("additional-notes")!, "Second pass.");
    await press(byId("edit-area-chin"));
    expect(byId<HTMLTextAreaElement>("additional-notes")!.value).toBe("Second pass.");
    expect(byId("add-pass-form")!.textContent).toContain("This pass is not saved.");
  });
});
