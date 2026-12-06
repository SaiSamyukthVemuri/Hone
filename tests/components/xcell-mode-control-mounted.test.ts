// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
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
import { MACHINE_CATALOGUE } from "@/lib/machines/catalogue";
import type { StudioDevice } from "@/lib/machines/selection";
import { multiplexPill as multiplexPillOf, ensureThermolysis, modalitySelect } from "./helpers/multiplex-modality";
const SCOPE = { studioId: "studio-synthetic", practitionerId: "pract-synthetic" };
const PUR: StudioDevice = { deviceId: "unit-pur", studioId: "studio-synthetic", profileId: "dectro-apilus:xcell-pur", profileVersion: 1, displayName: "Dectro xCell", installedOptions: [], retiredAt: null };
const SENIOR: StudioDevice = { deviceId: "unit-senior", studioId: "studio-synthetic", profileId: "dectro-apilus:senior-3g", profileVersion: 3, displayName: "Senior room", installedOptions: [], retiredAt: null };
const { createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { act } = await import("react");
const { BlockSetupForm } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/block-setup-form");
const { ChartingViewContext } = await import("@/components/charting-view-context");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const CTX = {
  scope: SCOPE, devices: [PUR, SENIOR], inventoryReason: null, remembered: null as unknown, rememberedUnavailable: null as unknown,
  persistence: { kind: "database", persisted: true }, catalogue: MACHINE_CATALOGUE, canManageMachines: false, priorSetup: [], recordedSetup: [],
  priorSetupUnavailable: false, recordedSetupUnavailable: false, unitNames: {}, suggestedMachine: null, restoredSelection: null, clientLastMachine: null,
  legacyMachine: { profileId: "dectro-apilus:xcell", label: "Dectro xCell" },
  multiplexRoute: { deviceId: "unit-pur", modeKey: "multiplex" } as unknown,
};
const BLOCK = {
  id: "b1", studio_id: "st1", session_id: "s1", sort_order: 1, mode: null as string | null, apilus_modality: null, energy_level: null, minutes_performed: null,
  machine_frequency: null as string | null, primary_area: "Upper lip", side: "center", custom_area_detail: null, probe_key: null, probe_lot_number: null,
  probe_lot_confirmed: false, block_notes: null, machine_profile_id: null as string | null, studio_machine_id: null as string | null, machine_mode_key: null as string | null,
  updated_at: "2026-11-06T10:00:00.000Z", deleted_at: null,
};
let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement | null = null;
const unmount = () => { act(() => root?.unmount()); host?.remove(); root = host = null; };
afterEach(() => { unmount(); ctxBox.ctx = { ...CTX }; vi.clearAllMocks(); });
async function mount(block: Record<string, unknown> | null, offer?: { deviceId: string } | null, rolloutOn = false) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const form = createElement(BlockSetupForm, {
    sessionId: "s1", clientId: "c1", previousBlock: null, block: block as never, firstEntry: null,
    initialAreas: [{ area: "Upper lip", side: "center" }] as never, defaultMachineFrequency: null, onCancel: () => undefined,
    ...(offer === undefined ? {} : { multiplexOffer: offer }),
  });
  const view = { view: "new", setView: () => undefined, notice: null, rolloutOn: true } as never;
  await act(async () => { root!.render(rolloutOn ? createElement(ChartingViewContext.Provider, { value: view }, form) : form); });
}
const settle = () => act(async () => { await Promise.resolve(); });
const openPanel = () => act(async () => { host!.querySelector<HTMLButtonElement>('[data-testid="machine-first-open"]')?.click(); });
const setSelect = (sel: HTMLSelectElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(sel, value);
  sel.dispatchEvent(new Event("change", { bubbles: true }));
});
const pick = (value: string) => setSelect(host!.querySelector<HTMLSelectElement>('[data-testid="machine-select"]')!, value);
const chooseModality = (value: string) => setSelect(modalitySelect(host!)!, value);
const xcell = async () => { await mount(null); await openPanel(); await pick("legacy:xcell"); };
const intensity = () => Array.from(host!.querySelectorAll<HTMLLabelElement>("label")).find((l) => l.textContent?.includes("Thermolysis intensity"))!.querySelector("input") as HTMLInputElement;
const typeIntensity = (v: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(intensity(), v);
  intensity().dispatchEvent(new Event("input", { bubbles: true }));
});
const pillName = (b: HTMLButtonElement) => b.textContent?.trim() ?? "";
const pills = () =>
  Array.from(host!.querySelectorAll<HTMLButtonElement>("button")).filter(
    (b) => ["Thermolysis", "Blend", "Galvanic"].includes(pillName(b)) && !(b.getAttribute("data-testid") ?? "").startsWith("machine-mode-"),
  );
const pillLabels = () => pills().map(pillName);
const pressed = () => pills().filter((b) => b.className.includes("bg-neutral-900")).map(pillName);
const multiplexPill = () => multiplexPillOf(host!);
const multiplexOn = () => multiplexPill()?.getAttribute("aria-pressed") === "true";
const leaveMultiplex = () => act(async () => { multiplexPill()!.click(); });
const legacyFieldsShown = () => host!.textContent!.includes("Machine frequency");
const drafts = (scope = "") => host!.querySelectorAll(`${scope} [data-testid="machine-setting-draft"]`.trim());
const expectNativeUnderReadings = () => {
  const readings = host!.querySelector('section[aria-label="Treatment readings"]')!;
  expect(readings.querySelector('[data-testid="machine-setting-draft"]')).toBeTruthy();
  expect(readings.textContent).toContain("Pulse count");
  expect(drafts()).toHaveLength(1);
  expect(legacyFieldsShown(), "the old frequency/readings are replaced").toBe(false);
};
const pressGivesNative = async () => {
  if (!multiplexPill()) return false;
  await act(async () => { multiplexPill()!.click(); });
  for (let i = 0; i < 4; i++) await settle();
  return drafts().length > 0;
};
const clickMultiplex = async () => { await ensureThermolysis(host!); await act(async () => { multiplexPill()!.click(); }); };
const mountSavedNative = async () => { await mount({ ...BLOCK, studio_machine_id: "unit-pur", machine_mode_key: "multiplex" }); await settle(); };
const clickPill = (label: string) => act(async () => { pills().find((b) => pillName(b) === label)!.click(); });
ctxBox.ctx = { ...CTX };
describe("MultiPlex in the ONE Mode control (new area)", () => {
  it("no machine chosen, MultiPlex offered: there is NO fourth pill; MultiPlex is under Thermolysis's Modality choice from the first visit, with the panel still closed and the option reading plain MultiPlex", async () => {
    await mount(null, { deviceId: "unspecified:xcell-pur" });
    expect(host!.querySelector('[data-testid="machine-first-open"]')).toBeTruthy();
    expect(pillLabels()).toEqual(["Thermolysis", "Blend", "Galvanic"]);
    expect(host!.querySelector('[data-testid="mode-multiplex"]'), "the standalone pill is gone").toBeNull();
    expect(multiplexPill(), "no Modality choice until Thermolysis is chosen").toBeNull();
    await ensureThermolysis(host!);
    expect(multiplexPill()!.textContent.trim()).toBe("MultiPlex");
    expect(multiplexOn()).toBe(false);
    expect(legacyFieldsShown()).toBe(true);
    expect(actions.loadMachineSetupContext).not.toHaveBeenCalled();
  });
  it("the option reads the same plain MultiPlex either way; only what a press DOES tells native from legacy; NOT offered, the form is today's (three pills, legacy fields) with no second selector", async () => {
    await mount(null, { deviceId: "unspecified:xcell-pur" });
    await ensureThermolysis(host!);
    const offeredLabel = multiplexPill()!.textContent.trim();
    expect(await pressGivesNative()).toBe(true);
    unmount();
    ctxBox.ctx = { ...CTX, multiplexRoute: null };
    await mount(null);
    await openPanel();
    expect(pillLabels()).toEqual(["Thermolysis", "Blend", "Galvanic"]);
    expect(legacyFieldsShown()).toBe(true);
    await ensureThermolysis(host!);
    expect(multiplexPill()!.textContent.trim()).toBe(offeredLabel);
    expect(await pressGivesNative(), "route not offered: MultiPlex is only the legacy label, no native load").toBe(false);
    expect(legacyFieldsShown()).toBe(true);
    expect(host!.querySelector('[data-testid="xcell-mode-select"]')).toBeNull();
  });
  it("the xCell choice offers MultiPlex under Thermolysis only; Blend and Galvanic have none and the form is exactly today's", async () => {
    await xcell();
    expect(pillLabels()).toEqual(["Thermolysis", "Blend", "Galvanic"]);
    await clickPill("Blend");
    expect(multiplexPill(), "Blend's modalities carry no MultiPlex").toBeNull();
    await clickPill("Galvanic");
    expect(multiplexPill()).toBeNull();
    await clickPill("Thermolysis");
    expect(multiplexOn()).toBe(false);
    expect(Array.from(modalitySelect(host!)!.options).map((o) => o.value)).toEqual(["", "Picoflash", "Meloflash", "Multiplex", "Synchro", "Microflash", "Thermoflash"]);
    expect(legacyFieldsShown()).toBe(true);
    expect(actions.recordBlockMachineIdentityAction).not.toHaveBeenCalled();
  });
  it("choosing MultiPlex binds the routed unit (the selector still reads xCell) and swaps the legacy fields for the structured ones", async () => {
    await xcell();
    await clickMultiplex();
    expect(host!.querySelector<HTMLSelectElement>('[data-testid="machine-select"]')!.value).toBe("legacy:xcell");
    expect(multiplexOn()).toBe(true);
    expectNativeUnderReadings();
    expect(pillLabels()).toEqual(["Thermolysis", "Blend", "Galvanic"]);
    expect(pressed(), "Thermolysis stays the pressed mode while MultiPlex is chosen").toEqual(["Thermolysis"]);
    expect(modalitySelect(host!)!.value).toBe("Multiplex");
    expect(host!.querySelector('[data-testid="machine-chosen"]')?.textContent).toContain("Dectro xCell");
    expect(host!.querySelector('[data-testid="machine-chosen"]')?.textContent).not.toMatch(/xCell Pur/i);
    await clickPill("Blend");
    expect(legacyFieldsShown(), "choosing another pill afterwards returns to today's form").toBe(true);
    expect(multiplexOn()).toBe(false);
  });
  it.each([false, true])("Thermolysis typed, then MultiPlex, then Blend (studio rollout on: %s): BLEND is the mode, never the parked Thermolysis; Thermolysis keeps what was typed under it", async (rolloutOn) => {
    await mount(null, undefined, rolloutOn);
    await openPanel();
    await pick("legacy:xcell");
    await clickPill("Thermolysis");
    await typeIntensity("42");
    await clickMultiplex();
    await clickPill("Blend");
    expect(pressed(), "the clicked mode is the one selected").toEqual(["Blend"]);
    await clickPill("Thermolysis");
    expect(pressed()).toEqual(["Thermolysis"]);
    expect(intensity().value, "Thermolysis keeps what was typed under it").toBe("42");
  });
  it("parked 42, MultiPlex, machine cleared, 40 typed in the legacy fields, xCell chosen again: 40 stays (the parked 42 is never restored over it)", async () => {
    await xcell();
    await clickPill("Thermolysis");
    await typeIntensity("42");
    await clickMultiplex();
    await pick("");
    if (!pressed().includes("Thermolysis")) await clickPill("Thermolysis");
    await typeIntensity("40");
    await pick("legacy:xcell");
    expect(intensity().value, "the newer value is not overwritten by the parked one").toBe("40");
    await clickMultiplex();
    await leaveMultiplex();
    expect(intensity().value, "and a MultiPlex round trip afterwards still returns what is typed now").toBe("40");
  });
  it("no route (contract not published, no unit): the xCell choice offers no MultiPlex", async () => {
    ctxBox.ctx = { ...CTX, multiplexRoute: null };
    await xcell();
    expect(pillLabels()).toEqual(["Thermolysis", "Blend", "Galvanic"]);
  });
});
describe("Junior and Senior are exactly what they were", () => {
  it("a Senior unit shows its structured form and neither the Mode group nor a MultiPlex pill; the route never touches it", async () => {
    await mount(null);
    await openPanel();
    await pick("unit-senior");
    expect(multiplexPill()).toBeNull();
    expect(pillLabels()).toEqual([]);
    expect(legacyFieldsShown()).toBe(false);
    await pick("legacy:xcell");
    expect(multiplexOn()).toBe(false);
    await clickMultiplex();
    await pick("unit-senior");
    expect(multiplexPill()).toBeNull();
    expect(pillLabels()).toEqual([]);
  });
});
describe("the readings placement is for MultiPlex only", () => {
  const READINGS = 'section[aria-label="Treatment readings"]';
  const PANEL = '[data-testid="machine-first-panel"]';
  it.each([
    ["a Senior 3G unit's structured settings stay in the Machine panel and nothing is placed under Treatment readings", CTX.multiplexRoute],
    ["the SAME MODE KEY (a Senior flash mode) on another unit is not placed (the unit condition alone holds it back)", { deviceId: "unit-pur", modeKey: "flash" }],
    ["the SAME UNIT in another mode is not placed (the mode condition alone holds it back)", { deviceId: "unit-senior", modeKey: "multiplex" }],
  ])("%s", async (_name, multiplexRoute) => {
    ctxBox.ctx = { ...CTX, multiplexRoute };
    await mount(null);
    await openPanel();
    await pick("unit-senior");
    expect(drafts(READINGS)).toHaveLength(0);
    expect(drafts(PANEL)).toHaveLength(1);
    expect(drafts()).toHaveLength(1);
  });
  it("the MultiPlex pick places the editor under Treatment readings, once, and none in the Machine panel", async () => {
    await xcell();
    await clickMultiplex();
    expect(drafts(READINGS)).toHaveLength(1);
    expect(drafts(PANEL)).toHaveLength(0);
    expect(drafts()).toHaveLength(1);
  });
});
describe("saved areas", () => {
  it("an area already holding xCell values never offers MultiPlex (today's refusal stands)", async () => {
    await mount({ ...BLOCK, mode: "thermo", machine_profile_id: "dectro-apilus:xcell" });
    await openPanel();
    expect(await pressGivesNative(), "an area already holding xCell values: MultiPlex never becomes native").toBe(false);
    expect(pillLabels()).toEqual(["Thermolysis", "Blend", "Galvanic"]);
    expect(legacyFieldsShown()).toBe(true);
  });
  it("P2: after the machine of a saved MultiPlex area is changed and written, MultiPlex is no longer treated as saved", async () => {
    actions.recordBlockMachineIdentityAction.mockResolvedValueOnce({ ok: true, identity: { profileId: "dectro-apilus:senior-3g", deviceId: "unit-senior", modeKey: "standard" } } as never);
    await mountSavedNative();
    expect(multiplexPill()!.disabled).toBe(true);
    await openPanel();
    await pick("unit-senior");
    await settle();
    expect(multiplexPill(), "no frozen MultiPlex pill after the machine changed").toBeNull();
    expect(pillLabels()).toEqual([]);
  });
});
describe("MultiPlex under Thermolysis: reopening what was saved", () => {
  it("a LEGACY entry that stored only the label 'Multiplex' reopens as a legacy label entry: Thermolysis, the Modality choice reading MultiPlex, legacy fields editable, no native load", async () => {
    await mount({ ...BLOCK, mode: "thermo", apilus_modality: "Multiplex", machine_frequency: "27.12 MHz", energy_level: 12 }, { deviceId: "unit-pur" });
    await settle();
    expect(pressed()).toEqual(["Thermolysis"]);
    expect(modalitySelect(host!)!.value).toBe("Multiplex");
    expect(modalitySelect(host!)!.disabled).toBe(false);
    expect(drafts(), "an existing entry is never a native choice").toHaveLength(0);
    expect(legacyFieldsShown()).toBe(true);
    expect(actions.loadMachineSetupContext).not.toHaveBeenCalled();
  });
  it("the same label with NO route offered is the plain label it has always been", async () => {
    ctxBox.ctx = { ...CTX, multiplexRoute: null };
    await mount(null);
    await openPanel();
    await ensureThermolysis(host!);
    expect(Array.from(modalitySelect(host!)!.options).find((o) => o.value === "Multiplex")!.textContent).toBe("MultiPlex");
    await chooseModality("Multiplex");
    expect(modalitySelect(host!)!.value).toBe("Multiplex");
    expect(legacyFieldsShown(), "still the legacy form, nothing native started").toBe(true);
    expect(drafts()).toHaveLength(0);
  });
  it("a saved NATIVE area (stored unit + mode key, no modality label at all) reopens as Thermolysis -> MultiPlex, selected and frozen, with no standalone pill and the other modes unavailable", async () => {
    await mountSavedNative();
    expect(host!.querySelector('[data-testid="mode-multiplex"]')).toBeNull();
    expect(pillLabels()).toEqual(["Thermolysis", "Blend", "Galvanic"]);
    expect(pressed()).toEqual(["Thermolysis"]);
    expect(multiplexOn()).toBe(true);
    expect(modalitySelect(host!)!.disabled).toBe(true);
    expect(pills().every((b) => b.disabled)).toBe(true);
    expect(legacyFieldsShown()).toBe(false);
  });
  it("a native area is recognised by identity, not by label: the label 'Multiplex' beside a Senior unit stays a legacy-style entry, and a native unit with no label is native", async () => {
    await mount({ ...BLOCK, mode: "thermo", apilus_modality: "Multiplex", studio_machine_id: "unit-senior", machine_mode_key: "standard" });
    await settle();
    expect(multiplexOn()).toBe(false);
    unmount();
    await mountSavedNative();
    expect(multiplexOn()).toBe(true);
  });
  it("choosing another modality leaves MultiPlex on Thermolysis: the parked readings return, the chosen modality is set, the pill never moves", async () => {
    await xcell();
    await clickPill("Thermolysis");
    await typeIntensity("42");
    await clickMultiplex();
    expect(multiplexOn()).toBe(true);
    await clickPill("Thermolysis");
    expect(multiplexOn(), "pressing Thermolysis again changes nothing").toBe(true);
    await chooseModality("Picoflash");
    expect(multiplexOn()).toBe(false);
    expect(modalitySelect(host!)!.value).toBe("Picoflash");
    expect(intensity().value).toBe("42");
    expect(pressed()).toEqual(["Thermolysis"]);
  });
});
describe("MultiPlex in a studio with no registered machine", () => {
  const PLACEHOLDER: StudioDevice = {
    deviceId: "unspecified:xcell-pur", studioId: "studio-synthetic", profileId: "dectro-apilus:xcell-pur", profileVersion: 1,
    displayName: "Machine not specified", installedOptions: [], retiredAt: null, isUnspecified: true,
  };
  const ZERO = () => ({ ...CTX, devices: [PLACEHOLDER], legacyMachine: null, multiplexRoute: { deviceId: PLACEHOLDER.deviceId, modeKey: "multiplex", unspecified: true } });
  const mountZero = () => mount(null, { deviceId: PLACEHOLDER.deviceId });
  const saveButton = () => host!.querySelector<HTMLButtonElement>('[data-testid="save-treatment-area"]')!;
  const save = () => act(async () => { saveButton().click(); });
  const refused = () => host!.textContent!.includes("MultiPlex could not be loaded");
  const mockCreate = async () => {
    const create = (await import("@/app/(app)/clients/[id]/sessions/[sessionId]/block-actions")).createTreatmentAreaWithEntryAction as unknown as ReturnType<typeof vi.fn>;
    create.mockClear();
    create.mockResolvedValue({ ok: true, blockId: "new-b1" });
    return create;
  };
  const holdLoad = () => {
    let release: (v: unknown) => void = () => undefined;
    let fail: (e: unknown) => void = () => undefined;
    actions.loadMachineSetupContext.mockImplementationOnce(() => new Promise((r, rej) => { release = r; fail = rej; }) as never);
    return { release: (v: unknown) => act(async () => { release(v); }), fail: () => act(async () => { fail(new Error("network")); }) };
  };
  const failLoad = () => actions.loadMachineSetupContext.mockImplementationOnce((() => Promise.reject(new Error("network"))) as never);
  const routelessLoad = () => actions.loadMachineSetupContext.mockImplementationOnce((async () => ({ ...ZERO(), multiplexRoute: null })) as never);
  it("a click on the pill BEFORE the panel was opened applies it: the eight inputs sit once under Treatment readings, only the placeholder's wording names a machine; a legacy mode returns today's form", async () => {
    ctxBox.ctx = ZERO();
    await mountZero();
    expect(actions.loadMachineSetupContext).not.toHaveBeenCalled();
    await clickMultiplex();
    expect(actions.loadMachineSetupContext).toHaveBeenCalledTimes(1);
    expect(multiplexOn()).toBe(true);
    expectNativeUnderReadings();
    const sel = host!.querySelector<HTMLSelectElement>('[data-testid="machine-select"]')!;
    expect(sel.value).toBe("");
    expect(Array.from(sel.options).map((o) => o.textContent ?? "").join("|")).not.toContain("Machine not specified");
    expect(Array.from(sel.options).some((o) => o.value === PLACEHOLDER.deviceId)).toBe(false);
    expect(Array.from(sel.options).some((o) => o.value === "legacy:xcell")).toBe(false);
    expect(host!.querySelector('[data-testid="machine-chosen"]')?.textContent).toContain("Machine not specified");
    expect(actions.rememberMachineSelectionAction).not.toHaveBeenCalled();
    expect(actions.clearMachineSelectionAction).not.toHaveBeenCalled();
    await clickPill("Blend");
    expect(multiplexOn()).toBe(false);
    expect(legacyFieldsShown()).toBe(true);
    expect(host!.querySelector('[data-testid="machine-chosen"]')).toBeNull();
  });
  it.each([
    ["the MultiPlex load", false],
    ["a 'Choose machine' load the click adopted", true],
  ])("Save is HELD while %s is in flight: the button is disabled and says so, and no save request is sent; after release MultiPlex is applied and the area saves as MultiPlex, never legacy", async (_load, openFirst) => {
    const create = await mockCreate();
    const load = holdLoad();
    await mountZero();
    if (openFirst) await openPanel();
    await clickMultiplex();
    expect(saveButton().disabled).toBe(true);
    expect(saveButton().textContent).toContain("Loading MultiPlex");
    await act(async () => { saveButton().click(); saveButton().form?.requestSubmit?.(); });
    expect(create, "no save request while the load is held").not.toHaveBeenCalled();
    await load.release(ZERO());
    expect(multiplexOn()).toBe(true);
    expect(saveButton().disabled).toBe(false);
    expect(saveButton().textContent).not.toContain("Loading MultiPlex");
    await save();
    expect(create).toHaveBeenCalledTimes(1);
    const sent = JSON.stringify(create.mock.calls[0]);
    expect(sent).toContain("multiplex");
    expect(sent).not.toMatch(/"mode":"(thermo|blend|galv)"/);
  });
  it.each([
    ["a FAILED (rejected)", "a legacy mode", failLoad, () => clickPill("Blend"), ""],
    ["a FAILED (rejected)", "another modality", failLoad, () => chooseModality("Meloflash"), "Meloflash"],
    ["a ROUTE-LESS", "another mode", routelessLoad, () => clickPill("Thermolysis"), ""],
  ])("%s MultiPlex load never saves a legacy area: Save refuses with a plain message and the draft stays; choosing %s clears it", async (_kind, _choice, load, choose, modality) => {
    const create = await mockCreate();
    load();
    await mountZero();
    await clickMultiplex();
    expect(multiplexOn()).toBe(false);
    await save();
    expect(create, "nothing is saved while MultiPlex is not applied").not.toHaveBeenCalled();
    expect(refused()).toBe(true);
    expect(host!.textContent).toContain("Machine frequency");
    await choose();
    await save();
    expect(refused()).toBe(false);
    expect(create, "another mode is a deliberate choice and saves").toHaveBeenCalledTimes(1);
    expect(modalitySelect(host!)?.value ?? "").toBe(modality);
  });
  it.each([
    ["a FAILED (rejected)", failLoad],
    ["a ROUTE-LESS", routelessLoad],
  ])("%s load keeps the MultiPlex pill: Save refuses, and a NEW click (not the failure itself) reloads and applies once the database recovers", async (_kind, load) => {
    const create = await mockCreate();
    load();
    await mountZero();
    await clickMultiplex();
    expect(actions.loadMachineSetupContext).toHaveBeenCalledTimes(1);
    expect(multiplexPill(), "the pill the server offered is still offered").not.toBeNull();
    expect(multiplexOn()).toBe(false);
    await save();
    expect(create).not.toHaveBeenCalled();
    expect(host!.textContent).toContain("Pick MultiPlex again, or choose another mode");
    ctxBox.ctx = ZERO();
    await clickMultiplex();
    expect(actions.loadMachineSetupContext, "the retry loads again").toHaveBeenCalledTimes(2);
    expect(multiplexOn()).toBe(true);
    expect(saveButton().disabled).toBe(false);
    await save();
    expect(create).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(create.mock.calls[0])).toContain("multiplex");
  });
  it("a load that REJECTS after a legacy mode was chosen does not strand Save: no refusal message, and the legacy area saves", async () => {
    const create = await mockCreate();
    const load = holdLoad();
    await mountZero();
    await clickMultiplex();
    expect(saveButton().disabled).toBe(true);
    await clickPill("Thermolysis");
    expect(saveButton().disabled, "choosing a legacy mode ends the hold").toBe(false);
    await load.fail();
    expect(refused()).toBe(false);
    expect(multiplexOn()).toBe(false);
    await save();
    expect(create, "the legacy area saves").toHaveBeenCalledTimes(1);
    expect(refused()).toBe(false);
  });
  it.each([
    ["a legacy mode", () => clickPill("Blend"), ""],
    ["ANOTHER MODALITY", () => chooseModality("Picoflash"), "Picoflash"],
  ])("a load that SUCCEEDS after %s was chosen does not apply MultiPlex over it, and that choice stays", async (_kind, choose, modality) => {
    const load = holdLoad();
    await mountZero();
    await clickMultiplex();
    expect(saveButton().disabled).toBe(true);
    await choose();
    expect(saveButton().disabled, "the choice ends the hold").toBe(false);
    await load.release(ZERO());
    expect(multiplexOn()).toBe(false);
    expect(modalitySelect(host!)?.value ?? "").toBe(modality);
    expect(legacyFieldsShown()).toBe(true);
    expect(saveButton().disabled).toBe(false);
  });
  it("MultiPlex clicked again while the first load is pending still loads once and then selects MultiPlex", async () => {
    const load = holdLoad();
    await mountZero();
    await clickMultiplex();
    await clickPill("Blend");
    await clickMultiplex();
    await load.release(ZERO());
    expect(actions.loadMachineSetupContext).toHaveBeenCalledTimes(1);
    expect(multiplexOn()).toBe(true);
    expect(saveButton().disabled).toBe(false);
  });
  it("MultiPlex, a legacy mode, then MultiPlex again REUSES the loaded context: one load in total, and the second choice is applied", async () => {
    await mountZero();
    await clickMultiplex();
    expect(multiplexOn()).toBe(true);
    await clickPill("Blend");
    expect(multiplexOn()).toBe(false);
    ctxBox.ctx = { ...ZERO(), multiplexRoute: null };
    await clickMultiplex();
    await act(async () => { await new Promise((r) => setTimeout(r, 300)); });
    expect(actions.loadMachineSetupContext, "no second load").toHaveBeenCalledTimes(1);
    expect(multiplexOn()).toBe(true);
    expect(saveButton().disabled).toBe(false);
  });
  it("a SAVED MultiPlex area is never held by the panel's own load: Save stays enabled while it is still loading", async () => {
    const load = holdLoad();
    await mountSavedNative();
    expect(saveButton().disabled, "not held by a load nobody clicked").toBe(false);
    expect(saveButton().textContent).not.toContain("Loading MultiPlex");
    await load.release(CTX);
    expect(saveButton().disabled).toBe(false);
  });
});
