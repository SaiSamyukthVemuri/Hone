// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/clients/c1/sessions/s1" }));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions", async (orig) => Object.fromEntries(Object.keys(await orig<Record<string, unknown>>()).map((k) => [k, vi.fn(async () => ({ ok: true }))])));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/block-actions", async (orig) => Object.fromEntries(Object.keys(await orig<Record<string, unknown>>()).map((k) => [k, vi.fn(async () => ({ ok: true }))])));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/actions", async (orig) => Object.fromEntries(Object.keys(await orig<Record<string, unknown>>()).map((k) => [k, vi.fn(async () => ({ ok: true }))])));
vi.mock("@/lib/machines/machine-queries", async (orig) => ({ ...(await orig<object>()), listStudioMachines: vi.fn() }));
vi.mock("@/lib/supabase/queries", async (orig) => ({ ...(await orig<object>()), studioHasLegacyMachineHistory: vi.fn() }));
vi.mock("@/lib/machines/xcell-standing", async (orig) => ({ ...(await orig<object>()), readXcellStanding: vi.fn(async () => "used") }));
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { ChartingViewContext } from "@/components/charting-view-context";
import { MachineFirstSetupConnected } from "@/components/machines/machine-first-setup-connected";
import { SessionBlocksView } from "@/app/(app)/clients/[id]/sessions/[sessionId]/session-blocks-view";
import { legacyMachineOffer } from "@/lib/machines/legacy-machine";
import * as blockActions from "@/app/(app)/clients/[id]/sessions/[sessionId]/block-actions";
import * as setupActions from "@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions";
import { listStudioMachines } from "@/lib/machines/machine-queries";
import { readSoleMachine } from "@/lib/machines/sole-machine";
import { catalogueForRuntime } from "@/lib/machines/synthetic-profile";
import { readXcellStanding } from "@/lib/machines/xcell-standing";
import { studioHasLegacyMachineHistory } from "@/lib/supabase/queries";
import { NO_MACHINE_REGISTERED } from "@/lib/machines/owner-input-copy";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const create = vi.mocked(blockActions.createTreatmentAreaWithEntryAction);
const update = vi.mocked(blockActions.updateTreatmentAreaWithEntryAction);
const context = vi.mocked(setupActions.loadMachineSetupContext);
const identityWrite = vi.mocked(setupActions.recordBlockMachineIdentityAction);
const listed = vi.mocked(listStudioMachines);
const history = vi.mocked(studioHasLegacyMachineHistory);
const LEGACY = { profileId: "dectro-apilus:xcell", label: "Apilus xCell Pur" };
const PROFILE = {
  profileId: "fixture:m", version: 1, manufacturer: "Fixture", model: "Mounted", variant: null, availability: "active", verification: "device-confirmed", frequency: { kind: "not-applicable" },
  evidence: [{ id: "p", kind: "studio-device-photo", consultedOn: "2026-10-12", establishes: "A synthetic unit." }], openQuestions: [],
  channels: { count: 1, nativeLabel: "Channel", associationRequired: false, supportsDistinctSettingGroups: false, verification: "device-confirmed", evidence: ["p"] },
  modes: [{
    key: "galvanic", nativeLabel: "Galvanic", family: "galvanic", availability: "active", verification: "device-confirmed", evidence: ["p"], stages: [],
    fields: [{ key: "duration", nativeLabel: "Time", quantity: "duration", unit: "s", decimals: 1, optional: false, expectedSource: "practitioner-entered", editable: true, verification: "device-confirmed", evidence: ["p"] }],
  }],
};
const unit = (deviceId: string, displayName: string) => ({ deviceId, studioId: "st1", profileId: "fixture:m", profileVersion: 1, displayName, installedOptions: [], retiredAt: null });
const CTX = {
  scope: { studioId: "st1", practitionerId: "p1" }, devices: [] as unknown[], inventoryReason: NO_MACHINE_REGISTERED as string | null, rolloutNotice: null, remembered: null as unknown, rememberedUnavailable: null, persistence: { kind: "database", persisted: true },
  catalogue: [PROFILE], canManageMachines: true, priorSetup: [], recordedSetup: [], priorSetupUnavailable: false, recordedSetupUnavailable: false, unitNames: {}, suggestedMachine: null, restoredSelection: null,
  legacyMachine: LEGACY as typeof LEGACY | null, multiplexRoute: null, clientLastMachine: null, defaultMachine: null,
};
let host: HTMLElement;
let root: ReturnType<typeof createRoot>;
const onIdentityDraft = vi.fn();
const onKindChange = vi.fn();
const byId = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
async function show(view: "new" | "current", load: () => Promise<unknown>, more: object = {}) {
  await act(async () => root.render(h(ChartingViewContext.Provider, { value: { view, setView: vi.fn(), notice: null } },
    h(MachineFirstSetupConnected, { clientId: "c1", sessionId: "s1", blockId: null, load, onIdentityDraft, onKindChange, ...more } as never))));
}
const EXPLANATION = "Record which machine you are working on";

beforeEach(() => {
  onIdentityDraft.mockReset();
  onKindChange.mockReset();
  Element.prototype.scrollIntoView = vi.fn();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("the machine field where a studio's machine switches are off", () => {
  it("New names the only possible machine as plain text, sends no request, asks for nothing and hands that machine to Save", async () => {
    const load = vi.fn(async () => CTX);
    await show("new", load, { soleMachine: "Apilus xCell Pur" });
    expect(host.textContent).toBe("MachineApilus xCell Pur");
    expect(host.querySelectorAll("button, select")).toHaveLength(0);
    expect(load).not.toHaveBeenCalled();
    expect(onIdentityDraft.mock.calls).toEqual([[{ deviceId: null, modeKey: null, profileId: LEGACY.profileId }, false]]);
    expect(onKindChange.mock.calls).toEqual([["legacy"]]);
  });

  it("New keeps one press for a studio with several machines, and that press chooses as before", async () => {
    const load = vi.fn(async () => ({ ...CTX, devices: [unit("u1", "Room 1"), unit("u2", "Room 2")], inventoryReason: null, remembered: { deviceId: "u2", modeKey: "galvanic" } }));
    await show("new", load);
    expect(host.textContent).toBe("MachineChoose machine");
    expect(load).not.toHaveBeenCalled();
    await act(async () => byId("machine-first-open")!.click());
    expect((byId("machine-select") as HTMLSelectElement).value).toBe("u2");
  });

  it("New never names a machine on a saved area that has none stored", async () => {
    await show("new", async () => CTX, { blockId: "b1", soleMachine: "Apilus xCell Pur" });
    expect(host.textContent).toBe("MachineChoose machine");
  });

  it("New says when the machines cannot be read, and the next press tries again", async () => {
    const load = vi.fn(async (): Promise<unknown> => { throw new Error("offline"); });
    await show("new", load);
    await act(async () => byId("machine-first-open")!.click());
    expect(host.textContent).toContain("Your machines could not be loaded.");
    load.mockImplementation(async () => ({ ...CTX, devices: [unit("u1", "Room 1")] }));
    await act(async () => byId("machine-first-open")!.click());
    expect(byId("machine-select")).not.toBeNull();
  });

  it("New keeps the small field while a pilot studio's machine is being read", async () => {
    let answer: (ctx: unknown) => void = () => undefined;
    await show("new", () => new Promise<unknown>((resolve) => { answer = resolve; }), { openOnMount: true });
    expect(host.textContent).toBe("MachineLoading…");
    await act(async () => answer(CTX));
    expect(byId("machine-first-panel")).not.toBeNull();
  });

  it("Classic keeps its words and its button", async () => {
    await show("current", async () => CTX, { soleMachine: "Apilus xCell Pur" });
    expect(host.textContent).toContain(EXPLANATION);
    await act(async () => byId("machine-first-open")!.click());
    expect((byId("machine-select") as HTMLSelectElement).value).toBe("");
  });

  it("the page hands the name down to the open form", async () => {
    await act(async () => root.render(h(ChartingViewContext.Provider, { value: { view: "new", setView: vi.fn(), notice: null } },
      h(SessionBlocksView as never, { sessionId: "s1", clientId: "c1", blocks: [], orphanEntries: [], soleMachine: "Apilus xCell Pur" } as never))));
    expect(byId("machine-single")!.textContent).toBe("Apilus xCell Pur");
  });
});

describe("the machine on the screen is the machine in the record", () => {
  const SAVED = {
    id: "b1", studio_id: "st1", session_id: "s1", sort_order: 1, mode: "thermo", apilus_modality: "Picoflash", energy_level: 12, minutes_performed: 10, machine_frequency: null, primary_area: "Chin", side: "left", custom_area_detail: null,
    probe_key: null, probe_lot_number: null, probe_lot_confirmed: false, block_notes: null, machine_profile_id: null as string | null, studio_machine_id: null as string | null, machine_mode_key: null as string | null, numbing_status: null, numbing_notes: null, tolerance_rating: null,
    reaction_type: null, reaction_notes: null, caution_for_next_session: false, caution_note: null, structured_areas: [], electrolysis_entries: [], updated_at: "2026-11-06T10:00:00.000Z", deleted_at: null,
  };
  const NATIVE = { ...SAVED, mode: null, apilus_modality: null, energy_level: null, machine_profile_id: "fixture:m", studio_machine_id: "u1", machine_mode_key: "galvanic" };
  const SOLE = { soleMachine: LEGACY.label };
  const several = { ...CTX, devices: [unit("u1", "Room 1"), unit("u2", "Room 2")], inventoryReason: null };
  const visit = (view: "new" | "current", more: object) => act(async () => root.render(h(ChartingViewContext.Provider, { value: { view, setView: vi.fn(), notice: null } },
    h(SessionBlocksView as never, { sessionId: "s1", clientId: "c1", blocks: [], orphanEntries: [], ...more } as never))));
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
  const press = async (el: Element | null | undefined) => { await act(async () => (el as HTMLElement).click()); await settle(); };
  const shown = () => {
    const single = byId("machine-single")?.textContent;
    const select = byId("machine-select") as HTMLSelectElement | null;
    return single ?? (select && select.value !== "" ? select.selectedOptions[0]!.textContent : null);
  };
  const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);
  async function save() {
    create.mockReset();
    create.mockResolvedValue({ ok: false, error: "stop here" } as never);
    await press(button("Upper lip"));
    await press(host.querySelector('[data-testid^="laterality-Upper lip-left"]'));
    const name = shown();
    await press(byId("save-treatment-area"));
    return { name, sent: create.mock.calls[0]?.[0].machineIdentity ?? null };
  }

  it.each([
    ["the only machine", "new", SOLE, LEGACY.label, { machineId: null, modeKey: null, profileId: LEGACY.profileId }],
    ["several machines, nothing pressed", "new", {}, null, null],
    ["Classic, nothing pressed", "current", SOLE, null, null],
  ] as const)("%s", async (_name, view, more, name, sent) => {
    context.mockResolvedValue(several as never);
    await visit(view, more);
    if (view === "current") await press(byId("add-settings-block-cta"));
    expect(await save()).toEqual({ name, sent });
  });

  it("several machines: the pressed and chosen one is named and stored", async () => {
    context.mockResolvedValue({ ...several, legacyMachine: null, remembered: { deviceId: "u2", modeKey: "galvanic" } } as never);
    await visit("new", {});
    await press(byId("machine-first-open"));
    const { name, sent } = await save();
    expect(name).toContain("Room 2");
    expect(sent).toMatchObject({ machineId: "u2" });
  });

  it("another machine that comes with Reuse is still being read: no name, and nothing is stored under the old one", async () => {
    context.mockReturnValue(new Promise(() => undefined) as never);
    await visit("new", { ...SOLE, blocks: [NATIVE], nativeReadings: { b1: { readings: [], unavailable: false } }, nativeUnitNames: { u1: "Room 1" } });
    expect(shown()).toBe(LEGACY.label);
    await press(byId("reuse-area-b1"));
    expect([shown(), byId("machine-loading")?.textContent]).toEqual([null, "Loading…"]);
    const { name, sent } = await save();
    expect([name, sent]).toEqual([null, null]);
  });

  it("Reuse of an old area that has no machine keeps the only machine named and stored", async () => {
    await visit("new", { ...SOLE, blocks: [SAVED] });
    await press(byId("reuse-area-b1"));
    expect(await save()).toEqual({ name: LEGACY.label, sent: { machineId: null, modeKey: null, profileId: LEGACY.profileId } });
  });

  it("a change to Classic while the area is open takes the machine back out", async () => {
    await visit("new", SOLE);
    await visit("current", SOLE);
    expect(await save()).toEqual({ name: null, sent: null });
  });

  it("an old area without a machine names none in Edit, and saving it adds none", async () => {
    await visit("new", { ...SOLE, blocks: [SAVED] });
    await press(byId("edit-area-b1"));
    expect(shown()).toBeNull();
    expect(byId("machine-first-open")).not.toBeNull();
    const note = byId("additional-notes") as HTMLTextAreaElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(note, "Only a note.");
      note.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await press(byId("save-treatment-area"));
    expect(update).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(update.mock.calls[0])).not.toMatch(/machineIdentity|profileId|dectro/);
    expect(identityWrite).not.toHaveBeenCalled();
  });
});

describe("which studio has only one possible machine", () => {
  const live = (profileId: string, retiredAt: string | null = null) => ({ ...unit("d1", "Room 1"), profileId, retiredAt });
  const ask = async (value: unknown[], charted = true, ok = true) => {
    listed.mockResolvedValue((ok ? { ok, value } : { ok, error: "x" }) as never);
    history.mockResolvedValue(charted);
    return readSoleMachine({} as never, "st1");
  };
  it("names the xCell where areas were charted and nothing else can be picked", async () => {
    const name = legacyMachineOffer(catalogueForRuntime())!.label;
    expect(name).toContain("xCell");
    expect(await ask([])).toBe(name);
    expect(await ask([live("dectro-apilus:xcell-pur")])).toBe(name);
    expect(await ask([live("dectro-apilus:senior-3g", "2026-01-01")])).toBe(name);
  });
  it("names nothing beside another machine, without any charted area, or when something cannot be read", async () => {
    expect(await ask([live("dectro-apilus:senior-3g")])).toBeNull();
    expect(await ask([], false)).toBeNull();
    expect(await ask([], true, false)).toBeNull();
    for (const standing of ["removed", "unknown"] as const) {
      vi.mocked(readXcellStanding).mockResolvedValueOnce(standing);
      expect(await ask([]), standing).toBeNull();
    }
    history.mockRejectedValue(new Error("offline"));
    expect(await readSoleMachine({} as never, "st1")).toBeNull();
  });
});
