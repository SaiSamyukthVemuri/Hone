// @vitest-environment jsdom
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/clients/c1/sessions/s1",
}));
const box = vi.hoisted(() => ({ ctx: null as unknown }));
const machine = vi.hoisted(() => ({
  loadMachineSetupContext: vi.fn(async () => box.ctx),
  lookupAreaCreateClaimAction: vi.fn(async () => ({ ok: true, status: "absent" })),
  recordSetupSubmissionAction: vi.fn(),
  readingsForBlockAction: vi.fn(async () => ({ ok: true, readings: [], unitNames: {} })),
  recordBlockMachineIdentityAction: vi.fn(async () => ({ ok: true })),
  rememberMachineSelectionAction: vi.fn(async () => ({ ok: true })),
  clearMachineSelectionAction: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions", () => machine);
const area = vi.hoisted(() => ({
  updateTreatmentAreaWithEntryAction: vi.fn(),
  createTreatmentAreaWithEntryAction: vi.fn(),
  removeSessionAreaAction: vi.fn(),
}));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/block-actions", () => area);
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/actions", async (orig) => Object.fromEntries(Object.keys(await orig<Record<string, unknown>>()).map((k) => [k, vi.fn(async () => ({ ok: true }))])));
import { ChartingViewContext } from "@/components/charting-view-context";
import { SessionBlocksView } from "@/app/(app)/clients/[id]/sessions/[sessionId]/session-blocks-view";
import { APILUS_3G_NATIVE_FIXTURES } from "@/lib/machines/apilus-3g-fixtures";
import { MACHINE_CATALOGUE } from "@/lib/machines/catalogue";
import type { MachineProfile } from "@/lib/machines/profile-contract";
import { SYNTHETIC_DEMO_PROFILE as NEEDLES } from "@/lib/machines/synthetic-profile";
import { endBlockDrafts } from "@/lib/sessions/block-draft-scope";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView = vi.fn();

const [SENIOR, JUNIOR] = APILUS_3G_NATIVE_FIXTURES;
const XCELL = MACHINE_CATALOGUE.find((p) => p.profileId === "dectro-apilus:xcell-pur")!;
const T0 = "2026-11-06T10:00:00.000Z";

const unit = (profile: MachineProfile, deviceId: string, displayName: string) => ({
  deviceId, studioId: "studio-1", profileId: profile.profileId, profileVersion: profile.version, displayName, installedOptions: [], retiredAt: null,
});
const context = (profile: MachineProfile, modeKey: string, over: Record<string, unknown> = {}) => ({
  scope: { studioId: "studio-1", practitionerId: "prac-a" },
  devices: [unit(profile, "unit-1", "Room 1"), unit(profile, "unit-2", "Room 2")],
  inventoryReason: null, rolloutNotice: null, remembered: { deviceId: "unit-1", modeKey }, rememberedUnavailable: null,
  persistence: { kind: "database", persisted: true }, catalogue: [profile], canManageMachines: false, priorSetup: [], recordedSetup: [],
  priorSetupUnavailable: false, recordedSetupUnavailable: false, unitNames: {}, suggestedMachine: null, clientLastMachine: null,
  restoredSelection: null, legacyMachine: null, multiplexRoute: null, defaultMachine: null, ...over,
});
const block = (modeKey: string, over: Record<string, unknown> = {}) => ({
  id: "b1", studio_id: "studio-1", session_id: "s1", sort_order: 1, mode: null, apilus_modality: null, energy_level: null,
  minutes_performed: null, machine_frequency: null, primary_area: "Upper lip", side: "center", custom_area_detail: null,
  probe_key: null, probe_lot_number: null, probe_lot_confirmed: false, block_notes: null, machine_profile_id: null,
  studio_machine_id: "unit-1", machine_mode_key: modeKey, updated_at: T0, deleted_at: null,
  structured_areas: [], electrolysis_entries: [], ...over,
});

let root: Root | null = null;
let host: HTMLElement;
async function open(blocks: unknown[] = [], nativeReadings: unknown = {}) {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root!.render(
    h(ChartingViewContext.Provider, { value: { view: "new", setView: vi.fn(), notice: null } },
      h(SessionBlocksView as never, { sessionId: "s1", clientId: "c1", blocks, nativeReadings, orphanEntries: [], draftScope: "prac-a:studio-1" } as never)),
  ));
}
async function reload(blocks: unknown[] = [], nativeReadings: unknown = {}) {
  await act(async () => root?.unmount());
  host.remove();
  await open(blocks, nativeReadings);
}
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
});
beforeEach(() => {
  sessionStorage.clear();
  vi.clearAllMocks();
  area.createTreatmentAreaWithEntryAction.mockResolvedValue({ ok: true });
  area.updateTreatmentAreaWithEntryAction.mockResolvedValue({ ok: true });
  machine.recordSetupSubmissionAction.mockResolvedValue({ ok: true, captures: 1, written: 3, updatedAt: "2026-11-06T10:05:00.000Z" });
});

const q = <T extends HTMLElement>(id: string) => host.querySelector<T>(`[data-testid="${id}"]`);
const press = (el: HTMLElement | null) => act(async () => el!.click());
const chooseMachine = () => press(q("machine-first-open"));
const value = (id: string) => q<HTMLInputElement>(id)?.value;
async function enter(id: string, text: string) {
  const el = q<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(id)!;
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement : el instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto.prototype, "value")!.set!.call(el, text);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
}
const kept = () => Object.keys(sessionStorage).filter((k) => k.startsWith("hone:block-draft:"));
const wrote = () => [area.createTreatmentAreaWithEntryAction, area.updateTreatmentAreaWithEntryAction, machine.recordSetupSubmissionAction, machine.recordBlockMachineIdentityAction].reduce((n, f) => n + f.mock.calls.length, 0);
const restore = () => press(q("kept-block-draft-restore"));

const CASES = [
  ["Senior 3G MultiPlex", SENIOR, "multiplex", { "reading-warming_time": "4.2", "reading-warming_intensity": "31" }],
  ["Senior 3G Thermo Flash", SENIOR, "flash", { "reading-hf_pulse_time": "0.120", "reading-hf_intensity": "44" }],
  ["Junior 3G Electrolysis", JUNIOR, "electrolysis", { "reading-galvanic_time": "12", "reading-galvanic_current": "0.40" }],
  ["xCell MultiPlex", XCELL, "multiplex", { "reading-displayed_el": "36", "reading-snap_count": "3" }],
] as const;

describe.each(CASES)("unsaved %s readings after a reload", (_, profile, mode, readings) => {
  const enterAll = async () => {
    for (const [id, v] of Object.entries(readings)) await enter(id, v);
  };
  const expectBack = () => {
    for (const [id, v] of Object.entries(readings)) expect(value(id), id).toBe(v);
  };

  it("on a new area: nothing comes back until the same machine and mode are chosen and Restore is pressed, and nothing is saved", async () => {
    box.ctx = context(profile, mode);
    await open();
    await chooseMachine();
    await enterAll();
    await reload();
    expect(q("kept-block-draft-readings")!.dataset.fit).toBe("choose");
    expect(q("kept-block-draft-readings")!.textContent).toContain("Room 1");
    await chooseMachine();
    expect(q("kept-block-draft-readings")!.dataset.fit).toBe("fits");
    for (const id of Object.keys(readings)) expect(value(id), "never filled in by itself").toBe("");
    await restore();
    expectBack();
    expect(q("kept-block-draft")).toBeNull();
    expect(q("kept-block-draft-restored")!.textContent).toMatch(/not saved yet/);
    expect(wrote()).toBe(0);
    await reload();
    expect(q("kept-block-draft"), "still kept until it is saved").not.toBeNull();
  });

  it("the leave dialog says this tab keeps them", async () => {
    box.ctx = context(profile, mode);
    await open();
    await chooseMachine();
    await enterAll();
    const link = document.body.appendChild(document.createElement("a"));
    link.href = "/calendar";
    await act(async () => { link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 })); });
    link.remove();
    expect(kept()).toHaveLength(1);
    expect(q("confirm-dialog")!.textContent).toMatch(/This tab keeps them until you come back/);
    expect(q("confirm-dialog")!.textContent).not.toMatch(/will be lost/);
  });

  it("on a saved area: restored into its reading form, saved only by its own Save", async () => {
    box.ctx = context(profile, mode);
    await open([block(mode)]);
    await press(q("edit-area-b1"));
    await enterAll();
    await reload([block(mode)]);
    expect(q("kept-block-draft-readings")!.dataset.fit).toBe("fits");
    await restore();
    expectBack();
    expect(wrote()).toBe(0);
  });
});

describe("readings that no longer belong are never filled in", () => {
  const start = async () => {
    box.ctx = context(SENIOR, "multiplex");
    await open();
    await chooseMachine();
    await enter("reading-warming_time", "4.2");
    await enter("additional-notes", "Synthetic note");
  };
  const refusedThenRest = async (fit: string) => {
    expect(q("kept-block-draft-readings")!.dataset.fit).toBe(fit);
    expect(q("kept-block-draft-readings")!.textContent, "the value can still be copied").toContain("4.2");
    await restore();
    expect(q("kept-block-draft"), "asked first, nothing dropped yet").not.toBeNull();
    expect(q("confirm-dialog")!.textContent).toContain("without the machine readings");
    await press(q("confirm-dialog-confirm"));
    expect(value("additional-notes")).toBe("Synthetic note");
    expect([...host.querySelectorAll<HTMLInputElement>('[data-testid^="reading-"]')].map((i) => i.value).join("")).toBe("");
    expect(q("kept-block-draft-restored")!.textContent).toMatch(/readings were not put back/);
  };

  it("another unit of the same model", async () => {
    await start();
    box.ctx = context(SENIOR, "multiplex", { remembered: { deviceId: "unit-2", modeKey: "multiplex" } });
    await reload();
    await chooseMachine();
    await refusedThenRest("choose");
  });

  it("another mode on the same unit, until that mode is chosen again", async () => {
    await start();
    box.ctx = context(SENIOR, "flash");
    await reload();
    await chooseMachine();
    expect(q("kept-block-draft-readings")!.dataset.fit).toBe("choose");
    expect(q("kept-block-draft-readings")!.textContent).toContain("MultiPlex");
    await press(q("machine-mode-multiplex"));
    expect(q("kept-block-draft-readings")!.dataset.fit).toBe("fits");
    await restore();
    expect(value("reading-warming_time")).toBe("4.2");
  });

  it("the same unit and mode on a newer profile version", async () => {
    await start();
    box.ctx = context({ ...SENIOR, version: SENIOR.version + 1 }, "multiplex");
    await reload();
    await chooseMachine();
    await refusedThenRest("changed");
  });

  it("a saved area whose chart changed since: shown to copy, no Restore", async () => {
    box.ctx = context(SENIOR, "multiplex");
    await open([block("multiplex")]);
    await press(q("edit-area-b1"));
    await enter("reading-warming_time", "4.2");
    await reload([block("multiplex", { updated_at: "2026-11-06T11:00:00.000Z" })]);
    expect(q("kept-block-draft")!.dataset.restorable).toBe("false");
    expect(q("kept-block-draft-restore")).toBeNull();
    expect(q("kept-block-draft-readings")!.textContent).toContain("4.2");
    expect(value("reading-warming_time")).toBe("");
  });

  it("a saved area that got another capture since", async () => {
    box.ctx = context(SENIOR, "multiplex");
    await open([block("multiplex")]);
    await press(q("edit-area-b1"));
    await enter("reading-warming_time", "4.2");
    box.ctx = context(SENIOR, "multiplex", {
      recordedSetup: [{
        blockId: "b1", captureId: "cap-1", revision: 1, deviceId: "unit-1", profileId: SENIOR.profileId, profileVersion: SENIOR.version, modeKey: "multiplex",
        groupKey: "g1", channels: [], stageKey: "slow_thermolysis", fieldKey: "warming_time", value: { kind: "value", value: 9 }, nativeUnit: "s", decimals: 1, observationSource: null, recordedAt: T0,
      }],
    });
    await reload([block("multiplex")]);
    expect(q("kept-block-draft-readings")!.dataset.fit).toBe("changed");
    expect(q("kept-block-draft-restore"), "only readings were typed, so there is nothing else to restore").toBeNull();
  });
});

describe("setting groups and what ends kept readings", () => {
  it("puts back every setting group with its own channels", async () => {
    box.ctx = context(NEEDLES, "galvanic");
    await open();
    await chooseMachine();
    await enter("reading-current", "120");
    await press(q("setting-group-g1-channel-1"));
    await press(q("setting-group-add"));
    await enter("reading-g2-current", "90");
    await press(q("setting-group-g2-channel-3"));
    await reload();
    await chooseMachine();
    await restore();
    expect([value("reading-g1-current"), value("reading-g2-current")]).toEqual(["120", "90"]);
    const on = [...host.querySelectorAll('[data-testid*="-channel-"][aria-pressed="true"]')].map((b) => (b as HTMLElement).dataset.testid);
    expect(on).toEqual(["setting-group-g1-channel-1", "setting-group-g2-channel-3"]);
  });

  const typed = async () => {
    box.ctx = context(JUNIOR, "electrolysis");
    await open([block("electrolysis")]);
    await press(q("edit-area-b1"));
    await enter("reading-galvanic_time", "12");
    await enter("reading-galvanic_current", "0.40");
    expect(kept()).toHaveLength(1);
  };

  it("saving the readings clears them", async () => {
    await typed();
    await press(q("machine-reading-save"));
    expect(machine.recordSetupSubmissionAction).toHaveBeenCalledTimes(1);
    expect(kept()).toHaveLength(0);
  });

  it("restored readings save through the usual button, once, with the values that came back", async () => {
    await typed();
    await reload([block("electrolysis")]);
    await restore();
    await press(q("machine-reading-save"));
    expect(machine.recordSetupSubmissionAction).toHaveBeenCalledTimes(1);
    const sent = machine.recordSetupSubmissionAction.mock.calls[0][0] as { machineId: string; modeKey: string; groups: Array<{ readings: Array<{ value: { value: number } }> }> };
    expect(sent).toMatchObject({ machineId: "unit-1", modeKey: "electrolysis" });
    expect(sent.groups[0].readings.map((r) => r.value.value)).toEqual([12, 0.4]);
    expect(kept()).toHaveLength(0);
  });

  it("an out-of-range value that was confirmed before the reload has to be confirmed again", async () => {
    const ranged = structuredClone(JUNIOR);
    const field = ranged.modes.find((m) => m.key === "electrolysis")!.fields[0];
    field.ranges = [{ min: 0, max: 10, class: "published-specification", evidence: field.evidence[0] }];
    box.ctx = context(ranged, "electrolysis");
    await open([block("electrolysis")]);
    await press(q("edit-area-b1"));
    await enter("reading-galvanic_time", "12");
    await enter("reading-galvanic_current", "0.40");
    await press(q("range-confirm"));
    expect(q<HTMLButtonElement>("machine-reading-save")!.disabled).toBe(false);
    await reload([block("electrolysis")]);
    await restore();
    expect(value("reading-galvanic_time")).toBe("12");
    expect(q<HTMLInputElement>("range-confirm")!.checked).toBe(false);
    expect(q<HTMLButtonElement>("machine-reading-save")!.disabled).toBe(true);
  });

  it("Discard and sign-out clear them", async () => {
    await typed();
    await reload([block("electrolysis")]);
    await press(q("kept-block-draft-discard"));
    await press(q("confirm-dialog-confirm"));
    expect(kept()).toHaveLength(0);
    expect(value("reading-galvanic_time")).toBe("");
    await enter("reading-galvanic_time", "13");
    expect(kept()).toHaveLength(1);
    endBlockDrafts();
    expect(kept()).toHaveLength(0);
  });

  it("Restore asks before it replaces readings typed since", async () => {
    await typed();
    await reload([block("electrolysis")]);
    await enter("reading-galvanic_time", "99");
    await restore();
    expect(value("reading-galvanic_time")).toBe("99");
    await press(q("confirm-dialog-confirm"));
    expect(value("reading-galvanic_time")).toBe("12");
  });

  it("switching the mode and back after a restore does not bring the old values back", async () => {
    box.ctx = context(SENIOR, "multiplex");
    await open([block("multiplex")]);
    await press(q("edit-area-b1"));
    await enter("reading-warming_time", "4.2");
    await reload([block("multiplex")]);
    await restore();
    await press(q("machine-mode-flash"));
    await press(q("machine-mode-multiplex"));
    expect(value("reading-warming_time")).toBe("");
  });

  describe("a new area whose Save lost its answer", () => {
    const recorded = (amount: number) => ["galvanic_time", "galvanic_current"].map((fieldKey) => ({
      blockId: "b1", captureId: "cap-1", revision: 1, deviceId: "unit-1", profileId: JUNIOR.profileId, profileVersion: JUNIOR.version, modeKey: "electrolysis",
      groupKey: "g1", channels: [], stageKey: null, fieldKey, value: { kind: "value", value: fieldKey === "galvanic_time" ? 12 : amount }, nativeUnit: "s", decimals: 1, observationSource: null, recordedAt: T0,
    }));
    const lose = async () => {
      area.createTreatmentAreaWithEntryAction.mockRejectedValueOnce(new Error("network"));
      box.ctx = context(JUNIOR, "electrolysis");
      await open();
      await chooseMachine();
      await enter("reading-galvanic_time", "12");
      await enter("reading-galvanic_current", "0.40");
      await press(q("save-treatment-area"));
      expect(kept()).toHaveLength(1);
    };
    const inChart = block("electrolysis", { primary_area: null, side: null });

    it("is not offered back when the chart holds the same readings", async () => {
      await lose();
      await reload([inChart], { b1: { readings: recorded(0.4), unavailable: false } });
      expect(q("kept-block-draft")).toBeNull();
      expect(q("add-settings-block-cta")).not.toBeNull();
      expect(kept()).toHaveLength(0);
    });

    it.each([
      ["different readings", { b1: { readings: recorded(0.5), unavailable: false } }],
      ["no readings", {}],
      ["readings that could not be loaded", { b1: { readings: [], unavailable: true } }],
    ])("is shown to copy, never restored beside it, when the chart holds %s", async (_, native) => {
      await lose();
      await reload([inChart], native);
      expect(q("kept-block-draft")!.dataset.restorable).toBe("false");
      expect(q("kept-block-draft-restore")).toBeNull();
      expect(q("kept-block-draft-readings")!.textContent).toContain("0.40");
    });
  });
});
